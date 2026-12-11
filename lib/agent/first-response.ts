import 'server-only';
import type { AgentTaskRow, FirstRunStatus, MessageRow } from '@/lib/db/schema';
import {
  appendMessage,
  createAgentTask,
  finishAgentTask,
  ownsProject,
} from '@/lib/repo/conversation';
import {
  firstDegradedDedupeKey,
  firstOpeningDedupeKey,
  firstReplyDedupeKey,
  claimFirstRun,
  getFirstRun,
  retryFirstRun,
  attachFirstRunTask,
  settleFirstRun,
} from '@/lib/repo/first-run';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { chat, resolveConfig, type LLMConfig } from '@/lib/llm/client';

/**
 * 首轮主编回应（UX-7.1）。
 *
 * 与 runTurn 分开：这里绝不重新落一遍作者首句，而是从 project_first_runs.opening_text
 * 原样取回，用幂等键写入消息流。抢到 processing 的人才执行；没有模型配置时写一条
 * source=ai 的诚实降级说明并把状态设 failed，不伪造模型回复。
 */

export type FirstResponseInput = {
  ownerId: string;
  projectId: string;
  /** true=显式重试（只从 failed 经 CAS 转回 pending）；工作台自动触发不要传 */
  retry?: boolean | undefined;
  /** 测试可显式传 null 验证无配置降级；不传则走 resolveOwnerConfig */
  config?: LLMConfig | null | undefined;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
};

export type FirstResponseResult = {
  status: FirstRunStatus | 'none';
  /** 本次调用是否真的抢占并执行了首轮；completed/failed 的重复刷新为 false */
  executed: boolean;
  degraded: boolean;
  error: string;
  message: MessageRow | null;
};

function reasonOf(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message.trim() : '';
  return raw || fallback;
}

const UNCONFIGURED_ERROR = '模型未配置：请配置自备 Key 或免密钥通道后重试';

function degradedText(error: string): string {
  return `主编这轮没能接话：${error}。作者首句已原样保留；这条说明不是主编的回应。`;
}

/** 主编首轮专用回应：复用作者原话只追问，不落新首句；无模型配置时诚实降级不伪造 AI 回复。 */
export async function runFirstResponse(input: FirstResponseInput): Promise<FirstResponseResult> {
  if (!(await ownsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');

  if (input.retry) {
    const current = await getFirstRun(input.ownerId, input.projectId);
    // 版本来自刚读到的行：并发重试只有一个能把它从 failed 转回 pending。
    if (current?.status === 'failed') {
      await retryFirstRun(input.ownerId, input.projectId, current.version);
    }
  }

  const claimed = await claimFirstRun(input.ownerId, input.projectId);
  if (!claimed) {
    const current = await getFirstRun(input.ownerId, input.projectId);
    return {
      status: current?.status ?? 'none',
      executed: false,
      degraded: false,
      error: current?.error ?? '',
      message: null,
    };
  }

  let version = claimed.version;
  let task: AgentTaskRow;
  try {
    const created = await createAgentTask({
      ownerId: input.ownerId,
      projectId: input.projectId,
      agentRole: 'editor-in-chief',
      taskInput: { purpose: 'first-response', openingChars: claimed.openingText.length },
    });
    const attached = await attachFirstRunTask({
      ownerId: input.ownerId,
      projectId: input.projectId,
      expectedVersion: version,
      taskId: created.id,
    });
    if (!attached) throw new Error('首轮状态已被其他任务更新，请稍后重试');
    task = created;
    version = attached.version;
  } catch (err) {
    const error = `首轮任务建立失败：${reasonOf(err, '数据库错误')}`;
    await settleFirstRun({
      ownerId: input.ownerId,
      projectId: input.projectId,
      expectedVersion: version,
      status: 'failed',
      error,
    });
    return { status: 'failed', executed: true, degraded: true, error, message: null };
  }

  const closeTask = async (status: 'done' | 'failed', output: Record<string, unknown>, error = '') => {
    // 状态行是首轮真源；任务 CAS 冲突不覆盖首轮结论。
    await finishAgentTask({
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: task.id,
      expectedVersion: task.version,
      status,
      output,
      error,
    }).catch(() => undefined);
  };

  try {
    // 作者首句原样落回消息流，不摘要、不改写；失败时 opening_text 仍在状态行里。
    await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'user',
      source: 'user',
      content: claimed.openingText,
      trace: [],
      dedupeKey: firstOpeningDedupeKey(input.projectId),
    });
  } catch (err) {
    const error = `作者首句写入失败：${reasonOf(err, '数据库错误')}`;
    await closeTask('failed', { degraded: true, reason: error }, error);
    await settleFirstRun({
      ownerId: input.ownerId,
      projectId: input.projectId,
      expectedVersion: version,
      status: 'failed',
      error,
    });
    return { status: 'failed', executed: true, degraded: true, error, message: null };
  }

  const config = input.config !== undefined
    ? input.config
    : await resolveOwnerConfig(input.ownerId).catch(() => resolveConfig());

  const fail = async (error: string): Promise<FirstResponseResult> => {
    const degraded = await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'system',
      source: 'ai',
      agentRole: 'editor-in-chief',
      content: degradedText(error),
      taskId: task.id,
      trace: [],
      dedupeKey: firstDegradedDedupeKey(input.projectId),
    });
    await closeTask('failed', { degraded: true, reason: error }, error);
    await settleFirstRun({
      ownerId: input.ownerId,
      projectId: input.projectId,
      expectedVersion: version,
      status: 'failed',
      error,
    });
    return { status: 'failed', executed: true, degraded: true, error, message: degraded };
  };

  if (!config) return fail(UNCONFIGURED_ERROR);

  try {
    const result = await chat({
      config,
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      messages: [
        {
          role: 'system',
          content:
            '你是问稿的主编。作者刚写下第一句话，请只围绕这句话提出一个具体、可回答的追问，帮助作者继续。'
            + '不要替作者下结论，不要扩写或改写作者原话，不要声称知道作者没写的事实。不超过 120 字。',
        },
        { role: 'user', content: `作者的首句（原样）：\n${claimed.openingText}` },
      ],
    });
    const reply = await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'agent',
      source: 'ai',
      agentRole: 'editor-in-chief',
      content: result.text,
      taskId: task.id,
      trace: [],
      dedupeKey: firstReplyDedupeKey(input.projectId),
    });
    await closeTask('done', {
      degraded: false,
      replyChars: result.text.length,
      usage: result.usage ?? null,
    });
    await settleFirstRun({
      ownerId: input.ownerId,
      projectId: input.projectId,
      expectedVersion: version,
      status: 'completed',
    });
    return { status: 'completed', executed: true, degraded: false, error: '', message: reply };
  } catch (err) {
    return fail(reasonOf(err, '主编首轮回应失败'));
  }
}
