import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig, type LLMConfig } from '@/lib/llm/client';
import { runTurn } from '@/lib/agent/orchestrator';
import {
  beginChatOperation,
  finishChatOperation,
} from '@/lib/agent/chat-idempotency';
import { attachOperationTask } from '@/lib/repo/idempotency';
import { listMessages, ownsProject } from '@/lib/repo/conversation';
import { getChapters } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { findExperimentOpportunity } from '@/lib/agent/ablation';
import {
  InterviewAccessError, validateInterviewScope, type InterviewScope,
} from '@/lib/repo/interview-sessions';

/**
 * 群聊消息接口（P1）。
 *
 * 安全：/api/chat 不在 middleware 的 /studio 保护前缀里，必须在路由内自行
 * requireOwnerId()，再交给仓储逐次校验 ownerId 归属。请求体绝不接收密钥：
 * 模型配置按 owner 从服务端读取（设置页自备 Key 走加密存储，否则回落 env）。
 *
 * 传输：SSE 逐条推落库后的消息。P0 的 LLM 接口是非流式 chat()，所以这里是
 * 「消息级流式」而非 token 级；作者能先看到主编路由、再看到专业角色产出。
 * 中途取消：已落盘消息保留，未落盘的生成片段由 LLM 的 abort 丢弃。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  projectId: z.string().uuid('projectId 格式不对'),
  text: z.string().trim().min(1, '说点什么再发送').max(8000, '一次最多 8000 字'),
  // UX-7.1：请求级幂等键，失败重试复用同一个，服务端据此避免重复插用户消息。
  dedupeKey: z.string().min(1).max(200).optional(),
  // UX-7.1：基于已落库的用户消息重新生成回复；服务端校验归属与来源。
  resumeFromUserMessageId: z.string().uuid().optional(),
  /** P16：把主题采访 scope 带入群聊，使回答进入正确的 Topic 上下文与素材候选 */
  interviewScope: z.discriminatedUnion('type', [
    z.object({ type: z.literal('project') }),
    z.object({ type: z.literal('topic'), id: z.string().uuid() }),
    z.object({ type: z.literal('writing_task'), id: z.string().uuid() }),
  ]).optional(),
  interviewActive: z.boolean().optional(),
  lastQuestion: z.string().trim().max(500).optional(),
});

/**
 * UX-7.1：服务端消息真源。断线/失败后前端据此核实哪些消息已落库，
 * 不把「没收到响应」当成「没写入」，也不重复插已落库的用户消息。
 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId)
    || !(await ownsProject(ownerId, projectId))) {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }
  const rows = await listMessages(ownerId, projectId);
  return NextResponse.json({
    messages: rows.map((m) => ({
      id: m.id,
      role: m.role,
      source: m.source,
      agentRole: m.agentRole,
      content: m.content,
      trace: m.trace,
      createdAt: m.createdAt.toISOString(),
    })),
  });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }

  const interviewScope: InterviewScope = parsed.data.interviewScope ?? { type: 'project' };
  try {
    await validateInterviewScope(ownerId, parsed.data.projectId, interviewScope);
  } catch (error) {
    if (error instanceof InterviewAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }

  // P8.3 服务端幂等：同 key 连续/并发提交只执行一次；同 key 不同内容 409；
  // 已完成原样重放消息，执行中返回可识别的 in_progress。无 key 走旧路径（兼容老前端）。
  const key = parsed.data.dedupeKey;
  if (key) {
    const decision = await beginChatOperation({
      ownerId,
      projectId: parsed.data.projectId,
      text: parsed.data.text,
      key,
      resumeFromUserMessageId: parsed.data.resumeFromUserMessageId,
    });
    if (decision.decision === 'conflict') {
      return NextResponse.json(
        { error: '这条请求的内容与同一编号的上一次提交不同，请使用新的编号重试。' },
        { status: 409 },
      );
    }
    if (decision.decision === 'in_progress') {
      return NextResponse.json({ status: 'in_progress', taskId: decision.taskId });
    }
    if (decision.decision === 'replay') {
      const all = await listMessages(ownerId, parsed.data.projectId);
      const idSet = new Set(decision.messageIds);
      const rows = idSet.size > 0
        ? all.filter((m) => idSet.has(m.id))
        : all.filter((m) => m.dedupeKey === key);
      return NextResponse.json({
        status: decision.status === 'done' ? 'done' : decision.status,
        taskId: decision.taskId,
        messages: rows.map((m) => ({
          id: m.id, role: m.role, source: m.source, agentRole: m.agentRole,
          content: m.content, trace: m.trace, createdAt: m.createdAt.toISOString(),
        })),
      });
    }
    // proceed：把 operation id 带入 SSE 流，在成功/失败分支结算。
    const operationId = decision.outcome.state === 'started' ? decision.outcome.record.id : null;
    return chatStream({
      request, ownerId, parsed: parsed.data,
      interviewScope,
      interviewActive: parsed.data.interviewActive,
      lastQuestion: parsed.data.lastQuestion,
      config: await resolveOwnerConfig(ownerId).catch(() => resolveConfig()),
      operationId,
    });
  }

  // 无幂等键：兼容旧前端，走原路径。
  const config = await resolveOwnerConfig(ownerId).catch(() => resolveConfig());
  return chatStream({
    request, ownerId, parsed: parsed.data,
    interviewScope,
    interviewActive: parsed.data.interviewActive,
    lastQuestion: parsed.data.lastQuestion,
    config, operationId: null,
  });
}

/** 组装群聊 SSE 流；operationId 非空时在收尾结算幂等记录。 */
function chatStream(input: {
  request: Request;
  ownerId: string;
  parsed: { projectId: string; text: string; dedupeKey?: string | undefined; resumeFromUserMessageId?: string | undefined };
  interviewScope: InterviewScope;
  interviewActive?: boolean | undefined;
  lastQuestion?: string | undefined;
  config: LLMConfig | null;
  operationId: string | null;
}) {
  const { request, ownerId, parsed, config, operationId } = input;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      // 客户端断开后 controller 已 cancel，enqueue/close 会抛错。统一在这里吞掉，
      // 不让 SSE 关闭路径产生未处理 rejection；已落库消息不受影响。
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      const onAbort = () => { closed = true; };
      request.signal.addEventListener('abort', onAbort);
      try {
        const result = await runTurn({
          ownerId,
          projectId: parsed.projectId,
          text: parsed.text,
          config,
          signal: request.signal,
          dedupeKey: parsed.dedupeKey,
          resumeFromUserMessageId: parsed.resumeFromUserMessageId,
          interviewScope: input.interviewScope,
          ...(input.interviewActive !== undefined ? { interviewActive: input.interviewActive } : {}),
          ...(input.lastQuestion ? { lastQuestion: input.lastQuestion } : {}),
        });
        // P8.3：把任务 id 回填幂等记录，供 in_progress 重复请求识别原任务。
        if (operationId && result.taskId) {
          await attachOperationTask(operationId, result.taskId).catch(() => undefined);
        }
        const messageIds = result.messages.map((m) => m.id);
        for (const message of result.messages) send('message', message);
        // P5 Q14=A：确定性提示实验机会（不调模型、L0 不打扰、一轮最多一次）。
        // 提示失败不能影响主对话，故整段吞错。
        if (!closed && result.level !== 'L0') {
          try {
            const chapters = await getChapters(ownerId, parsed.projectId);
            const chapter = chapters.find((c) => c.body.trim().length > 0);
            if (chapter) {
              const rules = await listEnabledRules(ownerId, parsed.projectId);
              const offer = findExperimentOpportunity(
                rules.map((r) => ({ ...r, enabled: true })),
                { idx: chapter.idx, title: chapter.title, claim: chapter.claim, body: chapter.body },
              );
              if (offer) {
                send('ablation-offer', {
                  chapterId: chapter.id,
                  ruleId: offer.rule.uuid ?? offer.rule.id,
                  ruleName: offer.rule.name,
                  reason: offer.reason,
                  actions: ['start', 'disable', 'keep'],
                });
              }
            }
          } catch {
            /* 提示是增强项，失败不影响群聊闭环 */
          }
        }
        // P8.3：结算幂等记录（取消算 cancelled，正常 done），供同 key 重复请求原样重放。
        if (operationId) {
          await finishChatOperation({
            id: operationId,
            status: result.cancelled === true ? 'cancelled' : 'done',
            taskId: result.taskId ?? null,
            messageIds,
          }).catch(() => undefined);
        }
        // 断连（取消）时不强推 done：消息已落库，前端重进页面会重新读到。
        if (!closed) {
          send('done', {
            // P8.10：本轮逻辑操作 id，前端可据此联查消息/任务/快照/模型调用全链路。
            turnId: result.turnId,
            intent: result.intent,
            intentResult: result.intentResult ?? null,
            interviewSessionId: result.interviewSessionId ?? null,
            coachModelStatus: result.coachModelStatus ?? null,
            coachModelReason: result.coachModelReason ?? null,
            level: result.level,
            agentRole: result.agentRole,
            degraded: result.degraded,
            degradedReason: result.degradedReason,
            cancelled: result.cancelled === true,
            addedIdeas: result.addedIdeas.map((c) => ({
              id: c.id,
              tag: c.tag,
              content: c.content,
              source: c.source,
              sourceRef: c.sourceRef,
              supports: c.supports,
              counter: c.counter,
              createdAt: c.createdAt.toISOString(),
            })),
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : '本轮处理失败，请重试';
        if (operationId) {
          await finishChatOperation({
            id: operationId, status: 'failed', taskId: null, messageIds: [],
            error: message.slice(0, 300),
          }).catch(() => undefined);
        }
        send('error', { message });
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        closed = true;
        try { controller.close(); } catch { /* 已 cancel，无需再关闭 */ }
      }
    },
    cancel() {
      // 客户端主动断开：runTurn 收到同一个 signal 会 abort，已落库消息保留。
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    },
  });
}
