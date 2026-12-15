import 'server-only';
import { randomUUID } from 'node:crypto';
import {
  appendMessage,
  addIdeaCard,
  createAgentTask,
  finishAgentTask,
  getAgentTask,
  listMessages,
  ownsProject,
  ensureProjectRevision,
  setProjectStage,
} from '@/lib/repo/conversation';
import { latestContextSnapshot } from '@/lib/repo/agent-context';
import type { IdeaCardRow, MessageRow, OutlineProposalChapter } from '@/lib/db/schema';
import {
  DRIVE_LEVELS,
  AGENT_ROLE_LABELS,
  type DriveLevel,
  type AgentRole,
} from '@/lib/agent/types';
import { availableAgents } from '@/lib/agent/roles';
import type { DraftCheckReport } from '@/lib/agent/draft-check';
import { inferTag, type TurnIntent } from '@/lib/agent/intents';
import { classifyMessage, CONTROL_ACTION_LABELS, type MessageIntentResult } from '@/lib/agent/message-intents';
import { filterDrafts } from '@/lib/coach/engine';
import type { LLMConfig } from '@/lib/llm/client';
import { LLMError } from '@/lib/llm/client';
import {
  handleCapture,
  handleOutline,
  handleReview,
  handleResearch,
  handleDraft,
  handleResume,
  chiefNote,
  type HandlerContext,
  type HandlerResult,
} from '@/lib/agent/handlers';
import { buildWritingContext, snapshotWritingContext, extractSignals, type ContextStage } from '@/lib/agent/writing-context';
import { handoffFromContext, persistHandoff } from '@/lib/agent/handoffs';
import { saveMessageIntent } from '@/lib/repo/message-intents';
import { applyInterviewControl, type InterviewControlResult } from '@/lib/agent/interview-control';
import {
  getActiveInterview,
  markQuestion,
  type InterviewScope,
} from '@/lib/repo/interview-sessions';
import { createInterviewCandidate } from '@/lib/repo/interview-candidates';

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

/** P6.1：只认人类写作阶段；ContextStage 意图值（尤其 resume）不是阶段，不得写回版本行。 */
function humanStage(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && value !== 'resume' ? value : null;
}

/**
 * P8.2：把异常分类成可安全展示的类别与摘要，绝不把密钥/完整 Prompt/连接串/堆栈回传前端。
 * 只保留白名单类别，其余统一归 handler。
 */
function classifyTaskError(err: unknown): { errorKind: string; summary: string } {
  if (err instanceof LLMError) {
    const kind = ['auth', 'rate', 'server', 'network', 'config', 'empty', 'aborted'].includes(err.kind)
      ? err.kind : 'model';
    return { errorKind: kind, summary: `模型调用未完成（${kind}），已保留已完成的内容，可重试。` };
  }
  return { errorKind: 'handler', summary: '本轮处理中断，已保留作者原话与已保存的内容，请重试。' };
}

/** P14.5：旧 tag → 六类思想对象，候选阶段只做确定性归类。 */
const TAG_TO_OBJECT: Record<string, string> = {
  scene: 'experience',
  mechanism: 'claim',
  evidence: 'evidence',
  boundary: 'fact',
  action: 'preference',
  reader: 'preference',
};
/** P16 §8.2：在旧六类思想对象之外保留 12 类采访素材语义，不改写原对象类型。 */
const TAG_TO_MATERIAL_KIND: Record<string, string> = {
  scene: 'experience',
  mechanism: 'reasoning',
  evidence: 'evidence',
  boundary: 'limitation',
  action: 'action',
  reader: 'claim',
};

const ROUTE: Record<TurnIntent, AgentRole> = {
  capture: 'thought-coach',
  outline: 'structure-editor',
  draft: 'writing-editor',
  review: 'critical-editor',
  research: 'researcher',
  // P6-2：「继续刚才的文章」由主编恢复上下文，不派专业角色生成正文。
  resume: 'editor-in-chief',
};

export type TurnInput = {
  ownerId: string;
  projectId: string;
  text: string;
  config: LLMConfig | null;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  /** UX-7.1：请求级幂等键，同一条用户消息重试时复用，避免重复落库 */
  dedupeKey?: string | undefined;
  /** UX-7.1：重新生成回复——复用已落库的用户消息，不再落一条新用户消息 */
  resumeFromUserMessageId?: string | undefined;
  /** P8.10：由调用方提供的一次逻辑操作 id；不传则由 runTurn 生成，全链路透传 */
  turnId?: string | undefined;
  /** P14.2：当前 scope 是否存在活动采访 session；用于区分采访回答与普通内容贡献 */
  interviewActive?: boolean | undefined;
  /** P14.2：当前采访问题，供短回答结合上下文判断 */
  lastQuestion?: string | undefined;
  /** P14.3：采访 scope，决定装配哪个 Topic/WritingTask 的上下文 */
  interviewScope?: InterviewScope | undefined;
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
  /** P6-2：起草前是否提示作者核对观点/结构（确认信息并入主编说明，不阻断本轮） */
  needsConfirmation?: boolean;
  /** P7：结构编辑本轮的章节提议（已落 outline_proposals），透传给前端展示/确认 */
  proposedOutline?: OutlineProposalChapter[] | undefined;
  /** P8.3：本轮创建的 Agent 任务 id，供幂等记录关联；L0 无任务为 null */
  taskId?: string | null;
  /** P8.10：本轮逻辑操作 id，贯穿消息/任务/快照/交接/思想对象/模型调用供全链路联查 */
  turnId?: string;
  /** P9.4：起草后六维确定性检查（建议，不自动覆盖原文），透传给前端展示 */
  draftCheck?: DraftCheckReport | undefined;
  /** P9.4：本轮起草任务说明的 Prompt 版本 */
  promptVersion?: string | undefined;
  /** P14.1：本轮消息的多意图分类结果（派生，原始消息仍完整保留） */
  intentResult?: MessageIntentResult | undefined;
  /** P14.2：本轮落到的采访 session */
  interviewSessionId?: string | undefined;
  interviewStatus?: string | undefined;
  /** P14.6：本轮追问来自真实模型还是兜底，以及降级原因 */
  coachModelStatus?: 'model' | 'fallback' | 'unconfigured' | undefined;
  coachModelReason?: string | undefined;
};

export async function runTurn(input: TurnInput): Promise<TurnResult> {
  if (!(await ownsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');

  // P8.10：一次逻辑用户操作一个 turnId；调用方可传入（如 /api/chat 幂等键关联），不传则现生成。
  const turnId = input.turnId ?? randomUUID();

  // UX-7.1 重新生成回复：复用已落库的用户消息，不重复插入。
  // 必须校验消息归属本作者+本项目且 role/source=user，防止拿别人的消息或 AI 消息重生成。
  let resumedUser: MessageRow | null = null;
  if (input.resumeFromUserMessageId) {
    const history = await listMessages(input.ownerId, input.projectId);
    resumedUser = history.find(
      (m) => m.id === input.resumeFromUserMessageId && m.role === 'user' && m.source === 'user',
    ) ?? null;
    if (!resumedUser) throw new Error('找不到可重新生成的用户消息');
  }

  const text = resumedUser ? resumedUser.content : input.text.trim();
  if (!text) throw new Error('消息不能为空');

  const revision = await ensureProjectRevision(input.ownerId, input.projectId);
  const level: DriveLevel = DRIVE_LEVELS.includes(revision.driveLevel as DriveLevel)
    ? (revision.driveLevel as DriveLevel)
    : 'L3';
  // P14.1/P14.5：先理解这条消息要做什么，再决定派谁、提不提取素材。
  // 活动采访存在时，长回答也标为 interview_answer，避免直接落成思想资产。
  const activeInterviewAtStart = await getActiveInterview(
    input.ownerId, input.projectId, input.interviewScope ?? { type: 'project' },
  ).catch(() => null);
  const intentResult = classifyMessage(text, {
    ...(input.interviewActive !== undefined ? { interviewActive: input.interviewActive } : { interviewActive: Boolean(activeInterviewAtStart) }),
    ...(input.lastQuestion ? { lastQuestion: input.lastQuestion } : {}),
  });
  const intent = intentResult.legacyIntent;
  const messages: MessageRow[] = [];
  const addedIdeas: IdeaCardRow[] = [];

  // 作者原话先落：后面任何一步失败，这句都在。
  // UX-7.1：重新生成时复用既有消息，并把它放回 messages[0]（确认卡/上下文按它关联）。
  messages.push(
    resumedUser ?? await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'user',
      source: 'user',
      content: text,
      dedupeKey: input.dedupeKey,
      turnId,
    }),
  );

  // 意图审计是派生数据：写不进去也不能阻断本轮，更不能把用户消息回滚。
  await saveMessageIntent({
    ownerId: input.ownerId,
    projectId: input.projectId,
    messageId: messages[0]!.id,
    result: intentResult,
  }).catch(() => undefined);

  if (level === 'L0') {
    messages.push(
      await appendMessage({
        ownerId: input.ownerId,
        projectId: input.projectId,
        role: 'system',
        source: 'ai',
        content: chiefNote(intent, level, null),
        turnId,
      }),
    );
    return { messages, addedIdeas, intent, level, agentRole: null, degraded: false, degradedReason: null, taskId: null, turnId, intentResult };
  }

  // P6-2：L1+ 每轮组装一次统一写作上下文并落快照。L0 早退路径不写快照、不写交接。
  // 上下文组装失败不阻断本轮——降级为空摘要继续走确定性路由，原文与任务仍保留。
  const stage: ContextStage = intent === 'resume' ? 'resume' : intent;
  const context = await buildWritingContext({
    ownerId: input.ownerId,
    projectId: input.projectId,
    stage,
    // P11.4b：用作者本轮原话做查询，命中跨项目已确认资产；不相关不注入，预算内截断。
    personal: { query: text },
    // P14.3：采访状态/Topic/WritingTask 视图进入统一上下文，并被递归哈希覆盖。
    interview: { scope: input.interviewScope ?? { type: 'project' } },
  }).catch(() => null);
  // P6.1：resume 必须先拿到「本轮之前」的快照，再写本轮恢复快照，
  // 否则 handleResume 会读到自己刚写的快照，报告错误的阶段。
  const priorSnapshot = intent === 'resume'
    ? await latestContextSnapshot(input.ownerId, input.projectId).catch(() => null)
    : null;
  // P6.1：恢复轮次沿用历史快照里的人类写作阶段（stageFromRevision，源自 revision.stage），
  // 写回本轮快照 payload 与项目版本行；绝不把 ContextStage 意图值 resume 当成阶段。
  // 取不到历史阶段时退回本轮读到的版本行阶段。
  const restoredStage = intent === 'resume'
    ? (humanStage((priorSnapshot?.payload as { stageFromRevision?: unknown } | undefined)?.stageFromRevision)
        ?? humanStage(revision.stage))
    : null;
  // P6.1：快照记录的是「本轮结束后」的写作阶段，而不是本轮开始时读到的版本行阶段。
  // 否则起草轮把版本行从 outline 推到 draft，但快照仍写 outline，下一次 resume 会读回旧阶段。
  // resume 沿用历史快照里的阶段；非 resume 用本轮路由阶段，与下面写回版本行的值保持一致。
  const stageToPersist = intent === 'resume'
    ? (restoredStage ?? humanStage(revision.stage) ?? '未标注阶段')
    : stage;
  if (context) context.stageFromRevision = stageToPersist;
  let snapshotId: string | null = null;
  if (context) {
    // P6.1：复用上面已组装的同一份上下文，避免一轮内 build 两次导致起草/快照不一致、IO 翻倍。
    const snap = await snapshotWritingContext({
      ownerId: input.ownerId,
      projectId: input.projectId,
      stage,
      context,
      turnId,
    }).catch(() => null);
    snapshotId = snap?.snapshot.id ?? null;
  }

  const target = ROUTE[intent];
  const task = await createAgentTask({
    ownerId: input.ownerId,
    projectId: input.projectId,
    agentRole: target,
    taskInput: { intent, chars: text.length, contextSnapshotId: snapshotId },
    turnId,
  });

  // P8.2：任务一旦创建，后续任意步骤抛错都必须进入终态；settled 标记正常收尾已完成，避免重复迁移。
  let settled = false;
  try {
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
        turnId,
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
    settled = true;
    return { messages, addedIdeas, intent, level, agentRole: null, degraded: false, degradedReason: null, taskId: task.id, turnId, intentResult };
  }

  // P6-2 起草前确认：观点或结构为空时，主编在说明里附一条核对提示（不阻断本轮）。
  // 不新增消息，保持 messages 顺序与既有回归断言一致。
  let needsConfirmation = false;
  let confirmSummary: string | undefined;
  if (intent === 'draft' && context) {
    // confirmedPoints 是从作者原话提取的确认信号，可能与 corePoints 重叠，不重复计数。
    const pointCount = context.corePoints.length;
    const chapterCount = context.structure.length;
    needsConfirmation = pointCount === 0 || chapterCount === 0;
    if (needsConfirmation) {
      confirmSummary = `起草前先核对：目前记下 ${pointCount} 条观点、${chapterCount} 章结构。`
        + (pointCount === 0 ? '还没有可用观点，建议先说一两句你的想法。' : '')
        + (chapterCount === 0 ? '还没有章节结构，草稿可能不成篇。' : '');
    }
  }

  messages.push(
    await appendMessage({
      ownerId: input.ownerId,
      projectId: input.projectId,
      role: 'agent',
      source: 'ai',
      agentRole: 'editor-in-chief',
      content: intentResult.controlAction
        ? `收到，交给${AGENT_ROLE_LABELS[target]}${CONTROL_ACTION_LABELS[intentResult.controlAction]}。`
        : chiefNote(intent, level, AGENT_ROLE_LABELS[target], confirmSummary),
      taskId: task.id,
      turnId,
    }),
  );

  // P6-2 结构化交接：L1+ 每轮写一条主编→目标角色的 handoff，含观点/结构/素材/反证/未决问题。
  if (context) {
    const handoff = handoffFromContext({
      fromRole: 'editor-in-chief',
      toRole: target,
      intent,
      context,
      needsConfirmation,
    });
    await persistHandoff({
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: task.id,
      handoff,
      turnId,
    }).catch(() => undefined); // 交接审计失败不阻断本轮主流程
  }

  const ctx: HandlerContext = {
    ownerId: input.ownerId,
    projectId: input.projectId,
    text,
    level,
    config: input.config,
    fetchImpl: input.fetchImpl,
    signal: input.signal,
    // 确认信号是同一批观点的佐证，不再与 corePoints 双计；P6.1 直接把完整上下文交给 Handler。
    corePointCount: context ? context.corePoints.length : undefined,
    context,
    resumeSnapshot: priorSnapshot,
    turnId,
    // P14.1：Handler 只能把「内容贡献/采访回答」片段变成素材，指令部分不得混入。
    contentText: intentResult.contentText,
    intentResult,
    currentMessageId: messages[0]?.id,
  };
  // P14.2：明确控制指令落到持久化采访 session；混合消息先分流内容，再静默登记追问。
  let result: HandlerResult | null = null;
  let interviewControl: InterviewControlResult | null = null;
  if (intentResult.shouldExtractContent) {
    result = await dispatch(intent, ctx);
  }
  if (intentResult.controlAction) {
    interviewControl = await applyInterviewControl({
      ownerId: input.ownerId,
      projectId: input.projectId,
      action: intentResult.controlAction,
      context,
      scope: input.interviewScope ?? { type: 'project' },
      config: input.config,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      turnId,
      ...(intentResult.focusDirection ? { focusDirection: intentResult.focusDirection } : {}),
      ...(result?.questionText ? {
        providedQuestion: result.questionText,
        silent: !input.interviewActive,
        ...(messages[0]?.id ? { userMessageId: messages[0].id } : {}),
        contentText: intentResult.contentText,
      } : {}),
    });
  }
  if (!result) {
    result = interviewControl
      ? { content: interviewControl.text || '已处理。', source: 'ai', trace: [], degraded: false }
      : await dispatch(intent, ctx);
  }

  // P7：确认卡走 newCards 落库链。只处理本轮新落的用户消息，历史确认不重复落库。
  const allMessages = await listMessages(input.ownerId, input.projectId).catch(() => []);
  const { confirmationCards } = extractSignals(allMessages);
  const currentUserId = messages[0]?.id;
  // P14.5：活动采访里的回答先形成待确认候选，不直接写成思想资产。
  const activeInterview = activeInterviewAtStart;
  const isInterviewAnswer = Boolean(
    activeInterview && intentResult.shouldCreateIdeaCandidate && intentResult.primaryIntent === 'interview_answer',
  );

  // P14.1：纯控制/任务指令不落任何思想资产；混合消息只落内容片段。
  // P14.0 附录 B 的污染也在这里挡住：短回答不再因 extractSignals 被写成确认卡。
  const cardsToPersist = intentResult.shouldCreateIdeaCandidate && !isInterviewAnswer
    ? [...(result.newCards ?? [])] : [];
  if (intentResult.shouldCreateIdeaCandidate && !isInterviewAnswer) {
    for (const card of confirmationCards) {
      if (card.sourceRef === currentUserId) cardsToPersist.push(card);
    }
  }

  if (isInterviewAnswer && activeInterview) {
    const question = activeInterview.questions.find((q) => q.id === activeInterview.session.currentQuestionId);
    if (question) {
      await markQuestion(input.ownerId, input.projectId, activeInterview.session.id, question.id, 'answered');
    }
    const tag = inferTag(intentResult.contentText);
    const objectType = TAG_TO_OBJECT[tag] ?? 'claim';
    const supersedes = intentResult.primaryIntent === 'correction'
      ? context?.corePoints.at(-1)?.sourceId
      : undefined;
    await createInterviewCandidate({
      ownerId: input.ownerId,
      projectId: input.projectId,
      sourceMessageId: messages[0]!.id,
      quote: intentResult.contentText.slice(0, 4000),
      content: intentResult.contentText.slice(0, 4000),
      objectType,
      sessionId: activeInterview.session.id,
      ...(question ? { questionId: question.id } : {}),
      ...(activeInterview.session.scopeType === 'topic' && activeInterview.session.scopeId
        ? { topicId: activeInterview.session.scopeId } : {}),
      materialKind: TAG_TO_MATERIAL_KIND[tag] ?? 'claim',
      evidenceKind: intentResult.primaryIntent === 'correction' ? 'corrected' : 'direct',
      extractionVersion: 'p14.5-deterministic-v1',
      ...(supersedes && /^[0-9a-f-]{36}$/i.test(supersedes) ? { supersedesCardId: supersedes } : {}),
    }).catch(() => undefined);
  }

  // 思想教练捕捉到的原话先存成素材卡，再用新 id 补 trace。
  const trace = [...result.trace];
  for (const card of cardsToPersist) {
    const saved = await addIdeaCard({
      ownerId: input.ownerId,
      projectId: input.projectId,
      tag: card.tag,
      content: card.content,
      source: card.source,
      sourceRef: card.sourceRef,
      supports: card.supports,
      counter: card.counter,
      objectType: card.objectType,
      status: card.status,
      confirmedRef: card.confirmedRef,
      turnId,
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
      turnId,
    }),
  );

  // P6.1：把本轮写作阶段写回项目版本行。resume 用历史快照里的 stageFromRevision，
  // 不把「resume」这个动作本身当成写作阶段；阶段写入失败只留痕，不丢已落盘消息。
  try {
    // P6.1：带期望版本走 CAS，避免无保护自增打断驾驶等级切换的版本比对。
    const stageRevision = await ensureProjectRevision(input.ownerId, input.projectId);
    await setProjectStage(input.ownerId, input.projectId, stageToPersist, stageRevision.version);
  } catch (err) {
    console.error('[orchestrator] 写入写作阶段失败', { projectId: input.projectId, stage: stageToPersist, err });
  }

  // 取消边界（规格 3.4）：中途取消写 agent_tasks.status=cancelled，
  // 已落盘的消息与素材保留，未落盘的生成片段由 chat() 的 abort 丢弃。
  const cancelled = input.signal?.aborted === true;
  await finishAgentTask({
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: task.id,
    expectedVersion: task.version,
    status: cancelled ? 'cancelled' : 'done',
    ...(cancelled ? { errorKind: 'aborted' } : {}),
    output: {
      intent,
      primaryIntent: intentResult.primaryIntent,
      ...(intentResult.controlAction ? { controlAction: intentResult.controlAction } : {}),
      ...(interviewControl?.sessionId ? { interviewSessionId: interviewControl.sessionId } : {}),
      ...(interviewControl?.modelStatus ? { coachModelStatus: interviewControl.modelStatus } : {}),
      routed: true,
      traceCount: trace.length,
      degraded: result.degraded === true,
      degradeReason: result.degradeReason ?? '',
      cancelled,
    },
  });
  settled = true;

  return {
    messages,
    addedIdeas,
    intent,
    level,
    agentRole: target,
    degraded: result.degraded === true,
    degradedReason: result.degradeReason ?? null,
    cancelled,
    needsConfirmation,
    proposedOutline: result.proposedOutline,
    taskId: task.id,
    turnId,
    ...(result.draftCheck ? { draftCheck: result.draftCheck } : {}),
    ...(result.promptVersion ? { promptVersion: result.promptVersion } : {}),
    intentResult,
    ...(interviewControl?.sessionId ? { interviewSessionId: interviewControl.sessionId } : {}),
    ...(interviewControl?.status ? { interviewStatus: interviewControl.status } : {}),
    ...(interviewControl?.modelStatus ? { coachModelStatus: interviewControl.modelStatus } : {}),
    ...(interviewControl?.modelReason ? { coachModelReason: interviewControl.modelReason } : {}),
  };
  } catch (err) {
    // P8.2：异常路径统一失败收尾。读回最新版本走 CAS，避免覆盖并发更新；
    // 已落库的用户消息与思想对象不动，只把任务标为终态并记录安全摘要。
    if (!settled) {
      const { errorKind, summary } = classifyTaskError(err);
      const aborted = input.signal?.aborted === true;
      try {
        const current = await getAgentTask(input.ownerId, input.projectId, task.id);
        if (current && current.version === task.version && current.status === 'running') {
          await finishAgentTask({
            ownerId: input.ownerId,
            projectId: input.projectId,
            taskId: task.id,
            expectedVersion: task.version,
            status: aborted ? 'cancelled' : 'failed',
            errorKind: aborted ? 'aborted' : errorKind,
            error: summary,
            output: { intent, routed: false, failedStage: 'orchestrator' },
          });
        }
      } catch (finishErr) {
        // 收尾本身失败只留痕：僵尸回收会在阈值后兜底标 failed，绝不自动重放 LLM。
        console.error('[orchestrator] 任务失败收尾写入失败', { taskId: task.id, finishErr });
      }
    }
    throw err;
  }
}

async function dispatch(intent: TurnIntent, ctx: HandlerContext): Promise<HandlerResult> {
  switch (intent) {
    case 'capture': return handleCapture(ctx);
    case 'outline': return handleOutline(ctx);
    case 'draft': return handleDraft(ctx);
    case 'review': return handleReview(ctx);
    case 'research': return handleResearch(ctx);
    case 'resume': return handleResume(ctx);
  }
}
