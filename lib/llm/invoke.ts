import 'server-only';
import { promptDigest } from '@/lib/llm/endpoint-security';
import {
  chat,
  isRetryable,
  LLMError,
  type ChatMessage,
  type ChatOptions,
  type LLMConfig,
  type Provider,
} from '@/lib/llm/client';
import { commitReservation, consumeQuota, refundReservation } from '@/lib/llm/quota';
import { recordLlmCall } from '@/lib/repo/agent-context';
import { tokensFromUsage } from '@/lib/agent/cost';
import { roleForPurpose } from '@/lib/agent/roles';

/**
 * P6-2 统一模型调用：占用额度 → 有限重试 → 逐次审计 → 成功/失败退还。
 * 起草、消融差异分析、复盘都走这里，避免每条路径各写一套退款与错误分类。
 *
 * 纪律：
 * - 五类结果 unconfigured / call_failed / empty_content / business_invalid / success；
 *   business_invalid 由调用方在拿到 text 后判定（如草稿 TRACE 不合格），用 refund() 退还。
 * - 审计只写 prompt 哈希与用量，不写明文 Key、不写完整 Prompt。
 * - 一次占用最多退一次（refundOnce）；退到 consume 当日，跨零点不退错日。
 * - 只对 rate/server/network 重试（复用 isRetryable），最多 maxAttempts 次，短退避；
 *   auth/config/empty/aborted 不重试。取消与超时立即停。
 */

export type InvokeKind =
  | 'unconfigured'
  | 'call_failed'
  | 'empty_content'
  | 'business_invalid'
  | 'success';

/** 审计/溯源共用的状态映射：调用方不用再猜 kind 对应哪条审计状态。 */
export const INVOKE_STATUS: Record<InvokeKind, string> = {
  unconfigured: 'unconfigured',
  call_failed: 'call_failed',
  empty_content: 'empty_content',
  business_invalid: 'business_invalid',
  success: 'success',
};

export function invokeStatusOf(kind: InvokeKind): string {
  return INVOKE_STATUS[kind];
}

export type InvokeResult = {
  kind: InvokeKind;
  text: string;
  /** 与 llm_calls.prompt_hash / ablation_provenance.prompt_hash 同一个摘要 */
  promptHash: string;
  /** 给人看的准确原因，不冒充 AI 正文 */
  reason: string | null;
  errorKind: string | null;
  attempts: number;
  /** 调用方判定业务校验失败后调用；幂等，一次占用最多退一次 */
  refund: () => Promise<void>;
  /**
   * 业务校验未采纳时调用：追加一条 business_invalid 审计（原 success 行保留表示模型确有返回），
   * 并退还额度。幂等。让 business_invalid 成为真实可观测的结果类别，而不是空枚举。
   */
  markBusinessInvalid: (reason: string) => Promise<void>;
};

export type InvokeInput = {
  ownerId: string;
  projectId: string;
  purpose: string;
  config: LLMConfig | null;
  messages: ChatMessage[];
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  /** 默认 2 次（首次 + 1 次重试）；取消与不可重试错误不占用重试 */
  maxAttempts?: number;
  taskId?: string;
  params?: Record<string, unknown>;
  /** P8.10：本调用归属的逻辑轮次，写入审计供 turnId 联查 */
  turnId?: string;
  /** P9.6：发起调用的 Agent 角色；未知用途不传，不冒充角色 */
  agentRole?: string;
  /** P9.6：Prompt/任务说明版本，供回归对比 */
  promptVersion?: string;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 统一执行一次模型调用：占额→重试→逐次审计→失败退还，返回五类结果之一。 */
export async function invokeModel(input: InvokeInput): Promise<InvokeResult> {
  const hash = promptDigest(input.messages);
  // reservationId 在占额后才知道；审计调用点用展开补齐，不在 baseAudit 固定。
  const baseAudit = {
    ownerId: input.ownerId,
    projectId: input.projectId,
    purpose: input.purpose,
    provider: input.config?.provider ?? 'keyless',
    model: input.config?.model ?? '',
    promptHash: hash,
    params: input.params ?? {},
    taskId: input.taskId ?? null,
    agentRole: input.agentRole ?? roleForPurpose(input.purpose),
    ...(input.promptVersion ? { promptVersion: input.promptVersion } : {}),
  };
  let activeReservationId: string | null = null;
  const withAuditLinks = () => ({
    ...(activeReservationId ? { reservationId: activeReservationId } : {}),
    ...(input.turnId ? { turnId: input.turnId } : {}),
  });

  const noopRefund = async () => undefined;
  const noopMark = async () => undefined;

  if (!input.config) {
    await recordLlmCall({ ...baseAudit, status: 'unconfigured', errorKind: 'unconfigured', latencyMs: 0, attempt: 0 }).catch(() => undefined);
    return {
      kind: 'unconfigured', text: '', reason: '模型未配置', errorKind: 'unconfigured',
      promptHash: hash, attempts: 0, refund: noopRefund, markBusinessInvalid: noopMark,
    };
  }
  const config = input.config;
  // P8.1：accepted 才是「本次是否占到额度」；allowed 是占额后的余量，最后一格时为 false 但仍应调用。
  const quota = await consumeQuota(input.ownerId, config.provider as Provider);
  if (!quota.accepted) {
    return {
      kind: 'call_failed', text: '', reason: quota.reason ?? '额度不足', errorKind: 'rate',
      promptHash: hash, attempts: 0, refund: noopRefund, markBusinessInvalid: noopMark,
    };
  }
  const reservationId = quota.reservationId;
  activeReservationId = reservationId;

  // P8.1：退款幂等在数据库层（reservation 状态条件迁移），不再依赖进程内布尔。
  // 双重保险：闭包内 still 保留一次性标记，减少重复写库；真正兜底是 refundReservation 的 WHERE status。
  let refundAttempted = false;
  const refund = async () => {
    if (refundAttempted) return;
    refundAttempted = true;
    if (!reservationId) return; // custom 或历史路径无预留，无需退
    try {
      await refundReservation(input.ownerId, reservationId);
    } catch (err) {
      console.error('[invokeModel] 配额退还失败，需 GC 兜底', {
        ownerId: input.ownerId, provider: config.provider, reservationId, day: quota.day, err,
      });
    }
  };
  // 调用成功即结算为 committed，避免被过期 GC 误退；业务未采纳时 refund 再从 committed 退回。
  let committed = false;
  const commit = async () => {
    if (committed || !reservationId) return;
    committed = true;
    try {
      await commitReservation(input.ownerId, reservationId);
    } catch (err) {
      console.error('[invokeModel] 预留结算失败，GC 可能按超时退还', {
        ownerId: input.ownerId, reservationId, err,
      });
    }
  };

  const maxAttempts = Math.max(1, input.maxAttempts ?? 2);
  let lastError: LLMError | null = null;
  let attempt = 0;

  for (attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (input.signal?.aborted) {
      lastError = new LLMError('aborted', '本次调用已取消。');
      break;
    }
    const started = Date.now();
    try {
      const options: ChatOptions = {
        messages: input.messages,
        config,
      };
      if (input.signal) options.signal = input.signal;
      if (input.fetchImpl) options.fetchImpl = input.fetchImpl;
      const result = await chat(options);
      await recordLlmCall({
        ...baseAudit,
        ...withAuditLinks(),
        status: 'success',
        errorKind: null,
        usage: result.usage ? (result.usage as unknown as Record<string, unknown>) : null,
        tokenEstimate: tokensFromUsage(result.usage as unknown as Record<string, unknown> | undefined),
        latencyMs: Date.now() - started,
        attempt,
      }).catch(() => undefined);
      // 模型确有返回：结算预留为 committed，避免超时 GC 误退；业务未采纳再由 markBusinessInvalid 退。
      await commit();
      let marked = false;
      const markBusinessInvalid = async (reason: string) => {
        if (marked) return;
        marked = true;
        // append-only：原 success 行表示模型确有返回，这条表示业务未采纳。
        await recordLlmCall({
          ...baseAudit,
          ...withAuditLinks(),
          status: 'business_invalid',
          errorKind: 'business_invalid',
          params: { ...baseAudit.params, reason: reason.slice(0, 300) },
          latencyMs: Date.now() - started,
          attempt,
        }).catch(() => undefined);
        await refund();
      };
      return { kind: 'success', text: result.text, reason: null, errorKind: null, promptHash: hash, attempts: attempt, refund, markBusinessInvalid };
    } catch (err) {
      const le = err instanceof LLMError ? err : new LLMError('network', err instanceof Error ? err.message : String(err));
      lastError = le;
      await recordLlmCall({
        ...baseAudit,
        ...withAuditLinks(),
        status: le.kind === 'empty' ? 'empty_content' : 'call_failed',
        errorKind: le.kind,
        latencyMs: Date.now() - started,
        attempt,
      }).catch(() => undefined);
      // 取消/超时优先停；不可重试错误也停。
      if (input.signal?.aborted || le.kind === 'aborted' || !isRetryable(le.kind)) break;
      if (attempt < maxAttempts) await sleep(120 * attempt);
    }
  }

  // 走到这里没有成功正文：退额度并返回准确类别。
  await refund();
  const empty = lastError?.kind === 'empty';
  return {
    kind: empty ? 'empty_content' : 'call_failed',
    text: '',
    reason: lastError?.message ?? '模型调用失败',
    errorKind: lastError?.kind ?? 'network',
    promptHash: hash,
    attempts: attempt,
    refund, // 已退；再调用幂等无副作用
    markBusinessInvalid: noopMark, // 失败无正文，不存在业务采纳问题
  };
}
