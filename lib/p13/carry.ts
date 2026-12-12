/**
 * P13.5 写作接力的确定性决策（纯函数）：只按真实任务状态与已有正文推导一个继续项和一个最小动作。
 * 不调模型、不新建待办、不改正文、不改任务阶段。最近编辑为主，真实待处理/最近进展只作加分。
 */
import { validateFormBlocks } from '@/lib/p11/output-schemas';
import { contentFormLabel } from '@/lib/p11/taxonomy';

export type CarryBlock = {
  id: string;
  ordinal: number;
  blockType: string;
  title: string;
  plainText: string;
  createdBy: string;
  confirmedBy: string | null;
  sourceRefs: unknown[];
  structured: Record<string, unknown>;
};

export type CarryCandidate = {
  id: string;
  projectId: string;
  title: string;
  contentForm: string;
  workflowStatus: string;
  /** 任务或当前版本正文的最近编辑时刻（ISO），不取创建时间。 */
  lastEditedAt: string;
  blocks: CarryBlock[];
  recentProgress: boolean;
};

export type NextAction = {
  text: string;
  basis: 'form' | 'block' | 'task';
  sourceKind: 'writing_output' | 'output_block';
  sourceId: string;
};

export type CarryDecision = {
  candidate: CarryCandidate;
  action: NextAction;
  priorityReason: string;
};

const FINISHED_STATUSES = new Set(['done', 'archived']);
const PENDING_BONUS_MS = 6 * 60 * 60 * 1000;
const RECENT_PROGRESS_BONUS_MS = 3 * 60 * 60 * 1000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function blockLabel(block: CarryBlock): string {
  return block.title.trim() || block.plainText.trim().slice(0, 30) || `第 ${block.ordinal} 段`;
}

/**
 * 从真实块数据中找可验证的待处理信号；没有任何信号也允许继续写作，只是不加分。
 */
export function carrySignals(candidate: CarryCandidate): { pending: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const validation = validateFormBlocks(
    candidate.contentForm,
    candidate.blocks.map((b) => ({ blockType: b.blockType, structured: asRecord(b.structured) })),
  );
  if (!validation.ok) reasons.push(`结构校验：${validation.reason}`);
  const unconfirmed = candidate.blocks.filter((b) => b.createdBy === 'ai' && !b.confirmedBy);
  if (unconfirmed.length > 0) reasons.push(`${unconfirmed.length} 条 AI 草稿尚未确认`);
  const pending = candidate.blocks.filter((b) => asRecord(b.structured).status === 'pending');
  if (pending.length > 0) reasons.push(`${pending.length} 条论点还标着待补依据`);
  return { pending: reasons.length > 0, reasons };
}

/**
 * 生成唯一一个最小下一步。优先修真实阻塞，其次补依据/确认草稿，最后从现有正文接着写。
 */
export function proposeNextAction(candidate: CarryCandidate): NextAction {
  const form = contentFormLabel(candidate.contentForm) ?? candidate.contentForm;
  const validation = validateFormBlocks(
    candidate.contentForm,
    candidate.blocks.map((b) => ({ blockType: b.blockType, structured: asRecord(b.structured) })),
  );
  if (!validation.ok) {
    return { text: `先修一处结构问题：${validation.reason}`, basis: 'form', sourceKind: 'writing_output', sourceId: candidate.id };
  }
  const pending = candidate.blocks.find((b) => asRecord(b.structured).status === 'pending');
  if (pending) {
    return {
      text: `给「${blockLabel(pending)}」补上依据，或把待补标记改成已确认。`,
      basis: 'block', sourceKind: 'output_block', sourceId: pending.id,
    };
  }
  const unconfirmed = candidate.blocks.find((b) => b.createdBy === 'ai' && !b.confirmedBy);
  if (unconfirmed) {
    return {
      text: `为「${blockLabel(unconfirmed)}」补一条来源，或确认这条草稿。`,
      basis: 'block', sourceKind: 'output_block', sourceId: unconfirmed.id,
    };
  }
  if (candidate.blocks.length === 0) {
    return {
      text: `给《${candidate.title}》写下第一段${form}正文。`,
      basis: 'task', sourceKind: 'writing_output', sourceId: candidate.id,
    };
  }
  const first = [...candidate.blocks].sort((a, b) => a.ordinal - b.ordinal)[0];
  if (!first) {
    return { text: `打开《${candidate.title}》继续写。`, basis: 'task', sourceKind: 'writing_output', sourceId: candidate.id };
  }
  return {
    text: `接着改「${blockLabel(first)}」这一段。`,
    basis: 'block', sourceKind: 'output_block', sourceId: first.id,
  };
}

/**
 * 选出一个继续项。排序主键是最近编辑时刻，真实待处理 +6h、近 14 天有写作进展 +3h；
 * 不用创建时间、不用 AI 猜测。无未完成任务时返回 null。
 */
export function chooseCarryTask(candidates: CarryCandidate[]): CarryDecision | null {
  const ranked = candidates
    .filter((c) => !FINISHED_STATUSES.has(c.workflowStatus))
    .map((candidate) => {
      const signals = carrySignals(candidate);
      const score = Date.parse(candidate.lastEditedAt)
        + (signals.pending ? PENDING_BONUS_MS : 0)
        + (candidate.recentProgress ? RECENT_PROGRESS_BONUS_MS : 0);
      return { candidate, signals, score };
    })
    .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));
  const top = ranked[0];
  if (!top) return null;
  if (Number.isNaN(top.score)) return null;
  const bits = [`最近编辑 ${top.candidate.lastEditedAt.slice(0, 10)}`];
  if (top.candidate.recentProgress) bits.push('近期有真实写作进展');
  bits.push(...top.signals.reasons);
  return {
    candidate: top.candidate,
    action: proposeNextAction(top.candidate),
    priorityReason: bits.join('；'),
  };
}
