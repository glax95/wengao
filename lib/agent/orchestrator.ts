import 'server-only';
import {
  appendMessage,
  addIdeaCard,
  createAgentTask,
  finishAgentTask,
  ownsProject,
  ensureProjectRevision,
} from '@/lib/repo/conversation';
import type { IdeaCardRow, MessageRow } from '@/lib/db/schema';
import {
  DRIVE_LEVELS,
  AGENT_ROLE_LABELS,
  type DriveLevel,
  type AgentRole,
} from '@/lib/agent/types';
import { availableAgents } from '@/lib/agent/roles';
import { detectIntent, type TurnIntent } from '@/lib/agent/intents';
import { filterDrafts } from '@/lib/coach/engine';
import type { LLMConfig } from '@/lib/llm/client';
import {
  handleCapture,
  handleOutline,
  handleReview,
  handleResearch,
  handleDraft,
  chiefNote,
  type HandlerContext,
  type HandlerResult,
} from '@/lib/agent/handlers';

/**
 * 一轮群聊的编排（P1）。
 *
 * 顺序固定：归属校验 → 默认 L3 版本行 → 作者原话落库 → 建任务 → 意图路由 →
 * 素材落库（trace 回填）→ 主编路由说明 → 专业角色产出 → CAS 收尾。
 *
 * 纪律：
 * - 作者原话先落，任何后续失败都不丢；
 * - 草稿必须有非空 trace 且经 filterDrafts 二次确认，否则不落库；
 * - L0 无任何 Agent 介入；等级不够的角色只说明原因，不偷偷降格执行；
 * - 降级消息标 source=ai 且写明「模型未接入/额度不足」，不冒充 AI 生成。
 */

const ROUTE: Record<TurnIntent, AgentRole> = {
  capture: 'thought-coach',
  outline: 'structure-editor',
  draft: 'writing-editor',
  review: 'critical-editor',
  research: 'researcher',
};

export type TurnInput = {
  ownerId: string;
  projectId: string;
  text: string;
  config: LLMConfig | null;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
};

export type TurnResult = {
  /** 本轮落库的消息，按发送顺序 */
  messages: MessageRow[];
  /** 本轮新增的素材卡，供前端右栏镜像刷新 */
  addedIdeas: IdeaCardRow[];
  intent: TurnIntent;
  level: DriveLevel;
  agentRole: AgentRole | null;
  degraded: boolean;
  degradedReason: string | null;
  /** 本轮是否被中途取消（写进 agent_tasks.status=cancelled） */
  cancelled?: boolean;
};

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  const text = input.text.trim();
  if (!text) throw new Error('消息不能为空');
  if (!(await ownsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');

  const revision = await ensureProjectRevision(input.ownerId, input.projectId);
  const level: DriveLevel = DRIVE_LEVELS.includes(revision.driveLevel as DriveLevel)
    ? (revision.driveLevel as DriveLevel)
    : 'L3';
  const intent = detectIntent(text);
  const messages: MessageRow[] = [];
  const addedIdeas: IdeaCardRow[] = [];

  // 作者原话先落：后面任何一步失败，这句都在。
  messages.push(
    await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'user',
      source: 'user',
      content: text,
    }),
  );

  if (level === 'L0') {
    messages.push(
      await appendMessage({
        ownerId: input.ownerId,
        projectId: input.projectId,
        role: 'system',
        source: 'ai',
        content: chiefNote(intent, level, null),
      }),
    );
    return { messages, addedIdeas, intent, level, agentRole: null, degraded: false, degradedReason: null };
  }

  const target = ROUTE[intent];
  const task = await createAgentTask({
    ownerId: input.ownerId,
    projectId: input.projectId,
    agentRole: target,
    taskInput: { intent, chars: text.length },
  });

  const allowed = availableAgents(level).some((a) => a.role === target);
  if (!allowed) {
    const note = `这句话原本该交给${AGENT_ROLE_LABELS[target]}，但当前是 ${level}，该角色不介入。调高驾驶等级即可。`;
    messages.push(
      await appendMessage({
        ownerId: input.ownerId,
        projectId: input.projectId,
        role: 'agent',
        source: 'ai',
        agentRole: 'editor-in-chief',
        content: note,
        taskId: task.id,
      }),
    );
    await finishAgentTask({
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: task.id,
      expectedVersion: task.version,
      status: 'done',
      output: { intent, routed: false, reason: 'level-too-low' },
    });
    return { messages, addedIdeas, intent, level, agentRole: null, degraded: false, degradedReason: null };
  }

  messages.push(
    await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'agent',
      source: 'ai',
      agentRole: 'editor-in-chief',
      content: chiefNote(intent, level, AGENT_ROLE_LABELS[target]),
      taskId: task.id,
    }),
  );

  const ctx: HandlerContext = {
    ownerId: input.ownerId,
    projectId: input.projectId,
    text,
    level,
    config: input.config,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
  };
  const result = await dispatch(intent, ctx);

  // 思想教练捕捉到的原话先存成素材卡，再用新 id 补 trace。
  const trace = [...result.trace];
  for (const card of result.newCards ?? []) {
    const saved = await addIdeaCard({
      ownerId: input.ownerId,
      projectId: input.projectId,
      tag: card.tag,
      content: card.content,
      source: card.source,
      sourceRef: card.sourceRef,
      supports: card.supports,
      counter: card.counter,
    });
    trace.push(saved.id);
    addedIdeas.push(saved);
  }

  // 草稿二次闸门：只有真正起草成功的段落才套 filterDrafts。
  // 降级说明（人工草稿模式/额度不足）不是草稿，带素材 id 只是指路，不能被当成正文落库。
  if (result.isDraft === true) {
    const safe = filterDrafts([
      {
        text: result.content,
        source: result.source === 'ai' ? 'ai' : 'user',
        trace,
        role: target,
        chapterIdx: 1,
      },
    ]);
    if (safe.length === 0) {
      result.content = '这段草稿没有有效来源，按纪律不落库。请补一句你的观点再起草。';
      trace.length = 0;
    }
  }

  messages.push(
    await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'agent',
      source: result.source,
      agentRole: target,
      content: result.content,
      trace,
      taskId: task.id,
    }),
  );

  // 取消边界（规格 3.4）：中途取消写 agent_tasks.status=cancelled，
  // 已落盘的消息与素材保留，未落盘的生成片段由 chat() 的 abort 丢弃。
  const cancelled = input.signal?.aborted === true;
  await finishAgentTask({
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: task.id,
    expectedVersion: task.version,
    status: cancelled ? 'cancelled' : 'done',
    output: {
      intent,
      routed: true,
      traceCount: trace.length,
      degraded: result.degraded === true,
      degradeReason: result.degradeReason ?? '',
      cancelled,
    },
  });

  return {
    messages,
    addedIdeas,
    intent,
    level,
    agentRole: target,
    degraded: result.degraded === true,
    degradedReason: result.degradeReason ?? null,
    cancelled,
  };
}

async function dispatch(intent: TurnIntent, ctx: HandlerContext): Promise<HandlerResult> {
  switch (intent) {
    case 'capture': return handleCapture(ctx);
    case 'outline': return handleOutline(ctx);
    case 'draft': return handleDraft(ctx);
    case 'review': return handleReview(ctx);
    case 'research': return handleResearch(ctx);
  }
}
