'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChatComposer } from '@/components/features/ChatComposer';
import { ChatMessageCard } from '@/components/features/ChatMessageCard';
import type { ViewIdea, ViewMessage } from '@/components/features/workbench-view';

/**
 * 主对话空间（P1）：作者像聊天一样说想法，主编路由给专业角色。
 *
 * SSE 逐条追加已落库消息；中途停止用 AbortController，已落盘的消息保留，
 * 未落盘的生成片段由服务端 LLM 的 abort 丢弃。来源标签与 trace 原样展示，
 * 让作者随时能核对这句话属于谁、依据是哪条素材。
 */
export function ChatWorkspace({
  projectId,
  initialMessages,
  onMessages,
  onIdeas,
}: {
  projectId: string;
  initialMessages: ViewMessage[];
  onMessages?: (next: ViewMessage[]) => void;
  onIdeas?: (added: ViewIdea[]) => void;
}) {
  const [messages, setMessages] = useState<ViewMessage[]>(initialMessages);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const [ablationOffer, setAblationOffer] = useState<{ chapterId: string; reason: string } | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  async function send(content: string) {
    setNotice('');
    setAblationOffer(null);
    setSending(true);
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, text: content }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `请求失败（${res.status}）`);
      }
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
            // P5 轻量提示：一轮最多一次，不打断对话，忽略即消失。
            if (typeof payload.reason === 'string' && typeof payload.chapterId === 'string') {
              setAblationOffer({ chapterId: payload.chapterId, reason: payload.reason });
            }
          } else if (event === 'error') {
            setNotice(typeof payload.message === 'string' ? payload.message : '本轮失败，请重试');
          }
        }
      }
      if (collected.length > 0) onMessages?.([...messages, ...collected]);
      if (doneInfo.addedIdeas?.length) onIdeas?.(doneInfo.addedIdeas);
      if (doneInfo.degraded) {
        setNotice(doneInfo.degradedReason ? `已降级：${doneInfo.degradedReason}` : '本轮走了降级路径');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setNotice('已停止。已发出的消息保留，未完成的生成已丢弃。');
      } else {
        setNotice(err instanceof Error ? err.message : '发送失败，请重试');
      }
    } finally {
      controllerRef.current = null;
      setSending(false);
    }
  }

  return (
    <section style={{ display: 'grid', gap: 12, minHeight: 0 }}>
      <div className="inst-panel" style={{ padding: '12px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <span className="inst-k">CHAT / 主对话空间</span>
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
        <p className="tiny" style={{ color: 'var(--inst-amber)' }} role="status">{notice}</p>
      )}

      {ablationOffer && (
        <div className="ablation-offer" role="status">
          <span className="inst-k">ABLATION / 实验机会</span>
          <p className="small" style={{ marginTop: 4 }}>{ablationOffer.reason}</p>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Link href={`/studio/${projectId}/ablation`} className="btn btn-quiet">开始对照实验</Link>
            <button type="button" className="btn btn-quiet" onClick={() => setAblationOffer(null)}>保持原样</button>
          </div>
        </div>
      )}

      <ChatComposer
        sending={sending}
        onSend={(content) => void send(content)}
        onStop={() => controllerRef.current?.abort()}
      />
    </section>
  );
}
