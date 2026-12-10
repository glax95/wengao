'use client';

import { useMemo, useState } from 'react';
import { MODEL_FAMILIES, MODEL_TYPES, checkFrameworkName, modelTypeById } from '@/lib/standard/taxonomy';

export type ProjectFormValues = {
  title: string;
  premise: string;
  reader: string;
  promise: string;
  modelType: string;
  frameworkName: string;
  frameworkParts: string[];
  boundary: string;
};

/**
 * 立项表单。
 *
 * 只在「填得对不对」上给即时反馈（框架名字数、部件数量），不替作者想内容。
 * 框架名与模型类型是全书的地基，所以这两项在现场就把标准说清楚。
 */
export function ProjectForm({
  action,
  initial,
  submitLabel,
  returnTo,
}: {
  action: (formData: FormData) => void | Promise<void>;
  initial?: Partial<ProjectFormValues>;
  submitLabel: string;
  returnTo?: string | undefined;
}) {
  const [modelType, setModelType] = useState(initial?.modelType ?? '');
  const [frameworkName, setFrameworkName] = useState(initial?.frameworkName ?? '');
  const [parts, setParts] = useState<string[]>(
    initial?.frameworkParts?.length ? initial.frameworkParts : ['', '', '', '', ''],
  );

  const nameCheck = useMemo(() => checkFrameworkName(frameworkName), [frameworkName]);
  const selected = modelType ? modelTypeById(modelType) : undefined;
  const filledParts = parts.filter((p) => p.trim()).length;

  return (
    <form action={action} style={{ display: 'grid', gap: 26 }}>
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
      <div className="field">
        <label className="label" htmlFor="title">
          书名
          <span className="label-note">先用工作名，之后能改</span>
        </label>
        <input
          id="title"
          name="title"
          className="input"
          defaultValue={initial?.title ?? ''}
          placeholder="例如：把复盘开成一次学习"
          maxLength={60}
          required
        />
      </div>

      <div className="field">
        <label className="label" htmlFor="premise">
          命题
          <span className="label-note">这本书只解决哪一个问题</span>
        </label>
        <textarea
          id="premise"
          name="premise"
          className="textarea"
          defaultValue={initial?.premise ?? ''}
          placeholder="一句话。写成一个能被反驳的判断，不写「关于……的思考」。"
          maxLength={200}
          rows={2}
        />
      </div>

      <div className="form-grid-2">
        <div className="field">
          <label className="label" htmlFor="reader">
            读者
            <span className="label-note">具体的人，不是人群</span>
          </label>
          <textarea
            id="reader"
            name="reader"
            className="textarea"
            defaultValue={initial?.reader ?? ''}
            placeholder="他的处境、他试过什么、他卡在哪一步。"
            maxLength={400}
            rows={4}
          />
        </div>
        <div className="field">
          <label className="label" htmlFor="promise">
            承诺
            <span className="label-note">读完当天能做成哪件事</span>
          </label>
          <textarea
            id="promise"
            name="promise"
            className="textarea"
            defaultValue={initial?.promise ?? ''}
            placeholder="一个具体动作，带判断标准。不写「提升认知」。"
            maxLength={400}
            rows={4}
          />
        </div>
      </div>

      <div className="field">
        <label className="label" htmlFor="modelType">
          模型类型
          <span className="label-note">六族十五类里选一个主类，全书只用一个</span>
        </label>
        <select
          id="modelType"
          name="modelType"
          className="select"
          value={modelType}
          onChange={(event) => setModelType(event.target.value)}
        >
          <option value="">先选一类（可以之后再定）</option>
          {MODEL_FAMILIES.map((family) => (
            <optgroup key={family.id} label={`${family.name} · ${family.idea}`}>
              {MODEL_TYPES.filter((t) => t.family === family.id).map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name} —— {type.readerQuestion}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {selected ? (
          <div
            className="card card-tight"
            style={{ marginTop: 8, background: 'var(--inst-panel-2)' }}
          >
            <p className="small" style={{ color: 'var(--inst-dim)' }}>
              {selected.definition}
            </p>
            <p className="tiny muted" style={{ marginTop: 6 }}>
              提炼模板：{selected.template}
            </p>
            <p className="tiny" style={{ marginTop: 6, color: 'var(--inst-coral)' }}>
              边界：{selected.boundary}
            </p>
          </div>
        ) : (
          <p className="hint">选错类型不会写不出来，但会让每一章都歪。它决定的是结构，不是文风。</p>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor="frameworkName">
          框架名
          <span className="label-note">3–5 字，有名词感；不叫「方法论」「体系」</span>
        </label>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <input
            id="frameworkName"
            name="frameworkName"
            className="input"
            value={frameworkName}
            onChange={(event) => setFrameworkName(event.target.value)}
            placeholder="例如：复盘四问"
            maxLength={12}
            style={{ maxWidth: 260 }}
          />
          <span
            className="counter"
            data-state={frameworkName ? (nameCheck.ok ? 'good' : 'bad') : undefined}
          >
            {frameworkName ? nameCheck.message : '还没起名'}
          </span>
        </div>
        <p className="hint">
          第 1 章必须原样写一句：这本书反复只用「{frameworkName || '框架名'}」框架：……
        </p>
      </div>

      <div className="field">
        <span className="label">
          框架部件
          <span className="label-note">3–5 个，每个都要能被复述</span>
        </span>
        <div className="parts-grid">
          {parts.map((value, index) => (
            <input
              key={index}
              name={`part${index + 1}`}
              className="input"
              value={value}
              onChange={(event) => {
                const next = parts.slice();
                next[index] = event.target.value;
                setParts(next);
              }}
              placeholder={`部件 ${index + 1}`}
              maxLength={24}
              aria-label={`框架部件 ${index + 1}`}
            />
          ))}
        </div>
        <span className="counter" data-state={filledParts >= 3 ? 'good' : undefined}>
          已填 {filledParts} / 5，至少 3 个
        </span>
      </div>

      <div className="field">
        <label className="label" htmlFor="boundary">
          边界
          <span className="label-note">这套方法什么时候不成立</span>
        </label>
        <textarea
          id="boundary"
          name="boundary"
          className="textarea"
          defaultValue={initial?.boundary ?? ''}
          placeholder="写清失效条件、不适用的人。没有边界的模型，读者不敢用。"
          maxLength={600}
          rows={3}
        />
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button type="submit" className="btn btn-primary btn-lg">
          {submitLabel}
        </button>
        <span className="hint">没填完也能存，工作台会一直提醒缺哪几项。</span>
      </div>
    </form>
  );
}
