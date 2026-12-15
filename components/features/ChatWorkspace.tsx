'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChatComposer } from '@/components/features/ChatComposer';
import { ChatMessageCard } from '@/components/features/ChatMessageCard';
import type { ViewIdea, ViewMessage } from '@/components/features/workbench-view';

/**
 * 主对话空间（P1 + UX-7.1）：作者像聊天一样说想法，主编路由给专业角色。
 *
 * SSE 逐条追加已落库消息；中途停止用 AbortController，已落盘消息保留，
 * 未落盘的生成片段由服务端 LLM 的 abort 丢弃。来源标签与 trace 原样展示。
 *
 * UX-7.1 失败恢复：输入内容由本组件持有，失败不清空；把失败分成
 * 发送失败 / 模型生成失败 / 网络中断 / 主动停止，并向服务端核实是否已落库，
 * 已落库的用户消息给「重新生成回复」（走幂等键，不重复插用户消息）。
 */

type NoticeKind = 'send' | 'model' | 'network' | 'stopped';
type Notice = {
  kind: NoticeKind;
  text: string;
  /** 服务端已落库这条用户消息时，允许基于它重新生成回复 */
  regenerate?: { userMessageId: string; text: string };
};

const NOTICE_PREFIX: Record<NoticeKind, string> = {
  send: '发送失败：',
  model: '模型生成失败：',
  network: '网络中断：',
  stopped: '',
};

function newDedupeKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function ChatWorkspace({
  projectId,
  initialMessages,
  onMessages,
  onIdeas,
  interviewScope,
  scopeLabel,
  interviewActive,
  lastQuestion,
}: {
  projectId: string;
  initialMessages: ViewMessage[];
  onMessages?: (next: ViewMessage[]) => void;
  onIdeas?: (added: ViewIdea[]) => void;
  interviewScope?: { type: 'project' } | { type: 'topic'; id: string } | { type: 'writing_task'; id: string } | undefined;
  scopeLabel?: string | undefined;
  interviewActive?: boolean | undefined;
  lastQuestion?: string | undefined;
}) {
  const [messages, setMessages] = useState<ViewMessage[]>(initialMessages);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [ablationOffer, setAblationOffer] = useState<{ chapterId: string; reason: string } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  // 同一段输入失败重试复用同一幂等键；编辑内容变化后换新键。
  const keyRef = useRef<{ text: string; key: string } | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  function changeText(next: string) {
    setText(next);
    if (keyRef.current && keyRef.current.text !== next.trim()) keyRef.current = null;
    if (notice && notice.kind !== 'stopped') setNotice(null);
  }

  /** 向服务端核实落库真源：避免把「没收到响应」误判成「没写入」。 */
  async function reconcile(): Promise<ViewMessage[]> {
    const res = await fetch(`/api/chat?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' });
    if (!res.ok) return messages;
    const body = (await res.json()) as { messages?: ViewMessage[] };
    const next = Array.isArray(body.messages) ? body.messages : messages;
    setMessages(next);
    onMessages?.(next);
    return next;
  }

  async function send(content: string, opts?: { resumeFromUserMessageId?: string }) {
    const trimmed = content.trim();
    if (!trimmed || sending) return;
    setNotice(null);
    setAblationOffer(null);
    setSending(true);

    const reused = keyRef.current?.text === trimmed ? keyRef.current.key : null;
    const key = reused ?? newDedupeKey();
    keyRef.current = { text: trimmed, key };

    const controller = new AbortController();
    controllerRef.current = controller;
    let failure: Notice | null = null;
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          text: trimmed,
          dedupeKey: key,
          ...(opts?.resumeFromUserMessageId
            ? { resumeFromUserMessageId: opts.resumeFromUserMessageId }
            : {}),
          ...(interviewScope ? { interviewScope } : {}),
          ...(interviewActive !== undefined ? { interviewActive } : {}),
          ...(lastQuestion ? { lastQuestion } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        failure = { kind: 'send', text: body?.error ?? `请求失败（${res.status}）` };
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let collected: ViewMessage[] = [];
        let doneInfo: {
          degraded?: boolean;
          degradedReason?: string | null;
          addedIdeas?: ViewIdea[];
        } = {};
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const event = /^event:\s*(.+)$/m.exec(frame)?.[1] ?? 'message';
            const data = /^data:\s*(.+)$/m.exec(frame)?.[1];
            if (!data) continue;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(data) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (event === 'message') {
              const incoming = payload as unknown as ViewMessage;
              collected = [...collected, incoming];
              setMessages((prev) => [...prev, incoming]);
            } else if (event === 'done') {
              doneInfo = payload as typeof doneInfo;
            } else if (event === 'ablation-offer') {
              if (typeof payload.reason === 'string' && typeof payload.chapterId === 'string') {
                setAblationOffer({ chapterId: payload.chapterId, reason: payload.reason });
              }
            } else if (event === 'error') {
              failure = {
                kind: 'model',
                text: typeof payload.message === 'string' ? payload.message : '本轮生成失败，请重试',
              };
            }
          }
        }
        if (!failure) {
          if (collected.length > 0) onMessages?.([...messages, ...collected]);
          if (doneInfo.addedIdeas?.length) onIdeas?.(doneInfo.addedIdeas);
          if (doneInfo.degraded) {
            setNotice({
              kind: 'model',
              text: doneInfo.degradedReason ? `已降级：${doneInfo.degradedReason}` : '本轮走了降级路径',
            });
          }
          // 成功才清空输入与幂等键，避免失败丢字。
          setText('');
          keyRef.current = null;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        failure = { kind: 'stopped', text: '已停止。已发出的消息保留，未完成的生成已丢弃。' };
      } else {
        failure = {
          kind: 'network',
          text: err instanceof Error ? err.message : '网络连接失败，请重试',
        };
      }
    } finally {
      controllerRef.current = null;
      setSending(false);
    }

    if (failure) {
      // 服务端核实：这条用户消息是否已落库。已落库则给「重新生成回复」，
      // 走幂等流程，不重复插入用户消息。
      try {
        const serverMessages = await reconcile();
        const landed = [...serverMessages].reverse().find(
          (m) => m.role === 'user' && m.content.trim() === trimmed,
        );
        if (landed) {
          failure.regenerate = { userMessageId: landed.id, text: trimmed };
        }
      } catch {
        // 核实失败也不掩盖原错误；输入仍在，用户可原样重试。
      }
      setNotice({
        ...failure,
        text: failure.kind === 'stopped'
          ? failure.text
          : `${NOTICE_PREFIX[failure.kind]}${failure.text}。输入已保留，可重试。`,
      });
    }
  }

  return (
    <section style={{ display: 'grid', gap: 12, minHeight: 0 }}>
      <div className="inst-panel" style={{ padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <span className="small" style={{ fontWeight: 600 }}>和主编聊聊</span>
          {scopeLabel && (
            <span className="tiny" style={{ color: 'var(--inst-green)' }}>{scopeLabel}</span>
          )}
          <span className="tiny muted">
            {sending ? (
              <><span className="inst-dot" />角色协作中…</>
            ) : (
              '主编接话，专业角色在后台协作'
            )}
          </span>
        </div>
      </div>

      <div
        aria-live="polite"
        style={{
          display: 'grid', gap: 14, alignContent: 'start',
          maxHeight: 'min(62vh, 720px)', overflowY: 'auto', padding: '4px 6px 4px 2px',
        }}
      >
        {messages.length === 0 && (
          <p className="small muted" style={{ padding: '18px 4px' }}>
            还没有对话。想到什么就说什么——一句观点、一段资料、一个疑问都行。
          </p>
        )}
        {messages.map((message) => (
          <ChatMessageCard key={message.id} message={message} />
        ))}
        <div ref={endRef} />
      </div>

      {notice && (
        <div className="small" role="status" style={{ color: 'var(--inst-amber)' }}>
          <span>{notice.text}</span>
          {notice.regenerate && (
            <button
              type="button"
              className="btn btn-quiet"
              style={{ marginLeft: 8 }}
              onClick={() => {
                const target = notice.regenerate;
                if (!target) return;
                setText(target.text);
                void send(target.text, { resumeFromUserMessageId: target.userMessageId });
              }}
              disabled={sending}
            >
              重新生成回复
            </button>
          )}
        </div>
      )}

      {ablationOffer && (
        <div className="ablation-offer" role="status">
          <span className="small" style={{ fontWeight: 600 }}>可以做个对照实验</span>
          <p className="small" style={{ marginTop: 4 }}>{ablationOffer.reason}</p>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Link href={`/studio/${projectId}/ablation`} className="btn btn-quiet">开始对照实验</Link>
            <button type="button" className="btn btn-quiet" onClick={() => setAblationOffer(null)}>保持原样</button>
          </div>
        </div>
      )}

      <ChatComposer
        text={text}
        sending={sending}
        onChange={changeText}
        onSend={() => void send(text)}
        onStop={() => controllerRef.current?.abort()}
      />
    </section>
  );
}
