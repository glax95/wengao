import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
import { runTurn } from '@/lib/agent/orchestrator';
import { listMessages, ownsProject } from '@/lib/repo/conversation';
import { getChapters } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { findExperimentOpportunity } from '@/lib/agent/ablation';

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

  // DB 抖动/未迁移时回落 env 配置，不让整条群聊接口 500（深审 Should Fix）。
  const config = await resolveOwnerConfig(ownerId).catch(() => resolveConfig());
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
          projectId: parsed.data.projectId,
          text: parsed.data.text,
          config,
          signal: request.signal,
          dedupeKey: parsed.data.dedupeKey,
          resumeFromUserMessageId: parsed.data.resumeFromUserMessageId,
        });
        for (const message of result.messages) send('message', message);
        // P5 Q14=A：确定性提示实验机会（不调模型、L0 不打扰、一轮最多一次）。
        // 提示失败不能影响主对话，故整段吞错。
        if (!closed && result.level !== 'L0') {
          try {
            const chapters = await getChapters(parsed.data.projectId);
            const chapter = chapters.find((c) => c.body.trim().length > 0);
            if (chapter) {
              const rules = await listEnabledRules(ownerId, parsed.data.projectId);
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
        // 断连（取消）时不强推 done：消息已落库，前端重进页面会重新读到。
        if (!closed) {
          send('done', {
            intent: result.intent,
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
