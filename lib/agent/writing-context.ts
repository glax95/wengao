import 'server-only';
import { createHash } from 'node:crypto';
import { getProject, getChapters } from '@/lib/repo/writing';
import { listMessages, listIdeaCards, ensureProjectRevision } from '@/lib/repo/conversation';
import { saveContextSnapshot } from '@/lib/repo/agent-context';
import type { IdeaCardRow, MessageRow, WritingContextSnapshotRow } from '@/lib/db/schema';

/**
 * P6-2 统一写作上下文（规格 3.2）。
 *
 * 所有字段确定性提取，带来源类型与来源 id；AI 推断单列 aiInferences，不混入作者观点。
 * 「已确认观点 / 未确认问题 / 避免表达」不新增旧表列：分别从作者显式确认消息、
 * 教练未答追问、显式回避措辞中提取；提取失败留空，不推断。
 * 长对话按条数与字符预算截断：保留最早核心观点与最近对话。
 */

export type ContextStage = 'capture' | 'outline' | 'draft' | 'review' | 'research' | 'resume';

export type Sourced<T> = { value: T; source: string; sourceId: string };

export type WritingContext = {
  projectId: string;
  stage: ContextStage;
  goal: {
    title: string;
    premise: string;
    reader: string;
    promise: string;
    boundary: string;
    frameworkName: string;
    frameworkParts: string[];
  };
  userWords: Sourced<string>[];
  corePoints: Sourced<string>[];
  confirmedPoints: Sourced<string>[];
  materials: Sourced<string>[];
  counterEvidence: Sourced<string>[];
  openQuestions: Sourced<string>[];
  avoidExpressions: Sourced<string>[];
  structure: { chapterIdx: number; title: string; claim: string; gap: string }[];
  recentDialogue: Sourced<string>[];
  retrieval: Sourced<string>[];
  driveLevel: string;
  stageFromRevision: string;
  /** AI 推断单列，本版始终为空——确定性组装不作推断 */
  aiInferences: Sourced<string>[];
};

const CHAR_BUDGET = 2000;
const RECENT_MESSAGES = 8;

const CONFIRM_RE = /^(确认|对|是|就是这个|没错|就用这个|可以)[，。！\s]*$/;
const AVOID_RE = /(不要写|别用|避免|不要出现|删掉|不要提)/;

function clip(text: string, max = 400): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * 从作者消息里确定性提取「确认」「避免表达」；只认显式措辞，不靠语气猜测。
 * P6.1：确认必须关联到它前一条明确的教练追问/观点，而不是孤零零一句「对」。
 */
export function extractSignals(messages: MessageRow[]) {
  const confirmed: Sourced<string>[] = [];
  const avoid: Sourced<string>[] = [];
  const answeredAgentIds = new Set<string>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (m.role !== 'user' || m.source !== 'user') continue;
    const text = m.content.trim();
    if (CONFIRM_RE.test(text) && confirmed.length < 5) {
      let target: MessageRow | undefined;
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = messages[j]!;
        if (prev.role === 'agent' && (prev.content.includes('？') || prev.content.includes('确认'))) {
          target = prev;
          break;
        }
      }
      const targetText = target ? clip(target.content, 200) : '';
      confirmed.push({
        value: targetText ? `已确认：${targetText}` : text,
        source: 'user',
        sourceId: m.id,
      });
      if (target) answeredAgentIds.add(target.id);
    }
    if (AVOID_RE.test(text) && avoid.length < 5) {
      avoid.push({ value: clip(text), source: 'user', sourceId: m.id });
    }
  }
  return { confirmed, avoid, answeredAgentIds };
}

/**
 * 未确认问题：教练追问（agent 消息里的问句）若没有被作者显式确认，就保留为未答。
 * P6.1：历史确认只关掉它指向的那一条追问，不再让后续所有未决问题一起消失。
 */
export function extractOpenQuestions(messages: MessageRow[], answeredAgentIds: Set<string>): Sourced<string>[] {
  const out: Sourced<string>[] = [];
  for (let i = messages.length - 1; i >= 0 && out.length < 5; i -= 1) {
    const m = messages[i]!;
    if (m.role !== 'agent' || !m.content.includes('？')) continue;
    if (answeredAgentIds.has(m.id)) continue;
    out.push({ value: clip(m.content), source: 'agent', sourceId: m.id });
  }
  return out.reverse();
}

/** 按给定任务确定性组装统一写作上下文；不调用模型，所有字段带来源与 id。 */
export async function buildWritingContext(input: {
  ownerId: string;
  projectId: string;
  stage: ContextStage;
  /** 研究员本轮命中，带出处；不在此处调检索，避免重复 IO */
  retrieval?: Sourced<string>[];
}): Promise<WritingContext> {
  const [project, chapters, messages, cards, revision] = await Promise.all([
    getProject(input.ownerId, input.projectId),
    getChapters(input.projectId),
    listMessages(input.ownerId, input.projectId),
    listIdeaCards(input.ownerId, input.projectId),
    ensureProjectRevision(input.ownerId, input.projectId),
  ]);
  if (!project) throw new Error('找不到这本稿子');

  const { confirmed, avoid, answeredAgentIds } = extractSignals(messages);
  const openQuestions = extractOpenQuestions(messages, answeredAgentIds);

  const fromCard = (c: IdeaCardRow): Sourced<string> => ({
    value: clip(c.content),
    source: c.source,
    sourceId: c.id,
  });
  // listIdeaCards 按创建时间倒序返回；这里 reverse 成正序，预算截断时先保留最早的核心观点。
  const corePoints = cards.filter((c) => c.source === 'user').reverse().map(fromCard);
  const materials = cards.filter((c) => c.source === 'knowledge' || c.source === 'external').reverse().map(fromCard);
  const counterEvidence = cards.filter((c) => Boolean(c.counter)).reverse().map((c) => ({
    value: clip(c.counter ?? ''),
    source: c.source,
    sourceId: c.id,
  }));

  const userMessages = messages.filter((m) => m.role === 'user' && m.source === 'user');
  const recent = messages.slice(-RECENT_MESSAGES);
  // P6.1：作者原话只能来自作者本人。recent 里混有 agent/system 消息，
  // 若直接标成 source='user' 会把教练/主编的话伪装成作者观点喂给起草模型。
  const userWords: Sourced<string>[] = [...userMessages.slice(0, 3), ...userMessages.slice(-RECENT_MESSAGES)]
    .filter((m, i, arr) => arr.findIndex((x) => x.id === m.id) === i)
    .map((m) => ({ value: clip(m.content, 600), source: 'user', sourceId: m.id }));

  const ctx: WritingContext = {
    projectId: input.projectId,
    stage: input.stage,
    goal: {
      title: project.title,
      premise: project.premise,
      reader: project.reader,
      promise: project.promise,
      boundary: project.boundary,
      frameworkName: project.frameworkName,
      frameworkParts: project.frameworkParts,
    },
    userWords,
    corePoints,
    confirmedPoints: confirmed,
    materials,
    counterEvidence,
    openQuestions,
    avoidExpressions: avoid,
    structure: chapters.map((c) => ({ chapterIdx: c.idx, title: c.title, claim: c.claim, gap: c.gap })),
    recentDialogue: recent.map((m) => ({
      value: `${m.role}:${clip(m.content, 200)}`,
      source: m.source,
      sourceId: m.id,
    })),
    retrieval: input.retrieval ?? [],
    driveLevel: revision.driveLevel,
    stageFromRevision: revision.stage,
    aiInferences: [],
  };
  return trimContext(ctx);
}

/** 按任务裁剪与预算截断：起草带观点/素材/结构/反证/避免项；审校带章节与相关素材；追问只带最近对话与未确认问题。 */
function trimContext(ctx: WritingContext): WritingContext {
  const out: WritingContext = { ...ctx };
  const limited = <T>(arr: T[], max: number) => arr.slice(0, max);
  const budget = (arr: Sourced<string>[]) => {
    let used = 0;
    return arr.filter((item) => {
      if (used >= CHAR_BUDGET) return false;
      used += item.value.length;
      return true;
    });
  };

  switch (ctx.stage) {
    case 'capture':
      out.materials = []; out.structure = []; out.retrieval = [];
      out.userWords = budget(limited(out.userWords, 6));
      out.recentDialogue = budget(limited(out.recentDialogue, 6));
      break;
    case 'outline':
      out.retrieval = []; out.counterEvidence = [];
      out.corePoints = budget(out.corePoints);
      break;
    case 'review':
      out.userWords = []; out.retrieval = [];
      out.materials = budget(out.materials);
      break;
    case 'research':
      out.structure = []; out.counterEvidence = [];
      out.materials = budget(out.materials);
      break;
    case 'resume':
      out.materials = []; out.retrieval = [];
      out.userWords = budget(limited(out.userWords, 6));
      break;
    case 'draft':
    default:
      out.userWords = budget(out.userWords);
      out.corePoints = budget(out.corePoints);
      out.materials = budget(out.materials);
      out.counterEvidence = budget(out.counterEvidence);
      out.avoidExpressions = budget(out.avoidExpressions);
      break;
  }
  return out;
}

/**
 * 递归规范化：JSON.stringify 的第二个参数是全局字段白名单，
 * 只传顶层键会把嵌套对象的字段一起过滤掉（嵌套内容变了哈希却不变）。
 * P6.1 改为逐层排序键后整体序列化。
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonicalize((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** 稳定哈希：同样的上下文得到同样的摘要，嵌套任意层级的内容变化都会改变摘要。 */
export function contextHash(ctx: WritingContext): string {
  return createHash('sha256').update(JSON.stringify(canonicalize(ctx))).digest('hex');
}

/** 组装并落快照；返回快照与上下文，供本轮起草/交接复用。 */
export async function snapshotWritingContext(input: {
  ownerId: string;
  projectId: string;
  stage: ContextStage;
  retrieval?: Sourced<string>[];
  /** 用户纠正时指向上一版快照；首版留空 */
  supersedesId?: string | null;
  /** P6.1：复用编排层已组装好的同一份上下文，避免一轮内建两次导致起草与快照不一致、IO 翻倍 */
  context?: WritingContext | null;
}): Promise<{ context: WritingContext; snapshot: WritingContextSnapshotRow }> {
  const context = input.context ?? await buildWritingContext(input);
  const snapshot = await saveContextSnapshot({
    ownerId: input.ownerId,
    projectId: input.projectId,
    stage: input.stage,
    contextHash: contextHash(context),
    supersedesId: input.supersedesId ?? null,
    payload: context as unknown as Record<string, unknown>,
  });
  return { context, snapshot };
}
