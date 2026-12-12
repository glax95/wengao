/**
 * 六个角色的具体处理逻辑（P1）。
 *
 * 分工纪律：确定性工作（意图、素材、框架、门禁、追问）一律本地完成，
 * 只有「把观点写成段落」才调用 LLM。这样模型没接入时闭环仍可跑，
 * 且任何降级都不会拿预设文本冒充 AI 输出。
 *
 * 所有函数都返回结构化的 HandlerResult，由 orchestrator 统一落消息与任务状态；
 * 这里不直接 appendMessage，避免写路径散落、漏掉 ownerId 校验。
 */

import { getBookForExport } from '@/lib/repo/writing';
import { listIdeaCards, ensureProjectRevision, saveOutlineProposal } from '@/lib/repo/conversation';
import { latestContextSnapshot } from '@/lib/repo/agent-context';
import { searchKnowledge } from '@/lib/agent/research';
import { listEnabledRules } from '@/lib/repo/rules';
import { checkChapter } from '@/lib/standard/gates';
import { buildBrief, pickInterviewQuestions, followUpFor } from '@/lib/coach/engine';
import { QUESTION_BANK, type QuestionTag } from '@/lib/coach/questions';
import { systemPromptFor } from '@/lib/agent/roles';
import { detectIntent, inferTag, type TurnIntent } from '@/lib/agent/intents';
import { isConfigured, type LLMConfig } from '@/lib/llm/client';
import { quotaStatus } from '@/lib/llm/quota';
import { invokeModel } from '@/lib/llm/invoke';
import { SOURCE_LABELS, type DriveLevel, type SourceKind } from '@/lib/agent/types';
import { wrapUntrustedData } from '@/lib/agent/untrusted';
import { isBareConfirmation, type WritingContext, type Sourced } from '@/lib/agent/writing-context';
import type { IdeaCardRow, OutlineProposalChapter, WritingContextSnapshotRow } from '@/lib/db/schema';

export type HandlerResult = {
  content: string;
  source: SourceKind;
  trace: string[];
  /** 本轮新存的素材卡，落库后 id 才回填，交给编排层写 trace */
  newCards?: Array<{
    tag: string;
    content: string;
    source: SourceKind;
    sourceRef: string;
    supports?: string | undefined;
    counter?: string | undefined;
    /** P7 思想对象类别 */
    objectType?: string | null | undefined;
    /** P7 状态，默认 pending */
    status?: string | undefined;
    /** P7 确认关联到的具体消息 id */
    confirmedRef?: string | undefined;
  }>;
  /** P7 结构编辑本轮提议的章节，编排层透传给前端；提议已落 outline_proposals */
  proposedOutline?: OutlineProposalChapter[] | undefined;
  /** 是否走了降级（模型未接入 / 配额不足 / 调用失败） */
  degraded?: boolean;
  /** 降级原因，给人看，不写"AI 说" */
  degradeReason?: string;
  /** 仅写作编辑成功起草时为 true；决定编排层是否套用草稿的 trace 硬闸门 */
  isDraft?: boolean;
};

export type HandlerContext = {
  ownerId: string;
  projectId: string;
  text: string;
  level: DriveLevel;
  config: LLMConfig | null;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  /** P6-2/P7：本轮上下文里作者自己的观点数（source in user/confirmed 且未排除）；起草门禁用，undefined 表示未组装上下文（兼容旧调用） */
  corePointCount?: number | undefined;
  /** P6.1：统一写作上下文直接进入 Handler，起草 Prompt 从这里生成，不再各自重新拼素材列表 */
  context?: WritingContext | null;
  /** P6.1：resume 用「本轮写快照之前」读到的历史快照，不读自己刚写的恢复快照 */
  resumeSnapshot?: WritingContextSnapshotRow | null;
  /** P8.10：本轮逻辑操作 id，透传到 llm_calls 审计供全链路联查 */
  turnId?: string | undefined;
};

/** P7 六类思想对象标签与旧卡 tag 的回退映射（object_type 为 NULL 时按 tag 推断）。 */
const OBJECT_TYPE_LABELS: Record<string, string> = {
  claim: '核心观点',
  experience: '用户经历',
  evidence: '支持论据',
  counter: '反面观点',
  fact: '待验证事实',
  preference: '作者偏好',
};
const TAG_FALLBACK_TYPE: Record<string, string> = {
  scene: 'experience',
  mechanism: 'claim',
  evidence: 'evidence',
  boundary: 'fact',
  misconception: 'counter',
  action: 'preference',
  reader: 'preference',
  structure: 'claim',
};
function objectTypeOf(card: IdeaCardRow): string {
  return card.objectType ?? TAG_FALLBACK_TYPE[card.tag] ?? 'claim';
}

/* --------------------------- 思想教练 --------------------------- */

/**
 * 观点捕捉：作者原话一字不改存进素材卡，再用题库追问一句。
 * 追问不调用模型——题库是确定性底座，模型没接入也能继续采访。
 */
export async function handleCapture(ctx: HandlerContext): Promise<HandlerResult> {
  const tag = inferTag(ctx.text);
  // 追问基于本工作台自己的素材卡：旧 interviews 表是旧七标签流程的，
  // Q5 下不回填也不作为新工作台的追问依据，否则 seed/已答标签恒空、永远问同一题。
  const cards = await listIdeaCards(ctx.ownerId, ctx.projectId);
  const answeredTags = cards.map((c) => c.tag).filter((t): t is QuestionTag =>
    QUESTION_BANK.some((q) => q.tag === t),
  );
  // 已问过的问题文本没有单独落库；seed 随素材卡数递增，题库按 tag 轮转，
  // 配合 answeredTags 优先补未答类型，不会每次停在同一句。
  const [question] = pickInterviewQuestions({
    answeredTags,
    askedTexts: [],
    count: 1,
    seed: cards.length,
  });
  const followUp = question ? followUpFor(question, ctx.text) : null;
  const ask = followUp ?? question?.text ?? '这件事里，哪一个细节是你亲眼见到的？说一个具体的人和时间。';

  // P7：纯确认短句（对/确认/可以…）不是观点，由 extractSignals 关联成确认卡，
  // 这里绝不能再落一条 content="对" 的 user 卡冒充作者观点、污染起草上下文。
  const bareConfirm = isBareConfirmation(ctx.text);
  return {
    content: bareConfirm
      ? `好，记下你的确认。追问一句：${ask}`
      : `记下了。追问一句：${ask}`,
    source: 'ai',
    trace: [],
    newCards: bareConfirm ? [] : [{ tag, content: ctx.text.trim(), source: 'user', sourceRef: 'chat' }],
  };
}

/* --------------------------- 结构编辑 --------------------------- */

/**
 * P7 框架：基于已确认思想对象（作者亲口/确认且未排除）提议章节，
 * 每条指回具体思想对象 id，提议落 outline_proposals；用户确认前不建正式章节。
 * 无思想对象时如实返回提示、不写空提议行。
 */
export async function handleOutline(ctx: HandlerContext): Promise<HandlerResult> {
  const cards = await listIdeaCards(ctx.ownerId, ctx.projectId);
  const thoughts = cards.filter(
    (c) => (c.source === 'user' || c.source === 'confirmed') && c.status !== 'excluded',
  );
  if (thoughts.length === 0) {
    return {
      content: '还没有可以排进框架的素材。先把想法说出来，我再按观点排章节。',
      source: 'ai',
      trace: [],
    };
  }
  const groups = new Map<string, IdeaCardRow[]>();
  for (const card of thoughts) {
    const type = objectTypeOf(card);
    const key = OBJECT_TYPE_LABELS[type] ?? type;
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  const chapters: OutlineProposalChapter[] = [...groups.entries()].map(([label, items], idx) => {
    const ids = items.map((c) => c.id);
    return {
      idx: idx + 1,
      title: label,
      claim: (items[0]?.content ?? '').replace(/\s+/g, ' ').slice(0, 60),
      gap: items.length > 1 ? '缺一条能推翻它的反证' : '缺具体经历或出处',
      sourceRef: ids[0] ?? '',
      sourceRefs: ids,
    };
  });
  await saveOutlineProposal({
    ownerId: ctx.ownerId,
    projectId: ctx.projectId,
    chapters,
    frameworkName: '思想框架',
    frameworkParts: chapters.map((c) => c.title),
  });

  const lines = chapters.map((c) =>
    `${c.idx}. ${c.title}：${c.claim.slice(0, 34)}${c.sourceRefs.length > 1 ? `（另有 ${c.sourceRefs.length - 1} 条）` : ''}`,
  );
  return {
    content: `按你已经说过/确认过的 ${thoughts.length} 条思想对象，先提议这 ${chapters.length} 章：\n${lines.join('\n')}\n这只是提议，还没有生成正式章节；你可以在大纲页改标题、论点与顺序后再确认。`,
    source: 'ai',
    trace: thoughts.map((c) => c.id),
    proposedOutline: chapters,
  };
}

/* --------------------------- 批判编辑 --------------------------- */

/**
 * 质量审查：本地确定性门禁 + 朱批，逐章报未过项，不给总分、不替作者签字。
 * 证据落到规则 id 与章节 id，作者可核。
 */
export async function handleReview(ctx: HandlerContext): Promise<HandlerResult> {
  const book = await getBookForExport(ctx.ownerId, ctx.projectId);
  if (!book) return { content: '找不到这本稿子。', source: 'ai', trace: [] };
  const rules = await listEnabledRules(ctx.ownerId, ctx.projectId);
  // 签字判定走审校页；这里只报机械门禁与朱批，不自判 pass，也不把签字记录混进来。
  const trace: string[] = [];
  const lines: string[] = [];

  // 零启用规则时不能报「无未过项」——那会被误读成全书通过。
  if (rules.length === 0) {
    return {
      content: '这本书还没有启用规则，机械检测无从判定。先去规则页选几条，再来审查。',
      source: 'ai',
      trace: [],
    };
  }

  for (const chapter of book.chapters) {
    const report = checkChapter(
      {
        claim: chapter.claim,
        body: chapter.body,
        isFirstChapter: chapter.idx === 1,
        frameworkName: book.project.frameworkName,
        frameworkParts: book.project.frameworkParts,
        driveLevel: ctx.level,
      },
      rules,
    );
    const brief = buildBrief({
      project: {
        id: book.project.id,
        title: book.project.title,
        premise: book.project.premise,
        reader: book.project.reader,
        promise: book.project.promise,
        modelType: book.project.modelType,
        frameworkName: book.project.frameworkName,
        frameworkParts: book.project.frameworkParts,
        boundary: book.project.boundary,
      },
      chapter: { idx: chapter.idx, title: chapter.title, claim: chapter.claim, body: chapter.body, gap: chapter.gap },
      report,
      chapterCount: book.chapters.length,
      rules,
      driveLevel: ctx.level,
    });
    trace.push(chapter.id);
    if (report.failCount === 0) {
      lines.push(`第 ${chapter.idx} 章：机械检测无未过项，仍需你去审校页逐条签字。`);
      continue;
    }
    const failed = report.items.filter((i) => i.level === 'fail').map((i) => i.label);
    lines.push(`第 ${chapter.idx} 章未过：${failed.join('、')}。${brief.next}`);
    for (const mark of brief.marks.slice(0, 2)) trace.push(mark.ruleId);
  }

  const content = lines.length > 0
    ? `批判编辑看完 ${book.chapters.length} 章：\n${lines.join('\n')}`
    : '这本书还没有章节。先把观点写成一章，再来做审查。';
  return { content, source: 'ai', trace };
}

/* --------------------------- 研究员（P2） --------------------------- */

/**
 * 检索个人知识库与已存资料：确定性命中，逐条带来源/出处/支撑论点/反证。
 * 无知识源或无命中都如实说，不伪造引用；命中项落成 source=knowledge/external
 * 的素材卡，四类来源标签不混（author 原话永远是 user，检索资料不是）。
 */
export async function handleResearch(ctx: HandlerContext): Promise<HandlerResult> {
  const [result, existing] = await Promise.all([
    searchKnowledge(ctx.ownerId, ctx.projectId, ctx.text),
    listIdeaCards(ctx.ownerId, ctx.projectId),
  ]);
  // 已经存成素材卡的段落不再重复落库（展示仍保留，让作者看到命中）
  const known = new Set(existing.map((c) => c.content.trim()));

  if (result.sourceCount === 0) {
    return {
      content: '还没有接入知识源。先在左侧「知识库」粘贴一段资料或上传文件，我就能带着出处找给你——不会凭空编引用。',
      source: 'ai',
      trace: [],
    };
  }
  if (result.empty) {
    return {
      content: `查了 ${result.sourceCount} 个知识源，没有命中「${ctx.text.slice(0, 40)}」相关内容。我不会编造引用；换个说法，或先补一段资料进来。`,
      source: 'ai',
      trace: [],
    };
  }

  const lines = result.hits.map((hit, idx) => {
    // 资料正文逐字保留在不可信边界块内；标签与出处仍在块外，便于作者核对。
    const body = hit.wrappedContent
      ?? wrapUntrustedData({ kind: hit.source, sourceRef: hit.sourceRef, content: hit.content });
    const counter = hit.counter
      ? `；反证：${wrapUntrustedData({ kind: hit.source, sourceRef: hit.sourceRef, content: hit.counter })}`
      : '；未找到明确反证，请自行核验';
    return `${idx + 1}. [${SOURCE_LABELS[hit.source]}] ${body}${counter}（出处：${hit.sourceName}）`;
  });

  return {
    content: `找到 ${result.hits.length} 条相关素材，每条都带出处：\n${lines.join('\n')}\n以上来自你的知识源，不是我编的；要把它写进稿子，先确认来源可靠。`,
    source: 'ai',
    trace: result.hits.map((h) => h.sourceRef),
    newCards: result.hits
      .filter((h) => !known.has(h.content.trim()))
      .map((h) => ({
        tag: h.tag,
        content: h.content,
        source: h.source,
        sourceRef: h.sourceRef,
        supports: h.supports,
        counter: h.counter,
      })),
  };
}

/* --------------------------- 写作编辑 --------------------------- */

function parseDraft(text: string, validIds: Set<string>): { text: string; trace: string[] } | null {
  const marker = /TRACE:\s*([^\n]+)/i.exec(text);
  const rawIds = marker?.[1];
  if (!marker || !rawIds) return null;
  const ids = rawIds.split(/[,，\s]+/).filter((id) => validIds.has(id));
  const body = text.slice(0, marker.index).trim();
  if (!body || ids.length === 0) return null;
  return { text: body, trace: [...new Set(ids)] };
}

/**
 * P6.1：把统一写作上下文直接变成起草 Prompt。
 * 每条材料都带来源 id 与来源类型，作者/知识/AI 推断分栏列出，便于回归抓 fetch body 验证。
 */
export function buildDraftPrompt(context: WritingContext, latestWords: string): string {
  const line = (item: Sourced<string>) => `[${item.sourceId}|${item.source}] ${item.value}`;
  // 知识/反证/检索是外部资料：保留原文，只在 user prompt 里加不可信数据边界。
  const dataLine = (item: Sourced<string>) =>
    `[${item.sourceId}|${item.source}] ${wrapUntrustedData({ kind: item.source, sourceRef: item.sourceId, content: item.value })}`;
  const section = (title: string, items: Sourced<string>[], empty = '（无）', untrusted = false) =>
    `${title}：\n${items.length > 0 ? items.map(untrusted ? dataLine : line).join('\n') : empty}`;
  const structure = context.structure.length > 0
    ? context.structure.map((c) => `第${c.chapterIdx}章《${c.title}》：${c.claim}（缺口：${c.gap || '未标注'}）`).join('\n')
    : '（无）';
  const aiInferences = context.aiInferences.length > 0
    ? context.aiInferences.map(line).join('\n')
    : '（本轮无 AI 推断；不得把作者观点改写成 AI 结论）';
  return [
    '下面是本轮整理好的写作上下文。请把作者已经说过的观点连成一段 300–600 字的文章草稿。',
    '硬性规则：只使用作者原话与知识素材里出现的事实，不新增案例、数字、引用；段落里按来源编号标注；末尾另起一行写 TRACE: 素材id,素材id（只填真正用到的）。',
    `写作目标：${context.goal.title}｜命题：${context.goal.premise}｜读者：${context.goal.reader}｜承诺：${context.goal.promise}｜边界：${context.goal.boundary}｜框架：${context.goal.frameworkName}（${context.goal.frameworkParts.join('、') || '未拆分'}）`,
    section('作者原话', context.userWords),
    section('核心观点', context.corePoints),
    section('已确认观点', context.confirmedPoints),
    section('知识素材（含出处编号）', context.materials, '（无）', true),
    section('反证', context.counterEvidence, '（无）', true),
    section('未决问题', context.openQuestions),
    section('避免表达', context.avoidExpressions),
    section('检索结果', context.retrieval, '（无）', true),
    `章节结构：\n${structure}`,
    `AI 推断（单独列示，不混入作者观点）：\n${aiInferences}`,
    `本轮作者的话：${latestWords}`,
  ].join('\n\n');
}

/**
 * 起草：只有「观点 + 模型」齐全才产出正文段落。
 * 没有模型配置/额度/网络时降级为人工草稿模式，只给提纲式建议，绝不生成假正文。
 */
export async function handleDraft(ctx: HandlerContext): Promise<HandlerResult> {
  const cards = await listIdeaCards(ctx.ownerId, ctx.projectId);
  // P6-2/P7 起草门禁：核心观点不明确时先追问。作者观点 = source in (user, confirmed) 且未排除。
  // corePointCount 由统一上下文提供；旧调用方没传则退回按作者思想对象卡判断。
  const authorCards = cards.filter((c) => (c.source === 'user' || c.source === 'confirmed') && c.status !== 'excluded');
  const authorPoints = ctx.context?.corePoints.length ?? ctx.corePointCount ?? authorCards.length;
  if (authorPoints === 0) {
    return {
      content: '还没有你自己的观点可以起草。先说一两句你的想法，我记下来再写成段落。',
      source: 'ai',
      trace: [],
      degraded: true,
      degradeReason: '核心观点未确认',
    };
  }
  if (!isConfigured(ctx.config)) {
    return {
      content: `人工草稿模式：模型未接入，我不写正文。你已说过的 ${authorPoints} 条观点可以自己连成段落，写完我来逐句审查。`,
      source: 'ai',
      trace: [], // 降级说明不是草稿，不带 trace，避免被前端当可溯源正文
      degraded: true,
      degradeReason: '模型未配置',
    };
  }
  const config = ctx.config;
  if (!config) {
    return { content: '模型未配置。', source: 'ai', trace: [], degraded: true, degradeReason: '模型未配置' };
  }
  // P6.1：优先使用编排层组装好的统一上下文；旧调用方没传时保留原降级组装，不伪造证据。
  const userPrompt = ctx.context
    ? buildDraftPrompt(ctx.context, ctx.text)
    : `下面是作者亲口说的素材，按编号引用。请把它们连成一段 300–600 字的文章草稿。
规则：只使用素材里出现的事实，不新增案例、数字、引用；写明哪一节用了哪条素材。
末尾另起一行写 TRACE: 素材id,素材id（只填真正用到的）。

${authorCards.map((c, idx) => `[${idx + 1}] id=${c.id} (${c.source}) ${c.content.replace(/\s+/g, ' ').slice(0, 120)}`).join('\n')}

本轮作者的话：${ctx.text}`;

  // P6-2：统一走 invokeModel（占用→有限重试→逐次审计→失败退还），不再各写一套退款。
  const invoked = await invokeModel({
    ownerId: ctx.ownerId,
    projectId: ctx.projectId,
    purpose: 'draft',
    config,
    messages: [
      { role: 'system', content: systemPromptFor('writing-editor', ctx.level) },
      { role: 'user', content: userPrompt },
    ],
    signal: ctx.signal,
    fetchImpl: ctx.fetchImpl,
    ...(ctx.turnId ? { turnId: ctx.turnId } : {}),
  });

  if (invoked.kind !== 'success') {
    const reason = invoked.reason ?? '模型调用失败';
    const degradeReason = invoked.errorKind === 'rate' ? '额度不足' : reason;
    return {
      content: `草稿没写成：${reason}。本轮不落库，可以人工写或稍后重试。`,
      source: 'ai',
      trace: [],
      degraded: true,
      degradeReason,
    };
  }

  const parsed = parseDraft(invoked.text, new Set(cards.map((c) => c.id)));
  if (!parsed) {
    // 模型返回了但不可溯源：业务校验不通过，追加 business_invalid 审计并退还额度（幂等）。
    await invoked.markBusinessInvalid('草稿缺有效 TRACE 或引用了不存在的素材');
    return {
      content: '模型这次没有给出可溯源的草稿（缺 TRACE 行或引用了不存在的素材），本轮不落库。请重试或人工写。',
      source: 'ai',
      trace: [],
      degraded: true,
      degradeReason: '草稿无有效 trace',
    };
  }
  return { content: parsed.text, source: 'ai', trace: parsed.trace, isDraft: true };
}

/* --------------------------- 继续刚才 --------------------------- */

/**
 * P6-2「继续刚才的文章」：由主编恢复上下文，不调用模型、不生成正文。
 * 读最近写作上下文快照与项目版本行阶段，如实说明恢复到哪里；无快照就说没有，不编造。
 */
export async function handleResume(ctx: HandlerContext): Promise<HandlerResult> {
  // P6.1：优先用编排层在本轮写新快照之前读到的历史快照，避免把自己刚写的恢复快照当成"上次"。
  // 显式 null 表示编排层已确认无历史快照，不得再回退查库（否则会读到本轮刚写的快照）；
  // 只有 undefined（旧调用方没传该字段）才回退查库兼容旧调用。
  const snap = ctx.resumeSnapshot === undefined
    ? await latestContextSnapshot(ctx.ownerId, ctx.projectId).catch(() => null)
    : ctx.resumeSnapshot;
  const revision = await ensureProjectRevision(ctx.ownerId, ctx.projectId).catch(() => null);
  if (!snap) {
    return {
      content: '这里还没有可恢复的写作记录。你先说一两句想法，我来接着整理。',
      source: 'ai',
      trace: [],
    };
  }
  const payload = snap.payload as {
    goal?: { title?: string };
    structure?: unknown[];
    corePoints?: unknown[];
    stage?: string;
    stageFromRevision?: string;
  };
  const title = payload.goal?.title ?? '这本书';
  // P6.1：payload.stage / snap.stage 是 ContextStage 意图值（draft/resume/...），不是人类写作阶段；
  // 真实阶段在 stageFromRevision（源自 revision.stage）。绝不显示「第 resume 阶段」。
  const stageName = payload.stageFromRevision ?? revision?.stage ?? '未标注阶段';
  const pointCount = Array.isArray(payload.corePoints) ? payload.corePoints.length : 0;
  // 恢复说明带出历史快照里的具体章节标题，证明接回的是「这篇稿子」而不只是一句泛泛的阶段提示。
  // 只读快照中已有结构，不推断、不补写不存在的章节。
  const firstChapter = Array.isArray(payload.structure)
    ? (payload.structure[0] as { title?: unknown } | undefined)?.title
    : undefined;
  const chapterNote = typeof firstChapter === 'string' && firstChapter.trim()
    ? `最近一章是《${firstChapter.trim()}》，`
    : '';
  return {
    content: `接回《${title}》：上次停在第 ${stageName} 阶段，${chapterNote}已记下 ${pointCount} 条观点，最近一条上下文在 ${snap.createdAt.toISOString().slice(0, 10)}。继续说你的想法，我接着整理。`,
    source: 'ai',
    trace: [],
  };
}

/* --------------------------- 主编路由 --------------------------- */

const ROUTE_ACTION: Record<TurnIntent, string> = {
  capture: '把这句记成观点',
  outline: '按已有观点排框架',
  draft: '起草一段正文',
  review: '逐章挑问题',
  research: '找素材',
  resume: '接回刚才的写作',
};

function whatNote(intent: TurnIntent): string {
  return ROUTE_ACTION[intent];
}

/**
 * 主编一句话说明本轮派给谁；不替专业角色产出内容。
 * P6-2：draft 时在说明里附一条「已整理的观点/结构摘要」供作者扫一眼确认，
 * 不新增消息、不拦截本轮起草（避免把确认做成阻断式弹窗）；标志由编排层单独返回。
 */
export function chiefNote(
  intent: TurnIntent,
  level: DriveLevel,
  agentLabel: string | null,
  confirmSummary?: string,
): string {
  if (level === 'L0') return 'L0 纯手动：我不介入，工具只做门禁与归档。';
  if (!agentLabel) return `当前等级（${level}）没有可介入的角色，请调高驾驶等级。`;
  if (confirmSummary) return `${confirmSummary}\n收到，交给${agentLabel}${whatNote(intent)}。`;
  return `收到，交给${agentLabel}${whatNote(intent)}。`;
}

/** 供路由/界面显示配额状态，不暴露 Key。 */
export async function visibleQuota(ownerId: string, config: LLMConfig | null) {
  if (!config) return '模型未接入';
  return (await quotaStatus(ownerId, config.provider)).allowed
    ? config.provider === 'keyless' ? '免密钥通道' : '自备 Key · 不限额'
    : '今日额度已用完';
}

/** 供回归脚本验证意图识别与 detectIntent 一致。 */
export { detectIntent };
