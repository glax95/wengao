'use client';

import { VoiceInputButton } from '@/components/features/Speech';

/**
 * 群聊输入区（受控组件）：快捷提示 + 文本框 + 发送/停止。
 *
 * UX-7.1：text 由上层 ChatWorkspace 持有，这样发送失败时输入内容不会因本地清空而丢失；
 * 本组件只负责呈现与把编辑交给上层。停止按钮在 sending 时始终可点，用于中止生成。
 */
export function ChatComposer({
  text,
  sending,
  onChange,
  onSend,
  onStop,
}: {
  text: string;
  sending: boolean;
  onChange: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const prompts = ['我想到一个观点：', '帮我搭个框架', '按素材起草一段', '审查一下问题'];

  function submit() {
    if (!text.trim() || sending) return;
    onSend();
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
            onClick={() => onChange(prompt)}
            style={{ padding: '3px 10px', fontSize: 12 }}
          >
            {prompt}
          </button>
        ))}
        <VoiceInputButton onTranscript={(spoken) => onChange(text ? `${text} ${spoken}` : spoken)} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <textarea
          className="textarea"
          value={text}
          onChange={(e) => onChange(e.target.value)}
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
