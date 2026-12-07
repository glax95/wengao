'use client';

import { useState, useTransition } from 'react';
import { saveInterviewAction } from '@/app/studio/actions';
import { followUpFor } from '@/lib/coach/engine';
import { countHan } from '@/lib/standard/gates';
import { TAG_LABELS, type QuestionItem } from '@/lib/coach/questions';

type Props = {
  projectId: string;
  questions: QuestionItem[];
};

/**
 * 访谈面板。
 *
 * 只有输入框，没有「参考回答」。答得短就追问一句，答得够长就放行。
 * 保存的是作者原话，不改写、不润色、不总结——这是素材，不是稿子。
 */
export function InterviewPanel({ projectId, questions }: Props) {
  // 把这一轮的问题冻结在首次渲染时：保存一条素材后服务端会刷新页面数据，
  // 如果跟着重算，三个问题会被换掉，另外两个还没写完的答案就白丢了。
  const [deck] = useState(questions);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  const setAnswer = (key: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [key]: value }));
    setDone((prev) => ({ ...prev, [key]: false }));
  };

  const submit = (question: QuestionItem, key: string) => {
    const answer = (answers[key] ?? '').trim();
    if (!answer) {
      setNotes((prev) => ({ ...prev, [key]: '先写一句，哪怕不完整。空白比写得差更贵。' }));
      return;
    }
    startTransition(async () => {
      const result = await saveInterviewAction({
        projectId,
        chapterId: null,
        tag: question.tag,
        question: question.text,
        answer,
      });
      if (result.ok) {
        setDone((prev) => ({ ...prev, [key]: true }));
        setNotes((prev) => ({ ...prev, [key]: '素材已收下。' }));
      } else {
        setNotes((prev) => ({ ...prev, [key]: result.message }));
      }
    });
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {deck.map((question, index) => {
        const key = `${index}-${question.tag}`;
        const value = answers[key] ?? '';
        const han = countHan(value);
        const followUp = value.trim() ? followUpFor(question, value) : null;
        return (
          <article className="card" key={key}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', marginBottom: 10 }}>
              <span className="badge">{TAG_LABELS[question.tag]}</span>
              <span className="mono tiny muted">问题 {String(index + 1).padStart(2, '0')}</span>
            </div>
            <p style={{ fontSize: 17, lineHeight: 1.75, fontWeight: 600 }}>
              {question.text}
            </p>
            <div className="field" style={{ marginTop: 14 }}>
              <textarea
                className="textarea"
                rows={6}
                value={value}
                onChange={(event) => setAnswer(key, event.target.value)}
                placeholder="用你自己的话写。写细节，不写总结；写你记得的，不写应该的。"
                maxLength={4000}
                aria-label={`回答：${question.text}`}
              />
              <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8 }}>
                <span className="mono tiny muted">{han} 字</span>
                {done[key] ? <span className="tiny jade">已入库</span> : null}
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => submit(question, key)}
                  disabled={pending}
                  style={{ marginLeft: 'auto' }}
                >
                  {pending ? '收下中…' : '记下这段素材'}
                </button>
              </div>
            </div>
            {notes[key] ? (
              <p className="hint" style={{ marginTop: 8 }}>
                {notes[key]}
              </p>
            ) : null}
            {followUp ? (
              <div className="coach-next" style={{ marginTop: 12 }}>
                <strong>再追一句：</strong>
                {followUp}
              </div>
            ) : null}
            {question.followUps.length > 0 ? (
              <details style={{ marginTop: 10 }}>
                <summary className="tiny muted" style={{ cursor: 'pointer' }}>
                  还有哪些可以补
                </summary>
                <ul
                  style={{
                    margin: '8px 0 0',
                    paddingLeft: 18,
                    fontSize: 12.5,
                    color: 'var(--inst-dim)',
                    lineHeight: 1.8,
                  }}
                >
                  {question.followUps.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
        );
      })}
    </div>
  );
}
