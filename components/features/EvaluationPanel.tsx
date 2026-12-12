'use client';

import { useCallback, useEffect, useState } from 'react';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

/**
 * P11.5 评价面板：四层准则逐项判定 + 配对盲评记录。
 * 纪律：只逐项记 verdict 与证据，界面不出现总分/平均分/完成度；模型评价只标 AI，
 * 平台数据必须人工录入并附来源；盲评样本不足时直接标「样本不足，仅参考」。
 */

type Criterion = { key: string; label: string; description: string; evidenceRequired: boolean };
type Rubric = { id: string; level: string; rubricKey: string; version: number; criteria: Criterion[] };
type Result = {
  id: string; level: string; criterionKey: string; criterionLabel: string;
  source: string; verdict: string; resultText: string; evidenceRefs: string[]; createdAt: string;
};
type Group = { pairedGroupId: string; pairCount: number; reviewCount: number; sufficient: boolean; note: string };

const LEVEL_LABELS: Record<string, string> = { universal: '通用层', form: '形态层', purpose: '目的层', channel: '渠道层' };
const SOURCES = [
  { id: 'author', label: '作者自评' },
  { id: 'reader', label: '读者反馈' },
  { id: 'platform', label: '平台数据（人工录入）' },
];
const VERDICTS = [
  { id: 'pass', label: '达标' },
  { id: 'fail', label: '未达标' },
  { id: 'warn', label: '需注意' },
  { id: 'not_applicable', label: '不适用' },
];
const SOURCE_LABELS: Record<string, string> = Object.fromEntries(SOURCES.map((s) => [s.id, s.label]));
const VERDICT_LABELS: Record<string, string> = Object.fromEntries(VERDICTS.map((v) => [v.id, v.label]));

export function EvaluationPanel({ projectId, outputs }: {
  projectId: string;
  outputs: Array<{ id: string; title: string; form: string }>;
}) {
  const [outputId, setOutputId] = useState(outputs[0]?.id ?? '');
  const [rubrics, setRubrics] = useState<Rubric[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [source, setSource] = useState('author');
  const [alias, setAlias] = useState('');
  const [drafts, setDrafts] = useState<Record<string, { verdict: string; evidence: string }>>({});
  const [blind, setBlind] = useState({ groupId: '', score: '4', alias: '' });
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ projectId, ...(outputId ? { outputId } : {}) });
      const res = await fetch(`/api/evaluation?${query.toString()}`);
      const result = await readJsonSafe<{ rubrics: Rubric[]; results: Result[]; blindGroups: Group[] }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      setRubrics(result.data.rubrics ?? []);
      setResults(result.data.results ?? []);
      setGroups(result.data.blindGroups ?? []);
    } catch { setNotice('网络中断，读取评价准则失败'); }
  }, [projectId, outputId]);

  useEffect(() => { void load(); }, [load]);

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/evaluation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await readJsonSafe<{ message?: string; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      setNotice(result.data.error ?? result.data.message ?? '已处理');
      await load();
    } catch {
      setNotice('网络中断，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const record = async (rubric: Rubric, criterion: Criterion) => {
    const draft = drafts[`${rubric.id}:${criterion.key}`] ?? { verdict: 'pass', evidence: '' };
    const evidence = draft.evidence.trim();
    const prefix = source === 'reader' && alias.trim() ? [`读者：${alias.trim()}`] : [];
    await post({
      action: 'record', projectId, outputId, rubricId: rubric.id, criterionKey: criterion.key,
      source, verdict: draft.verdict, resultText: evidence,
      evidenceRefs: [...prefix, ...(evidence ? [evidence] : [])].slice(0, 20),
    });
  };

  const saveBlind = async () => {
    const score = Number(blind.score);
    if (!blind.groupId || Number.isNaN(score)) { setNotice('盲评需要配对组与分数'); return; }
    const blindSource = source === 'platform' ? 'platform' : source === 'reader' ? 'reader' : 'author';
    await post({
      action: 'blind', projectId, outputId, pairedGroupId: blind.groupId,
      reviewerAlias: blind.alias.trim() || '匿名读者', source: blindSource,
      scores: { overall: score }, notes: '面板录入',
    });
  };

  const byLevel: Array<[string, Rubric[]]> = [];
  for (const rubric of rubrics) {
    const bucket = byLevel.find(([level]) => level === rubric.level);
    if (bucket) bucket[1].push(rubric);
    else byLevel.push([rubric.level, [rubric]]);
  }

  if (outputs.length === 0) {
    return (
      <section className="card card-tight" style={{ padding: 16 }}>
        <p className="tiny muted">还没有写作输出。先建一个输出，再按准则逐项评。</p>
      </section>
    );
  }

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 12 }}>
      <header>
        <span className="inst-k">EVALUATION / 逐项评价</span>
        <p className="tiny muted" style={{ marginTop: 4, lineHeight: 1.7 }}>
          只逐项判「达标 / 未达标 / 需注意 / 不适用」并写证据；这里不出现总分、平均分或完成度。
          模型评价只能标 AI，平台数据必须你手工录入并附来源。
        </p>
      </header>
      {notice && <p className="small" role="status">{notice}</p>}
      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <label className="field">
          评价对象
          <select className="input" value={outputId} onChange={(e) => setOutputId(e.target.value)}>
            {outputs.map((o) => <option key={o.id} value={o.id}>{o.title || o.form}</option>)}
          </select>
        </label>
        <label className="field">
          评价来源
          <select className="input" value={source} onChange={(e) => setSource(e.target.value)}>
            {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
        <label className="field">
          读者别名（读者反馈时填）
          <input className="input" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="例如：老同学小周" />
        </label>
      </div>
      {byLevel.map(([level, list]) => (
        <div key={level} style={{ display: 'grid', gap: 8 }}>
          <span className="badge" style={{ justifySelf: 'start', fontSize: 10 }}>{LEVEL_LABELS[level] ?? level}</span>
          {list.map((rubric) => rubric.criteria.map((criterion) => {
            const key = `${rubric.id}:${criterion.key}`;
            const draft = drafts[key] ?? { verdict: 'pass', evidence: '' };
            return (
              <div key={key} className="card card-tight" style={{ padding: 10, display: 'grid', gap: 6 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <strong className="small">{criterion.label}</strong>
                  <span className="tiny muted">{criterion.description}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <select className="input" aria-label={`${criterion.label}判定`} value={draft.verdict}
                    onChange={(e) => setDrafts({ ...drafts, [key]: { ...draft, verdict: e.target.value } })}
                    style={{ flex: '0 1 120px' }}>
                    {VERDICTS.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                  <input className="input" aria-label={`${criterion.label}证据`} placeholder="证据：原文定位 / 数据来源"
                    value={draft.evidence}
                    onChange={(e) => setDrafts({ ...drafts, [key]: { ...draft, evidence: e.target.value } })}
                    style={{ flex: '1 1 200px' }} />
                  <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void record(rubric, criterion)}>
                    记这一项
                  </button>
                </div>
              </div>
            );
          }))}
        </div>
      ))}
      <ul className="list" style={{ display: 'grid', gap: 6 }}>
        {results.length === 0 && <li className="tiny muted">还没有评价记录。</li>}
        {results.slice(-12).reverse().map((r) => (
          <li key={r.id} className="small" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
            <span className="badge" style={{ fontSize: 10 }}>{LEVEL_LABELS[r.level] ?? r.level}</span>
            <strong>{r.criterionLabel}</strong>
            <span className="tiny muted">{VERDICT_LABELS[r.verdict] ?? r.verdict} · {SOURCE_LABELS[r.source] ?? r.source}</span>
            {r.evidenceRefs.length > 0 && <span className="tiny muted">{r.evidenceRefs.join('；')}</span>}
          </li>
        ))}
      </ul>
      <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--inst-line)', paddingTop: 10 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
          <strong className="small">配对盲评</strong>
          <button type="button" className="btn btn-quiet" onClick={() => setBlind({ ...blind, groupId: crypto.randomUUID() })}>
            新建配对组
          </button>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <input className="input" placeholder="配对组 id" value={blind.groupId}
            onChange={(e) => setBlind({ ...blind, groupId: e.target.value })} style={{ flex: '1 1 240px' }} />
          <input className="input" placeholder="评委别名" value={blind.alias}
            onChange={(e) => setBlind({ ...blind, alias: e.target.value })} style={{ flex: '0 1 140px' }} />
          <input className="input" type="number" min="1" max="5" step="0.5" aria-label="盲评分数" value={blind.score}
            onChange={(e) => setBlind({ ...blind, score: e.target.value })} style={{ flex: '0 1 90px' }} />
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void saveBlind()}>记一份盲评</button>
        </div>
        <ul className="list" style={{ display: 'grid', gap: 4 }}>
          {groups.length === 0 && <li className="tiny muted">还没有配对盲评。少于 3 对只作参考。</li>}
          {groups.map((g) => (
            <li key={g.pairedGroupId} className="tiny muted">
              {g.pairedGroupId.slice(0, 8)} · {g.reviewCount} 份记录 / {g.pairCount} 对样本 · {g.note}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
