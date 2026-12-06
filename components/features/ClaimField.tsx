'use client';

import { useState } from 'react';
import { countHan } from '@/lib/standard/gates';

/**
 * 本章要点输入框。
 * 只做一件事：把「30–60 字」这条红线当场量出来，不提示该写什么。
 */
export function ClaimField({
  name,
  defaultValue,
  id,
}: {
  name: string;
  defaultValue: string;
  id?: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const han = countHan(value);
  const state = value.length === 0 ? undefined : han >= 30 && han <= 60 ? 'good' : 'bad';

  return (
    <div className="field">
      <textarea
        id={id}
        name={name}
        className="textarea"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="一句话，30–60 字。写成一个能被反驳的判断。"
        maxLength={300}
        rows={2}
        style={{ fontFamily: 'var(--font-serif)', fontSize: 15, minHeight: 70 }}
      />
      <span className="counter" data-state={state}>
        {han} 字 {value.length > 0 && (han < 30 || han > 60) ? '· 需 30–60' : ''}
      </span>
    </div>
  );
}
