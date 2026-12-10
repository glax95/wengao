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
import { listIdeaCards } from '@/lib/repo/conversation';
import { searchKnowledge } from '@/lib/agent/research';
import { listEnabledRules } from '@/lib/repo/rules';
import { checkChapter } from '@/lib/standard/gates';
import { buildBrief, pickInterviewQuestions, followUpFor } from '@/lib/coach/engine';
import { QUESTION_BANK, type QuestionTag } from '@/lib/coach/questions';
import { systemPromptFor } from '@/lib/agent/roles';
import { detectIntent, inferTag, type TurnIntent } from '@/lib/agent/intents';
import { chat, isConfigured, LLMError, type LLMConfig } from '@/lib/llm/client';
import { consumeQuota, quotaStatus, refundQuota } from '@/lib/llm/quota';
import { SOURCE_LABELS, type DriveLevel, type SourceKind } from '@/lib/agent/types';
import type { IdeaCardRow } from '@/lib/db/schema';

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
  }>;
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
};

const TAG_LABELS: Record<string, string> = {
  scene: '现场',
  mechanism: '机制',
  evidence: '证据',
  boundary: '边界',
  misconception: '误区',
  action: '动作',
  reader: '读者',
  structure: '结构',
};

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

  return {
    content: `记下了。追问一句：${ask}`,
    source: 'ai',
    trace: [],
    newCards: [{ tag, content: ctx.text.trim(), source: 'user', sourceRef: 'chat' }],
  };
}

/* --------------------------- 结构编辑 --------------------------- */

/** 框架：从已收素材的 tag 分布排部件，每条部件都指回具体素材 id。 */
export async function handleOutline(ctx: HandlerContext): Promise<HandlerResult> {
  const cards = await listIdeaCards(ctx.ownerId, ctx.projectId);
  if (cards.length === 0) {
    return {
      content: '还没有可以排进框架的素材。先把想法说出来，我再按观点排章节。',
      source: 'ai',
      trace: [],
    };
  }
  const groups = new Map<string, IdeaCardRow[]>();
  for (const card of cards) {
    const key = TAG_LABELS[card.tag] ?? card.tag;
    groups.set(key, [...(groups.get(key) ?? []), card]);
  }
  const lines = [...groups.entries()].map(([label, items], idx) => {
    const brief = (items[0]?.content ?? '').replace(/\s+/g, ' ').slice(0, 34);
    return `${idx + 1}. ${label}：${brief}${items.length > 1 ? `（另有 ${items.length - 1} 条）` : ''}`;
  });
  const trace = cards.map((c) => c.id);
  return {
    content: `按你已经说过的 ${cards.length} 条观点，先排成这 ${lines.length} 个部件：\n${lines.join('\n')}\n部件顺序可以调，但没有一条是你没说过的。`,
    source: 'ai',
    trace,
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
    const counter = hit.counter ? `；反证：${hit.counter}` : '；未找到明确反证，请自行核验';
    return `${idx + 1}. [${SOURCE_LABELS[hit.source]}] ${hit.content}${counter}（出处：${hit.sourceName}）`;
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
 * 起草：只有「观点 + 模型」齐全才产出正文段落。
 * 没有模型配置/额度/网络时降级为人工草稿模式，只给提纲式建议，绝不生成假正文。
 */
export async function handleDraft(ctx: HandlerContext): Promise<HandlerResult> {
  const cards = await listIdeaCards(ctx.ownerId, ctx.projectId);
  if (cards.length === 0) {
    return {
      content: '没有可引用的观点。先说一两句你的想法，我记成素材后就能起草。',
      source: 'ai',
      trace: [],
    };
  }
  if (!isConfigured(ctx.config)) {
    return {
      content: `人工草稿模式：模型未接入，我不写正文。你已说过的 ${cards.length} 条观点可以自己连成段落，写完我来逐句审查。`,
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
  const quota = await consumeQuota(ctx.ownerId, config.provider);
  // 一次占用只退一次，且退还到扣款当天：防跨零点退错日、防异常分支二次退款。
  let refunded = false;
  const refundOnce = async () => {
    if (refunded || !quota.allowed) return;
    refunded = true;
    // 退款失败只影响额度统计，不能盖掉本轮真正的降级原因。
    await refundQuota(ctx.ownerId, config.provider, quota.day).catch(() => undefined);
  };
  if (!quota.allowed) {
    return {
      content: quota.reason ?? '今日额度已用完，请用自备 Key 或明天再试。',
      source: 'ai',
      trace: [], // 同上：降级说明不是草稿
      degraded: true,
      degradeReason: '额度不足',
    };
  }
  const sources = cards
    .map((c, idx) => `[${idx + 1}] id=${c.id} (${c.source}) ${c.content.replace(/\s+/g, ' ').slice(0, 120)}`)
    .join('\n');
  const userPrompt = `下面是作者亲口说的素材，按编号引用。请把它们连成一段 300–600 字的文章草稿。\n规则：只使用素材里出现的事实，不新增案例、数字、引用；写明哪一节用了哪条素材。\n末尾另起一行写 TRACE: 素材id,素材id（只填真正用到的）。\n\n${sources}\n\n本轮作者的话：${ctx.text}`;
  try {
    const options: import('@/lib/llm/client').ChatOptions = {
      messages: [
        { role: 'system', content: systemPromptFor('writing-editor', ctx.level) },
        { role: 'user', content: userPrompt },
      ],
      config,
    };
    if (ctx.signal) options.signal = ctx.signal;
    if (ctx.fetchImpl) options.fetchImpl = ctx.fetchImpl;
    const result = await chat(options);
    const parsed = parseDraft(result.text, new Set(cards.map((c) => c.id)));
    if (!parsed) {
      // 模型返回了但不可溯源：没有产出可用草稿，退额度（DEBT-006）。
      await refundOnce();
      return {
        content: '模型这次没有给出可溯源的草稿（缺 TRACE 行或引用了不存在的素材），本轮不落库。请重试或人工写。',
        source: 'ai',
        trace: [],
        degraded: true,
        degradeReason: '草稿无有效 trace',
      };
    }
    return { content: parsed.text, source: 'ai', trace: parsed.trace, isDraft: true };
  } catch (err) {
    // 取消或模型失败都没拿到正文，刚才占的额度还回去（DEBT-006）；refundOnce 防重复。
    await refundOnce();
    const reason = err instanceof LLMError ? err.message : '模型调用失败';
    return {
      content: `草稿没写成：${reason}。本轮不落库，可以人工写或稍后重试。`,
      source: 'ai',
      trace: [],
      degraded: true,
      degradeReason: reason,
    };
  }
}

/* --------------------------- 主编路由 --------------------------- */

/** 主编一句话说明本轮派给谁；不替专业角色产出内容。 */
export function chiefNote(intent: TurnIntent, level: DriveLevel, agentLabel: string | null): string {
  if (level === 'L0') return 'L0 纯手动：我不介入，工具只做门禁与归档。';
  if (!agentLabel) return `当前等级（${level}）没有可介入的角色，请调高驾驶等级。`;
  const what: Record<TurnIntent, string> = {
    capture: '把这句记成观点',
    outline: '按已有观点排框架',
    draft: '起草一段正文',
    review: '逐章挑问题',
    research: '找素材',
  };
  return `收到，交给${agentLabel}${what[intent]}。`;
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
