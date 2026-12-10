'use client';

import { useState } from 'react';
import { VoiceInputButton } from '@/components/features/Speech';

/** 群聊输入区：快捷提示 + 文本框 + 发送/停止。输入状态自持，提交交给上层。 */
export function ChatComposer({
  sending,
  onSend,
  onStop,
}: {
  sending: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState('');
  const prompts = ['我想到一个观点：', '帮我搭个框架', '按素材起草一段', '审查一下问题'];

  function submit() {
    const content = text.trim();
    if (!content || sending) return;
    setText('');
    onSend(content);
  }

  return (
    <>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        {prompts.map((prompt) => (
          <button
            key={prompt}
            type="button"
            className="btn btn-quiet"
            disabled={sending}
            onClick={() => setText(prompt)}
            style={{ padding: '3px 10px', fontSize: 12 }}
          >
            {prompt}
          </button>
        ))}
        <VoiceInputButton onTranscript={(spoken) => setText((prev) => (prev ? `${prev} ${spoken}` : spoken))} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <textarea
          className="textarea"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="说说你的想法、资料或疑问…（⌘/Ctrl + Enter 发送）"
          rows={3}
          aria-label="对话输入"
          disabled={sending}
        />
        <div style={{ display: 'grid', gap: 6 }}>
          <button type="button" className="btn" onClick={submit} disabled={sending || !text.trim()}>
            发送
          </button>
          {sending && (
            <button type="button" className="btn btn-danger" onClick={onStop}>
              停止
            </button>
          )}
        </div>
      </div>
    </>
  );
}
