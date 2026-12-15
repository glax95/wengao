/**
 * P14.2 采访控制动作：把 P14.1 识别出的 controlAction 落到持久化 session。
 *
 * 纯控制消息会产生一句面向作者的自然回复；混合消息用 silent 模式只更新状态，
 * 不重复抛第二个问题。所有状态写入都走仓储的 owner/project 校验与版本 CAS。
 */

import { createHash } from 'node:crypto';
import type { ControlAction } from '@/lib/agent/message-intents';
import type { WritingContext } from '@/lib/agent/writing-context';
import type { EvidenceRef, NextQuestion } from '@/lib/agent/interview-questions';
import type { InterviewQuestionRow } from '@/lib/db/schema';
import { nextInterviewQuestion } from '@/lib/agent/interview-questions';
import { generateCoachQuestion, toNextQuestion } from '@/lib/agent/coach-generation';
import { getTurnResult, saveTurnResult } from '@/lib/repo/interview-turns';
import { isConfigured, type LLMConfig } from '@/lib/llm/client';
import {
  addInterviewQuestion,
  endInterview,
  getActiveInterview,
  interviewSummary,
  latestInterview,
  markQuestion,
  pauseInterview,
  resumeInterview,
  setCurrentQuestion,
  startInterview,
  type InterviewScope,
} from '@/lib/repo/interview-sessions';

export type InterviewControlInput = {
  ownerId: string;
  projectId: string;
  action: ControlAction;
  context: WritingContext | null;
  scope?: InterviewScope;
  focusDirection?: string;
  /** 混合消息：Handler 已生成的问题，只登记不重复输出 */
  providedQuestion?: string;
  /** 只更新状态、不返回消息文本 */
  silent?: boolean;
  /** 本轮用户消息 id，作为混合追问的来源 */
  userMessageId?: string;
  contentText?: string;
  /** P14.4/P14.6：真实模型配置；无配置时明确降级为规则候选 */
  config?: LLMConfig | null;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  turnId?: string;
};

export type InterviewControlResult = {
  text: string;
  sessionId: string | null;
  status: string | null;
  question?: NextQuestion | undefined;
  /** model=真实模型；fallback=模型失败后规则兜底；unconfigured=无 Key */
  modelStatus?: 'model' | 'fallback' | 'unconfigured' | undefined;
  modelReason?: string | undefined;
  /** P14.6：本轮最终结果状态；failed 表示模型/状态更新失败但原始素材与状态未丢 */
  turnStatus?: 'ok' | 'failed' | undefined;
};

const NO_SESSION = '当前没有进行中的采访。说「再问我一些问题」就能开始。';

function stableKey(text: string): string {
  return `provided:${createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 24)}`;
}

async function persistQuestion(input: {
  ownerId: string;
  projectId: string;
  sessionId: string;
  next: NextQuestion;
}): Promise<void> {
  const question = await addInterviewQuestion({
    ownerId: input.ownerId,
    projectId: input.projectId,
    sessionId: input.sessionId,
    questionKey: input.next.questionKey,
    text: input.next.text,
    gapType: input.next.gapType,
    direction: input.next.direction,
    evidenceRefs: input.next.evidenceRefs,
    rationale: input.next.rationale,
    sourceKind: input.next.questionSource,
  });
  await setCurrentQuestion(input.ownerId, input.projectId, input.sessionId, question.id);
}

/** 优先真实模型生成；失败时明确记录降级原因，不把模板伪装成模型成功。 */
async function resolveNext(input: InterviewControlInput, history: InterviewQuestionRow[]): Promise<{
  next: NextQuestion | null;
  modelStatus: 'model' | 'fallback' | 'unconfigured';
  modelReason: string;
}> {
  const deterministic = () => nextInterviewQuestion({
    context: input.context,
    history,
    ...(input.focusDirection ? { focusDirection: input.focusDirection } : {}),
  });

  if (!input.context || !isConfigured(input.config ?? null) || !input.config) {
    return { next: deterministic(), modelStatus: 'unconfigured', modelReason: '模型未配置，本轮使用规则候选' };
  }
  const generated = await generateCoachQuestion({
    ownerId: input.ownerId,
    ctx: input.context,
    history,
    config: input.config,
    ...(input.focusDirection ? { focusDirection: input.focusDirection } : {}),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.turnId ? { turnId: input.turnId } : {}),
  });
  if (generated.question) {
    return {
      next: toNextQuestion(generated.question, generated.question.evidenceRefs, input.focusDirection),
      modelStatus: 'model',
      modelReason: '',
    };
  }
  return { next: deterministic(), modelStatus: 'fallback', modelReason: generated.reason };
}

/** 模型不可用/失败时，把降级原因明说给用户，不让规则候选冒充模型成功。 */
function withStatusNotice(result: InterviewControlResult): InterviewControlResult {
  if (!result.text || result.modelStatus === 'model') return result;
  if (result.modelStatus === 'unconfigured') {
    return {
      ...result,
      text: `（当前没有配置可用的模型，下面是用已有素材生成的规则追问，不是模型回答。）\n${result.text}`,
    };
  }
  if (result.modelStatus === 'fallback') {
    return {
      ...result,
      text: `（模型这次没成功：${result.modelReason || '未知原因'}。下面是用已有素材生成的规则追问，采访状态已保留。）\n${result.text}`,
    };
  }
  return result;
}

/**
 * P14.6 对外入口：先按 turnId 查已保存结果；命中直接重放，不重复生成/扣费/写状态。
 * 每个 turnId 只保存最终状态（不写 running 中间态），因此不存在永久 running。
 */
export async function applyInterviewControl(input: InterviewControlInput): Promise<InterviewControlResult> {
  try {
    if (!input.turnId) return withStatusNotice(await runInterviewControl(input));

    const cached = await getTurnResult(input.ownerId, input.turnId);
    if (cached) {
      if (cached.projectId !== input.projectId || cached.action !== input.action) {
        return {
          text: '这个请求标识已用于另一项操作，请重新发送；原来的问题与素材都保留着。',
          sessionId: null,
          status: null,
          turnStatus: 'failed',
        };
      }
      return cached.result as InterviewControlResult;
    }

    const result = withStatusNotice(await runInterviewControl(input));
    const final: InterviewControlResult = {
      ...result,
      turnStatus: result.turnStatus ?? (result.modelStatus === 'fallback' ? 'failed' : 'ok'),
    };
    await saveTurnResult({
      turnId: input.turnId,
      ownerId: input.ownerId,
      projectId: input.projectId,
      sessionId: final.sessionId,
      action: input.action,
      result: final as unknown as Record<string, unknown>,
    });
    return final;
  } catch {
    return {
      text: '采访本轮没能完成，你刚才说的话已经完整保留，可以再试一次。',
      sessionId: null,
      status: null,
      turnStatus: 'failed',
    };
  }
}

/** 执行控制动作。任何仓储失败都转成安全提示，不丢原始消息、不伪造状态。 */
async function runInterviewControl(input: InterviewControlInput): Promise<InterviewControlResult> {
  const scope = input.scope ?? { type: 'project' };
  const empty: InterviewControlResult = { text: '', sessionId: null, status: null };

  // P14.6：上下文必须由本轮 projectId 装配；外部传入错配上下文一律拒绝读取。
  if (input.context && input.context.projectId !== input.projectId) {
    return {
      ...empty,
      text: '采访上下文与当前稿子不一致，已停止本轮操作；你刚才说的话已保留。',
      turnStatus: 'failed',
    };
  }

  try {
    if (input.action === 'start_interview' || input.action === 'continue_interview') {
      let active = await getActiveInterview(input.ownerId, input.projectId, scope);
      if (!active) {
        const started = await startInterview({ ownerId: input.ownerId, projectId: input.projectId, scope });
        active = started.view;
      } else if (active.session.status === 'paused') {
        active = await resumeInterview(input.ownerId, input.projectId, active.session.id);
      }

      if (input.providedQuestion) {
        // 混合消息：本轮 Handler 已问过一题，只把它登记为当前问题，不再输出第二问。
        const refs: EvidenceRef[] = input.userMessageId && input.contentText
          ? [{ type: 'message', id: input.userMessageId, excerpt: input.contentText.slice(0, 120) }]
          : [];
        const registered = await addInterviewQuestion({
          ownerId: input.ownerId,
          projectId: input.projectId,
          sessionId: active.session.id,
          questionKey: stableKey(input.providedQuestion),
          text: input.providedQuestion,
          gapType: 'mechanism',
          direction: input.focusDirection ?? '',
          evidenceRefs: refs,
          rationale: '来自混合消息内容片段的追问',
          sourceKind: 'rule',
        });
        // P16：登记混合消息里的问题后必须设为当前问题，否则后续回答无法回链 questionId。
        await setCurrentQuestion(input.ownerId, input.projectId, active.session.id, registered.id);
        return { ...empty, sessionId: active.session.id, status: active.session.status };
      }

      const resolved = await resolveNext(input, active.questions);
      const next = resolved.next;
      if (!next) {
        return {
          ...empty,
          text: '我看了这条主题已有的材料，暂时找不到足够具体的缺口。你可以先补一句主题或指定一个方向（例如经历、案例、反例），我再问。',
          sessionId: active.session.id,
          status: active.session.status,
          modelStatus: resolved.modelStatus,
          ...(resolved.modelReason ? { modelReason: resolved.modelReason } : {}),
        };
      }
      await persistQuestion({ ownerId: input.ownerId, projectId: input.projectId, sessionId: active.session.id, next });
      return {
        text: input.action === 'start_interview'
          ? `好，我们围绕当前主题继续。\n${next.text}`
          : `换个角度，问你一个。\n${next.text}`,
        sessionId: active.session.id,
        status: active.session.status,
        question: next,
        modelStatus: resolved.modelStatus,
        ...(resolved.modelReason ? { modelReason: resolved.modelReason } : {}),
      };
    }

    if (input.action === 'next_question' || input.action === 'skip_question') {
      const active = await getActiveInterview(input.ownerId, input.projectId, scope);
      if (!active) return { ...empty, text: NO_SESSION };
      const current = active.questions.find((q) => q.id === active.session.currentQuestionId && q.status === 'asked');
      if (current) await markQuestion(input.ownerId, input.projectId, active.session.id, current.id, 'skipped');

      const resolved = await resolveNext(input, active.questions);
      const next = resolved.next;
      if (!next) {
        return {
          ...empty,
          text: '这一题先跳过。当前材料还没指向下一个具体缺口，你可以指定一个方向，我再接着问。',
          sessionId: active.session.id,
          status: active.session.status,
          modelStatus: resolved.modelStatus,
          ...(resolved.modelReason ? { modelReason: resolved.modelReason } : {}),
        };
      }
      await persistQuestion({ ownerId: input.ownerId, projectId: input.projectId, sessionId: active.session.id, next });
      return {
        text: `好，这一题先跳过，换个方向。\n${next.text}`,
        sessionId: active.session.id,
        status: active.session.status,
        question: next,
        modelStatus: resolved.modelStatus,
        ...(resolved.modelReason ? { modelReason: resolved.modelReason } : {}),
      };
    }

    if (input.action === 'pause_interview') {
      const active = await getActiveInterview(input.ownerId, input.projectId, scope);
      if (!active) {
        const latest = await latestInterview(input.ownerId, input.projectId, scope);
        if (!latest || latest.session.status !== 'paused') return { ...empty, text: NO_SESSION };
        return {
          text: input.silent ? '' : '这场采访已经暂停，素材和问题都还在。',
          sessionId: latest.session.id,
          status: latest.session.status,
        };
      }
      const view = await pauseInterview(input.ownerId, input.projectId, active.session.id);
      return {
        text: input.silent ? '' : '先到这里。已经收集的素材和问过的问题都留着，说「继续刚才的采访」就能恢复。',
        sessionId: view.session.id,
        status: view.session.status,
      };
    }

    if (input.action === 'resume_interview') {
      const active = await getActiveInterview(input.ownerId, input.projectId, scope);
      if (active) {
        return {
          text: input.silent ? '' : '这场采访还在进行中，我们接着刚才的问题。',
          sessionId: active.session.id,
          status: active.session.status,
        };
      }
      const latest = await latestInterview(input.ownerId, input.projectId, scope);
      if (!latest || (latest.session.status !== 'paused' && latest.session.status !== 'active')) {
        return { ...empty, text: '没有可恢复的采访。说「再问我一些问题」可以开一场新的。' };
      }
      const view = latest.session.status === 'paused'
        ? await resumeInterview(input.ownerId, input.projectId, latest.session.id)
        : latest;
      const current = view.questions.find((q) => q.id === view.session.currentQuestionId);
      return {
        text: input.silent ? '' : `接回刚才的采访，之前的问题和素材都还在。${current ? `\n${current.text}` : ''}`,
        sessionId: view.session.id,
        status: view.session.status,
      };
    }

    if (input.action === 'end_interview') {
      const active = await getActiveInterview(input.ownerId, input.projectId, scope);
      const target = active?.session.id ?? (await latestInterview(input.ownerId, input.projectId, scope))?.session.id;
      if (!target) return { ...empty, text: NO_SESSION };
      const view = await endInterview(input.ownerId, input.projectId, target);
      const summary = await interviewSummary(input.ownerId, input.projectId, target);
      return {
        text: `这一轮采访结束。记下 ${summary.answered} 个回答、${summary.skipped} 个跳过；仍未补充的方向：${summary.openGaps.length ? summary.openGaps.join('、') : '暂时没有明确缺口'}。素材都保留着。`,
        sessionId: view.session.id,
        status: view.session.status,
      };
    }

    // summarize_interview：只总结，不结束 session。
    const active = await getActiveInterview(input.ownerId, input.projectId, scope);
    const target = active?.session.id ?? (await latestInterview(input.ownerId, input.projectId, scope))?.session.id;
    if (!target) return { ...empty, text: NO_SESSION };
    const summary = await interviewSummary(input.ownerId, input.projectId, target);
    return {
      text: `目前记下 ${summary.answered} 个回答、${summary.skipped} 个跳过；仍缺：${summary.openGaps.length ? summary.openGaps.join('、') : '暂时没有明确缺口'}。采访还没结束，可以继续问。`,
      sessionId: target,
      status: active?.session.status ?? null,
    };
  } catch {
    return {
      ...empty,
      text: '采访状态暂时没能更新，你刚才说的话已经完整保留，可以再试一次。',
      turnStatus: 'failed',
    };
  }
}
