'use client';

import { useState } from 'react';
import { createProjectAction } from '@/app/studio/actions';

const OPENINGS = [
  '我有一个想法，想把它讲清楚。',
  '我有一段经历，想整理成文章。',
  '我有一个主题，还不知道怎么展开。',
];

/**
 * UX-2 自然语言开场表单：三个低门槛入口 + 一句话输入框。
 * 只收作者原话（opening），工作名由服务端从这句话派生；提交后落工作台。
 * 原话原样入库，不摘要不改写（三条不变纪律之一）。
 */
export function OpeningForm() {
  const [opening, setOpening] = useState('');

  return (
    <section className="card" style={{ padding: 22 }}>
      <form action={createProjectAction} style={{ display: 'grid', gap: 16 }}>
        <input type="hidden" name="title" value="" />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {OPENINGS.map((text) => (
            <button
              key={text}
              type="button"
              className="btn btn-quiet"
              onClick={() => setOpening(text)}
              style={{ padding: '6px 12px', fontSize: 13 }}
            >
              {text}
            </button>
          ))}
        </div>
        <div className="field">
          <label className="label" htmlFor="opening">
            你想写什么
            <span className="label-note">想到什么写什么，不用想清楚</span>
          </label>
          <textarea
            id="opening"
            name="opening"
            className="textarea"
            value={opening}
            onChange={(e) => setOpening(e.target.value)}
            placeholder="例如：我想写写那次复盘为什么没变成学习，明明大家都做了记录……"
            maxLength={2000}
            rows={4}
            required
            autoFocus
            aria-label="你想写什么"
          />
          <span className="counter">{opening.length} / 2000</span>
        </div>
        <div>
          <button type="submit" className="btn btn-primary btn-lg" disabled={!opening.trim()}>
            开始 →
          </button>
        </div>
      </form>
    </section>
  );
}
