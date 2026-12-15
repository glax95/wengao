import 'server-only';
import { createHash } from 'node:crypto';
import { getProject, getChapters } from '@/lib/repo/writing';
import { listMessages, listIdeaCards, ensureProjectRevision } from '@/lib/repo/conversation';
import { saveContextSnapshot } from '@/lib/repo/agent-context';
import { wrapUntrustedData } from '@/lib/agent/untrusted';
import { collectPersonalKnowledge } from '@/lib/repo/personal-knowledge';
import { getActiveInterview, type InterviewScope } from '@/lib/repo/interview-sessions';
import {
  listInterviewCandidates, listInterviewRawAnswers,
} from '@/lib/repo/interview-candidates';
import { getLatestTopicInterviewSummary } from '@/lib/repo/topic-interview-summaries';
import { getTopic } from '@/lib/repo/topics';
import { getWritingOutput, getLatestProfile } from '@/lib/repo/writing-outputs';
import type {
  IdeaCardRow, InterviewMaterialCandidateRow, MessageRow, WritingContextSnapshotRow,
} from '@/lib/db/schema';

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
  /** AI 推断单列：只放 source=ai 的卡，确定性组装不把它混进作者观点 */
  aiInferences: Sourced<string>[];
  /** P11.4b 跨项目个人知识命中（已确认资产/关系/知识源），带来源项目、出处与时效 */
  personalKnowledge: Sourced<string>[];
  /** 命中条数与 token 预算，便于审计「注入了多少、有没有被截断」 */
  personalKnowledgeMeta: PersonalKnowledgeMeta;
  /** P14.3：当前 scope 的持久化采访状态；null 表示没有 session */
  interview: InterviewContextView | null;
  /** P16：作者已确认的采访素材，可作为写作资产 */
  interviewConfirmedMaterials: Sourced<string>[];
  /** P16：作者原始回答，保留精确消息来源 */
  interviewRawAnswers: Sourced<string>[];
  /** P16：未确认的素材候选/AI 派生内容，绝不能当作者观点 */
  interviewPendingMaterials: Sourced<string>[];
  /** P16：采访小结（派生），作者确认状态单独标记 */
  interviewSummary: TopicInterviewSummaryView | null;
  /** P14.3：当前 Topic（P12）视图 */
  topic: TopicContextView | null;
  /** P14.3：当前 WritingTask / 作品画像（P11）视图 */
  writingTask: WritingTaskContextView | null;
  /** P14.3：章节正文（含来源 id），不只保标题与 claim */
  chapterBodies: Sourced<string>[];
  /** P14.3：合并后的素材缺口（采访跳过 + 选题证据缺口 + 章节 gap） */
  materialGaps: string[];
  /** P14.3：整份上下文的预算与实际用量（近似 token） */
  contextMeta: ContextMeta;
  /** P14.3：被裁剪的字段与原因 */
  omitted: string[];
};

export type PersonalKnowledgeMeta = {
  count: number;
  tokens: number;
  tokenBudget: number;
  truncated: boolean;
  query: string;
  /** 关掉时的原因：resume 阶段不需要历史沉淀，或调用方显式关闭 */
  skipped: string;
};

/** P14.3 采访上下文视图：状态来自持久化 session，不来自浏览器 state。 */
export type InterviewContextView = {
  sessionId: string;
  status: string;
  scopeType: string;
  scopeId: string | null;
  goal: string;
  /** 逐题状态；已答/已跳过都保留，供去重与缺口判断 */
  questions: Array<{ id: string; text: string; gapType: string; status: string; direction: string }>;
  currentQuestionId: string | null;
  contextHash: string;
};

/** P16 §9.2：采访产物必须分层进写作上下文，未确认候选不得混入作者观点。 */
export type TopicInterviewSummaryView = {
  id: string;
  version: number;
  status: string;
  modelStatus: string;
  payload: Record<string, unknown>;
  authorNote: string;
};

export type TopicSourceRefView = {
  type: string;
  id: string;
  /** 原文位置/摘录定位；只有来源行里真实存在才填，不根据关键词猜测 */
  locator: string;
};

export type TopicContextView = {
  id: string;
  title: string;
  coreQuestion: string;
  coreAngle: string;
  evidenceGaps: string[];
  /** 作者已确认字段，不把 AI 角度写成作者立场 */
  confirmedFields: string[];
  /** 选题原始来源及原文位置，供教练问题引用 */
  sourceRefs: TopicSourceRefView[];
};

export type WritingTaskContextView = {
  id: string;
  title: string;
  contentForm: string;
  primaryPurpose: string;
  channelFamily: string;
  audience: string;
};

export type ContextMeta = {
  tokenBudget: number;
  tokensUsed: number;
  /** 被裁剪的字段名与原因；审计时能回答「省略了什么」 */
  omitted: string[];
};

const EMPTY_PERSONAL_META: PersonalKnowledgeMeta = {
  count: 0, tokens: 0, tokenBudget: 0, truncated: false, query: '', skipped: '',
};

const CHAR_BUDGET = 2000;
const RECENT_MESSAGES = 8;
/** 跨项目个人知识的 token 预算：按阶段取用，不相关（BM25 0 分）一律不注入。 */
const PERSONAL_TOKEN_BUDGET: Record<ContextStage, number> = {
  capture: 300,
  outline: 400,
  draft: 700,
  review: 500,
  research: 800,
  resume: 0,
};
const PERSONAL_LIMIT: Record<ContextStage, number> = {
  capture: 3, outline: 4, draft: 6, review: 4, research: 6, resume: 0,
};
/** 各角色按需取用：思想教练看自己过去的判断，研究员看资料，写作/批判看资产与反证。 */
const PERSONAL_KINDS: Record<ContextStage, ReadonlyArray<'idea' | 'relation' | 'knowledge'>> = {
  capture: ['idea', 'relation'],
  outline: ['idea', 'relation'],
  draft: ['idea', 'relation', 'knowledge'],
  review: ['idea', 'relation', 'knowledge'],
  research: ['knowledge', 'idea'],
  resume: [],
};

const CONFIRM_RE = /^(确认|对|是|就是这个|没错|就用这个|可以)[，。！\s]*$/;
const AVOID_RE = /(不要写|别用|避免|不要出现|删掉|不要提)/;

/** 纯确认短句（对/确认/可以…）不是观点：由 extractSignals 处理为确认关联，绝不落 user 素材卡。 */
export function isBareConfirmation(text: string): boolean {
  return CONFIRM_RE.test(text.trim());
}

/**
 * P7 确认卡：作者「对/确认」关联到前一条具体 AI 消息后产出，
 * source='confirmed'、confirmed_ref 指向目标消息 id，走 orchestrator 的 newCards 落库。
 */
export type ConfirmationCard = {
  tag: string;
  content: string;
  source: 'confirmed';
  /** 作者确认消息 id，供编排层只落本轮、避免历史确认重复落库 */
  sourceRef: string;
  /** 被确认的目标 AI 消息 id */
  confirmedRef: string;
};

function clip(text: string, max = 400): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/**
 * 从作者消息里确定性提取「确认」「避免表达」；只认显式措辞，不靠语气猜测。
 * P6.1：确认必须关联到它前一条明确的教练追问，而不是孤零零一句「对」。
 * P7 深审修订三处：
 *   ① 只认 idea-coach 的追问（含问号），不再把含「确认」二字的 AI 大纲提议等文本当成被确认对象——
 *      否则作者回一句「对」就把 AI 的话写成「作者已确认」的观点卡，冒充作者思想。
 *   ② 只往前找最近一条符合条件的消息，不做无界扫描到很早以前的历史消息。
 *   ③ 落卡不再受 `confirmed.length < 5` 限制——那是展示栏位的预算，不是作者确认能否落库的门槛；
 *      历史确认超过 5 条后静默不落卡是真丢数据。裁剪交给 trimContext 的 CHAR_BUDGET。
 * `excludedTargets` 是已被作者排除的确认卡所指向的 AI 消息 id；这些目标不再产卡/进摘要，
 * 否则「排除」后下一轮起草又通过消息历史把它带回来。
 */
export function extractSignals(
  messages: MessageRow[],
  excludedTargets: ReadonlySet<string> = new Set(),
): {
  confirmed: Sourced<string>[];
  avoid: Sourced<string>[];
  answeredAgentIds: Set<string>;
  confirmationCards: ConfirmationCard[];
} {
  const confirmed: Sourced<string>[] = [];
  const avoid: Sourced<string>[] = [];
  const confirmationCards: ConfirmationCard[] = [];
  const answeredAgentIds = new Set<string>();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (m.role !== 'user' || m.source !== 'user') continue;
    const text = m.content.trim();
    if (CONFIRM_RE.test(text)) {
      let target: MessageRow | undefined;
      // 只往前找最近一条 AI 追问，且必须带问号。
      // 不能用「含确认二字」作判据：AI 大纲提议/主编说明里就有「确认」，
      // 作者回一句「对」会把 AI 的话写成「作者已确认」的观点卡，冒充作者思想。
      // 也不强求 agentRole==='idea-coach'：追问也可能由主编发出，且历史消息未必带该标签。
      for (let j = i - 1; j >= 0; j -= 1) {
        const prev = messages[j]!;
        if (prev.role === 'agent' && prev.content.includes('？')) {
          target = prev;
          break;
        }
      }
      // 孤立「对」、指向被排除的目标、或被排除的确认本身：都不产卡、不进摘要、不关任何未决问题。
      if (target && !excludedTargets.has(target.id) && !excludedTargets.has(m.id)) {
        const targetText = clip(target.content, 200);
        confirmed.push({ value: `已确认：${targetText}`, source: 'confirmed', sourceId: m.id });
        confirmationCards.push({
          tag: 'claim',
          content: targetText,
          source: 'confirmed',
          sourceRef: m.id,
          confirmedRef: target.id,
        });
        answeredAgentIds.add(target.id);
      }
    }
    if (AVOID_RE.test(text) && avoid.length < 5) {
      avoid.push({ value: clip(text), source: 'user', sourceId: m.id });
    }
  }
  return { confirmed, avoid, answeredAgentIds, confirmationCards };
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

/**
 * P11.4b 跨项目个人知识装配。
 * 只把作者已确认的思想资产/关系与启用的资料注入；AI 未确认资产即便命中也不混进「作者观点」。
 * 每条都写清来源项目、出处、确认状态与时效，过期/未核验如实标注，不当当前事实。
 */
async function assemblePersonalKnowledge(input: {
  ownerId: string;
  stage: ContextStage;
  query: string;
  personal?: { enabled?: boolean; query?: string; limit?: number; tokenBudget?: number; kinds?: ReadonlyArray<'idea' | 'relation' | 'knowledge'> } | null;
}): Promise<{ items: Sourced<string>[]; meta: PersonalKnowledgeMeta }> {
  const stage = input.stage;
  if (input.personal?.enabled === false) {
    return { items: [], meta: { ...EMPTY_PERSONAL_META, skipped: '调用方关闭' } };
  }
  const limit = Math.max(1, Math.min(10, input.personal?.limit ?? PERSONAL_LIMIT[stage]));
  const tokenBudget = Math.max(0, input.personal?.tokenBudget ?? PERSONAL_TOKEN_BUDGET[stage]);
  if (limit === 0 || tokenBudget === 0) {
    return { items: [], meta: { ...EMPTY_PERSONAL_META, skipped: '本阶段不需要历史沉淀' } };
  }
  const query = (input.personal?.query ?? input.query).trim();
  const batch = await collectPersonalKnowledge(input.ownerId, {
    query,
    limit,
    tokenBudget,
    kinds: input.personal?.kinds ?? PERSONAL_KINDS[stage],
  }).catch(() => null);
  if (!batch) {
    return { items: [], meta: { ...EMPTY_PERSONAL_META, query, skipped: '检索不可用，本轮不注入' } };
  }
  const items = batch.hits
    // 未确认的 AI 资产不得冒充作者观点进上下文。
    .filter((hit) => hit.kind !== 'idea' || hit.confirmed)
    .map((hit) => {
      const time = hit.sourceTime ? hit.sourceTime.slice(0, 10) : '日期未标';
      const freshness = hit.stale ? '｜时效存疑' : hit.timeliness === 'unverified' ? '｜时效未核验' : '';
      const status = hit.status ? `｜${hit.status}` : '';
      const value = `［来自《${hit.projectTitle}》｜${hit.sourceRef}${status}｜${time}${freshness}］${hit.title}：${hit.content}`;
      return {
        value: hit.kind === 'knowledge'
          ? wrapUntrustedData({ kind: hit.source, sourceRef: hit.sourceRef, content: value })
          : value,
        source: `personal:${hit.kind}`,
        sourceId: hit.id,
      };
    });
  return {
    items,
    meta: {
      count: items.length,
      tokens: batch.tokens,
      tokenBudget: batch.tokenBudget,
      truncated: batch.truncated,
      query,
      skipped: '',
    },
  };
}

/** 来源引用是历史 JSONB，形状不固定；只保留能明确识别 id 的项，不把整段文本当来源 id。 */
function topicSourceRefsOf(value: unknown): TopicSourceRefView[] {
  if (!Array.isArray(value)) return [];
  const out: TopicSourceRefView[] = [];
  for (const item of value.slice(0, 12)) {
    if (typeof item === 'string') {
      if (item.trim()) out.push({ type: 'unknown', id: item.trim().slice(0, 200), locator: '' });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = [obj.sourceId, obj.id, obj.sourceRef, obj.ref]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
    if (!id) continue;
    const locator = [obj.locator, obj.excerpt, obj.quote, obj.position]
      .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
    out.push({
      type: typeof obj.type === 'string' ? obj.type.slice(0, 60) : 'unknown',
      id: id.trim().slice(0, 200),
      locator: locator ? clip(locator, 160) : '',
    });
  }
  return out;
}

/** P14.3：装配当前 scope 的采访/Topic/WritingTask 视图；Topic/Task 跨项目必须抛错，不静默降级。 */
async function assembleScopeContext(input: {
  ownerId: string;
  projectId: string;
  scope?: InterviewScope | null;
}): Promise<{
  interview: InterviewContextView | null;
  topic: TopicContextView | null;
  writingTask: WritingTaskContextView | null;
  interviewConfirmedMaterials: Sourced<string>[];
  interviewRawAnswers: Sourced<string>[];
  interviewPendingMaterials: Sourced<string>[];
  interviewSummary: TopicInterviewSummaryView | null;
}> {
  const scope = input.scope ?? { type: 'project' as const };
  const [interview, topic, writingTask, candidates, summaryRow] = await Promise.all([
    getActiveInterview(input.ownerId, input.projectId, scope).then((view) => view ? ({
      sessionId: view.session.id,
      status: view.session.status,
      scopeType: view.session.scopeType,
      scopeId: view.session.scopeId,
      goal: view.session.goal,
      questions: view.questions.map((q) => ({
        id: q.id, text: q.text, gapType: q.gapType, status: q.status, direction: q.direction,
      })),
      currentQuestionId: view.session.currentQuestionId,
      contextHash: view.session.contextHash,
    }) : null).catch(() => null),
    scope.type === 'topic'
      ? (async () => {
          const row = await getTopic(input.ownerId, scope.id);
          if (!row) return null;
          if (row.scopeProjectId && row.scopeProjectId !== input.projectId) {
            throw new Error('这条选题属于另一本稿子');
          }
          return {
            id: row.id,
            title: row.title,
            coreQuestion: row.coreQuestion,
            coreAngle: row.coreAngle,
            evidenceGaps: row.evidenceGaps,
            confirmedFields: row.ownerConfirmedFields,
            sourceRefs: topicSourceRefsOf(row.sourceRefs),
          };
        })()
      : null,
    scope.type === 'writing_task'
      ? (async () => {
          const output = await getWritingOutput(input.ownerId, scope.id);
          if (!output) return null;
          if (output.projectId !== input.projectId) throw new Error('这个写作任务属于另一本稿子');
          const profile = await getLatestProfile(input.ownerId, scope.id).catch(() => null);
          const value = profile?.profileJson;
          return {
            id: output.id,
            title: output.title,
            contentForm: value?.contentForm ?? '',
            primaryPurpose: value?.primaryPurpose ?? '',
            channelFamily: value?.channelFamily ?? '',
            audience: value?.audience?.description ?? '',
          };
        })()
      : null,
    scope.type === 'topic'
      ? listInterviewCandidates(input.ownerId, input.projectId, 'all', scope.id).catch(() => []) as Promise<InterviewMaterialCandidateRow[]>
      : Promise.resolve([] as InterviewMaterialCandidateRow[]),
    scope.type === 'topic'
      ? getLatestTopicInterviewSummary(input.ownerId, scope.id).catch(() => null)
      : Promise.resolve(null),
  ]);

  const confirmedMaterials: Sourced<string>[] = candidates
    .filter((c) => c.status === 'confirmed')
    .map((c) => ({ value: clip(c.content, 500), source: 'confirmed', sourceId: c.id }));
  const pendingMaterials: Sourced<string>[] = candidates
    .filter((c) => c.status === 'pending')
    .map((c) => ({
      value: `[${c.materialKind}｜AI 提炼，待作者确认，不得当作作者观点] ${clip(c.content, 400)}｜原文摘录：${clip(c.quote, 120)}`,
      source: 'pending',
      sourceId: c.id,
    }));
  const rawAnswers = await listInterviewRawAnswers(
    input.ownerId,
    input.projectId,
    candidates.map((c) => c.sourceMessageId),
  ).catch(() => []);
  const rawAnswerItems: Sourced<string>[] = rawAnswers.map((m) => ({
    value: clip(m.content, 600),
    source: 'author_quote',
    sourceId: m.id,
  }));
  const summary: TopicInterviewSummaryView | null = summaryRow ? {
    id: summaryRow.id,
    version: summaryRow.version,
    status: summaryRow.status,
    modelStatus: summaryRow.modelStatus,
    payload: summaryRow.payloadJson,
    authorNote: summaryRow.authorNote,
  } : null;

  return {
    interview, topic, writingTask,
    interviewConfirmedMaterials: confirmedMaterials,
    interviewRawAnswers: rawAnswerItems,
    interviewPendingMaterials: pendingMaterials,
    interviewSummary: summary,
  };
}

/** 按给定任务确定性组装统一写作上下文；不调用模型，所有字段带来源与 id。 */
export async function buildWritingContext(input: {
  ownerId: string;
  projectId: string;
  stage: ContextStage;
  /** 研究员本轮命中，带出处；不在此处调检索，避免重复 IO */
  retrieval?: Sourced<string>[];
  /**
   * P11.4b 跨项目个人知识：可注入、可关闭。query 缺省用本轮作者原话；
   * 不相关（BM25 无正分）不注入，全部在 token 预算内。
   */
  personal?: {
    enabled?: boolean;
    query?: string;
    limit?: number;
    tokenBudget?: number;
    kinds?: ReadonlyArray<'idea' | 'relation' | 'knowledge'>;
  } | null;
  /** P14.3：采访 scope；传入后装配持久化 session / Topic / WritingTask 视图 */
  interview?: { scope?: InterviewScope | null } | null;
}): Promise<WritingContext> {
  const [project, chapters, messages, cards, revision] = await Promise.all([
    getProject(input.ownerId, input.projectId),
    getChapters(input.ownerId, input.projectId),
    listMessages(input.ownerId, input.projectId),
    listIdeaCards(input.ownerId, input.projectId),
    ensureProjectRevision(input.ownerId, input.projectId),
  ]);
  if (!project) throw new Error('找不到这本稿子');

  // P7 深审：被作者排除的确认卡，其关联目标不能再从消息历史复活进起草上下文。
  const excludedTargets = new Set(
    cards.filter((c) => c.status === 'excluded' && c.confirmedRef).map((c) => c.confirmedRef as string),
  );
  const { confirmed, avoid, answeredAgentIds } = extractSignals(messages, excludedTargets);
  const openQuestions = extractOpenQuestions(messages, answeredAgentIds);

  // 外部资料（knowledge/external）进入 Prompt 前加不可信边界；作者原话与 AI 推断保持原样。
  const fromCard = (c: IdeaCardRow, untrusted = false): Sourced<string> => {
    const value = clip(c.content);
    return {
      value: untrusted ? wrapUntrustedData({ kind: c.source, sourceRef: c.sourceRef || c.id, content: value }) : value,
      source: c.source,
      sourceId: c.id,
    };
  };
  // P7：excluded 卡一律不进起草；核心观点取 user + confirmed，AI 推断恒单列、不冒充作者观点。
  const active = cards.filter((c) => c.status !== 'excluded');
  // listIdeaCards 按创建时间倒序返回；这里 reverse 成正序，预算截断时先保留最早的核心观点。
  const corePoints = active.filter((c) => c.source === 'user' || c.source === 'confirmed').reverse().map((c) => fromCard(c));
  const materials = active.filter((c) => c.source === 'knowledge' || c.source === 'external').reverse().map((c) => fromCard(c, true));
  // AI 推断单列：只放 source=ai，绝不进 userWords/corePoints/confirmedPoints。
  const aiInferences = active.filter((c) => c.source === 'ai').reverse().map((c) => fromCard(c));
  const counterEvidence = active.filter((c) => Boolean(c.counter)).reverse().map((c) => ({
    value: wrapUntrustedData({ kind: c.source, sourceRef: c.sourceRef || c.id, content: clip(c.counter ?? '') }),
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

  // P11.4b：跨项目个人知识按阶段取用；查询词默认用作者最近一句原话。
  const [personal, scopeCtx] = await Promise.all([
    assemblePersonalKnowledge({
      ownerId: input.ownerId,
      stage: input.stage,
      query: (userMessages.at(-1)?.content ?? '').slice(0, 200),
      ...(input.personal !== undefined ? { personal: input.personal } : {}),
    }),
    assembleScopeContext({
      ownerId: input.ownerId,
      projectId: input.projectId,
      ...(input.interview?.scope ? { scope: input.interview.scope } : {}),
    }),
  ]);

  const chapterBodies = chapters
    .filter((c) => c.body.trim().length > 0)
    .map((c) => ({ value: clip(c.body, 400), source: 'writing_output', sourceId: c.id }));
  const materialGaps = [...new Set([
    ...(scopeCtx.interview?.questions ?? []).filter((q) => q.status === 'skipped').map((q) => q.gapType).filter(Boolean),
    ...(scopeCtx.topic?.evidenceGaps ?? []),
    ...chapters.map((c) => c.gap).filter((gap) => gap.trim().length > 0),
  ])].slice(0, 20);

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
    retrieval: (input.retrieval ?? []).map((item) => ({
      ...item,
      value: wrapUntrustedData({ kind: item.source, sourceRef: item.sourceId, content: item.value }),
    })),
    driveLevel: revision.driveLevel,
    stageFromRevision: revision.stage,
    aiInferences,
    personalKnowledge: personal.items,
    personalKnowledgeMeta: personal.meta,
    interview: scopeCtx.interview,
    interviewConfirmedMaterials: scopeCtx.interviewConfirmedMaterials,
    interviewRawAnswers: scopeCtx.interviewRawAnswers,
    interviewPendingMaterials: scopeCtx.interviewPendingMaterials,
    interviewSummary: scopeCtx.interviewSummary,
    topic: scopeCtx.topic,
    writingTask: scopeCtx.writingTask,
    chapterBodies,
    materialGaps,
    contextMeta: { tokenBudget: 6000, tokensUsed: 0, omitted: [] },
    omitted: [],
  };
  const trimmed = trimContext(ctx);
  trimmed.contextMeta = {
    tokenBudget: 6000,
    tokensUsed: estimateTokens(trimmed),
    omitted: [...trimmed.omitted],
  };
  return trimmed;
}

/** 中文为主的近似 token 估算（1.5 字 ≈ 1 token），用于预算记录，不冒充模型精确计数。 */
function estimateTokens(ctx: WritingContext): number {
  const arrays = [
    ctx.userWords, ctx.corePoints, ctx.confirmedPoints, ctx.materials, ctx.counterEvidence,
    ctx.openQuestions, ctx.avoidExpressions, ctx.chapterBodies, ctx.recentDialogue,
    ctx.retrieval, ctx.aiInferences, ctx.personalKnowledge,
    ctx.interviewConfirmedMaterials, ctx.interviewRawAnswers, ctx.interviewPendingMaterials,
  ];
  const chars = arrays.reduce((sum, arr) => sum + arr.reduce((n, item) => n + item.value.length, 0), 0)
    + JSON.stringify(ctx.goal).length + ctx.materialGaps.join('').length
    + JSON.stringify(ctx.interviewSummary ?? {}).length;
  return Math.ceil(chars / 1.5);
}

/** 按任务裁剪与预算截断：起草带观点/素材/结构/反证/避免项；审校带章节与相关素材；追问只带最近对话与未确认问题。 */
function trimContext(ctx: WritingContext): WritingContext {
  const out: WritingContext = { ...ctx, omitted: [] };
  const limited = <T>(arr: T[], max: number, field: string) => {
    if (arr.length > max) out.omitted.push(`${field}: 只保留最近 ${max} 条，省略 ${arr.length - max} 条`);
    return arr.slice(0, max);
  };
  const budget = (arr: Sourced<string>[], field: string) => {
    let used = 0;
    const kept = arr.filter((item) => {
      if (used >= CHAR_BUDGET) return false;
      used += item.value.length;
      return true;
    });
    if (kept.length < arr.length) out.omitted.push(`${field}: 字符预算 ${CHAR_BUDGET}，省略 ${arr.length - kept.length} 条`);
    return kept;
  };

  switch (ctx.stage) {
    case 'capture':
      // P14.3：采访阶段必须带上素材、章节与正文，否则教练无法引用作者已说过的内容。
      out.retrieval = budget(limited(out.retrieval, 2, 'retrieval'), 'retrieval');
      out.materials = budget(out.materials, 'materials');
      out.structure = limited(out.structure, 8, 'structure');
      out.userWords = budget(limited(out.userWords, 6, 'userWords'), 'userWords');
      out.recentDialogue = budget(limited(out.recentDialogue, 6, 'recentDialogue'), 'recentDialogue');
      break;
    case 'outline':
      out.retrieval = []; out.counterEvidence = [];
      out.omitted.push('retrieval, counterEvidence: 框架阶段不使用');
      out.corePoints = budget(out.corePoints, 'corePoints');
      break;
    case 'review':
      out.userWords = []; out.retrieval = [];
      out.omitted.push('userWords, retrieval: 审校阶段不使用');
      out.materials = budget(out.materials, 'materials');
      break;
    case 'research':
      out.structure = []; out.counterEvidence = [];
      out.omitted.push('structure, counterEvidence: 检索阶段不使用');
      out.materials = budget(out.materials, 'materials');
      break;
    case 'resume':
      out.materials = []; out.retrieval = [];
      out.omitted.push('materials, retrieval: 恢复阶段不使用');
      out.userWords = budget(limited(out.userWords, 6, 'userWords'), 'userWords');
      break;
    case 'draft':
    default:
      out.userWords = budget(out.userWords, 'userWords');
      out.corePoints = budget(out.corePoints, 'corePoints');
      out.materials = budget(out.materials, 'materials');
      out.counterEvidence = budget(out.counterEvidence, 'counterEvidence');
      out.avoidExpressions = budget(out.avoidExpressions, 'avoidExpressions');
      out.aiInferences = budget(out.aiInferences, 'aiInferences');
      break;
  }

  // P16 §9.2：已确认素材、原始回答、未确认候选分层裁剪，避免未确认内容被混入作者观点。
  out.interviewConfirmedMaterials = budget(out.interviewConfirmedMaterials, 'interviewConfirmedMaterials');
  out.interviewRawAnswers = budget(out.interviewRawAnswers, 'interviewRawAnswers');
  out.interviewPendingMaterials = budget(out.interviewPendingMaterials, 'interviewPendingMaterials');
  // P14.3：正文只带有限片段，采访问题历史保留完整状态但正文按条数截断。
  out.chapterBodies = budget(limited(out.chapterBodies, 4, 'chapterBodies'), 'chapterBodies');
  if (out.interview) {
    const full = out.interview.questions;
    out.interview = { ...out.interview, questions: limited(full, 20, 'interview.questions') };
  }
  // P11.4b：个人知识已按阶段 token 预算取过；这里再做一次字符预算兜底，并让 meta 与实际一致。
  if (ctx.stage === 'resume') {
    out.personalKnowledge = [];
    out.personalKnowledgeMeta = { ...ctx.personalKnowledgeMeta, count: 0, tokens: 0, skipped: 'resume 阶段不带历史沉淀' };
  } else {
    out.personalKnowledge = budget(out.personalKnowledge, 'personalKnowledge');
    out.personalKnowledgeMeta = { ...ctx.personalKnowledgeMeta, count: out.personalKnowledge.length };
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
  /** P8.10：本快照归属的逻辑轮次，供 turnId 全链路联查 */
  turnId?: string | undefined;
}): Promise<{ context: WritingContext; snapshot: WritingContextSnapshotRow }> {
  const context = input.context ?? await buildWritingContext(input);
  const snapshot = await saveContextSnapshot({
    ownerId: input.ownerId,
    projectId: input.projectId,
    stage: input.stage,
    contextHash: contextHash(context),
    supersedesId: input.supersedesId ?? null,
    payload: context as unknown as Record<string, unknown>,
    turnId: input.turnId ?? null,
  });
  return { context, snapshot };
}
