'use client';

import { useState } from 'react';
import type { WorkDetail, MetricView, ExperimentView } from '@/components/features/growth-view';
import { MetricsImport } from '@/components/features/MetricsImport';

const SOURCE_LABEL: Record<string, string> = { manual: '手动补录', file: '文件导入' };
const STATUS_LABEL: Record<string, string> = { planned: '计划', running: '进行中', done: '已完成' };

/** 单件作品详情：指标补录、AI 复盘、单变量实验。数据全部来自补录或模型，不编造。 */
export function WorkDetailPanel({ initial }: { initial: WorkDetail }) {
  const [detail, setDetail] = useState(initial);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [metric, setMetric] = useState({ platform: '', name: '', value: '' });
  const [exp, setExp] = useState({ hypothesis: '', variable: '' });

  async function refresh() {
    const res = await fetch(`/api/works/${detail.work.id}`, { cache: 'no-store' });
    if (res.ok) setDetail((await res.json()) as WorkDetail);
  }

  async function addMetric(e: React.FormEvent) {
    e.preventDefault();
    setNotice('');
    if (!metric.platform.trim() || !metric.name.trim() || !metric.value.trim()) {
      setNotice('平台、指标名、数值都要填');
      return;
    }
    const res = await fetch(`/api/works/${detail.work.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: metric.platform, metric: metric.name, value: metric.value, source: 'manual' }),
    });
    if (!res.ok) {
      setNotice(((await res.json()) as { error?: string }).error ?? '补录失败');
      return;
    }
    const data = (await res.json()) as { metric: MetricView };
    setDetail((prev) => ({ ...prev, metrics: [data.metric, ...prev.metrics] }));
    setMetric({ platform: '', name: '', value: '' });
    setNotice('已补录，来源标记为「手动补录」。');
  }

  async function retro() {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/works/${detail.work.id}/retrospective`, { method: 'POST' });
      const data = (await res.json()) as {
        retrospective?: string; degraded?: boolean; reason?: string | null;
        sunkCard?: boolean; saved?: boolean; error?: string;
      };
      if (!res.ok || typeof data.retrospective !== 'string') {
        setNotice(data.error ?? '复盘失败');
        return;
      }
      if (data.saved === false) {
        // 无数据：提示放 notice，不把「无法复盘」写成复盘正文
        setNotice(data.retrospective as string);
        return;
      }
      setDetail((prev) => ({ ...prev, work: { ...prev.work, retrospective: data.retrospective as string } }));
      setNotice(data.degraded
        ? `降级为数据摘要（${data.reason ?? '模型不可用'}），未生成 AI 分析。`
        : `已生成 AI 复盘${data.sunkCard ? '，结论已反向沉淀为素材卡' : ''}。`);
    } catch {
      setNotice('网络错误，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function addExperiment(e: React.FormEvent) {
    e.preventDefault();
    setNotice('');
    const res = await fetch(`/api/works/${detail.work.id}/experiments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(exp),
    });
    if (!res.ok) {
      setNotice(((await res.json()) as { error?: string }).error ?? '建立实验失败');
      return;
    }
    const data = (await res.json()) as { experiment: ExperimentView };
    setDetail((prev) => ({ ...prev, experiments: [data.experiment, ...prev.experiments] }));
    setExp({ hypothesis: '', variable: '' });
    setNotice('实验已建立。一次只测一个变量，结果请如实记录。');
  }

  async function finishExperiment(item: ExperimentView) {
    const result = window.prompt('记录这次实验的真实结果（没有数据可留空）：', item.result);
    if (result === null) return;
    const res = await fetch(`/api/works/${detail.work.id}/experiments`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ experimentId: item.id, status: 'done', result }),
    });
    if (res.ok) await refresh();
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="inst-panel" style={{ padding: 16 }}>
        <span className="inst-k">WORK / {detail.work.title}</span>
        <p className="tiny muted" style={{ marginTop: 8 }}>{detail.work.summary}</p>
        {notice && <p className="small" style={{ marginTop: 10, color: 'var(--inst-green)' }}>{notice}</p>}
      </div>

      {/* 指标补录 */}
      <div className="inst-panel" style={{ padding: 16 }}>
        <span className="inst-k">METRICS / 真实数据补录 {detail.metrics.length}</span>
        <form onSubmit={addMetric} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8, marginTop: 12 }}>
          <input className="input" placeholder="平台（如公众号）" value={metric.platform} onChange={(e) => setMetric({ ...metric, platform: e.target.value })} />
          <input className="input" placeholder="指标（如阅读量）" value={metric.name} onChange={(e) => setMetric({ ...metric, name: e.target.value })} />
          <input className="input" placeholder="数值" value={metric.value} onChange={(e) => setMetric({ ...metric, value: e.target.value })} />
          <button className="btn" type="submit">补录</button>
        </form>
        <p className="tiny muted" style={{ marginTop: 8 }}>
          只接受真实数字，来源标记为手动补录；不同平台口径不同，不做跨平台比较，不给综合分。
        </p>
        <MetricsImport workId={detail.work.id} onDone={refresh} onNotice={setNotice} />
        {detail.metrics.length > 0 && (
          <div style={{ marginTop: 10, display: 'grid', gap: 6 }}>
            {detail.metrics.slice(0, 12).map((m) => (
              <div key={m.id} className="tiny" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge">{m.platform}</span>
                <span>{m.metric} = {m.value}</span>
                <span className="muted">{SOURCE_LABEL[m.source] ?? m.source}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* AI 复盘 */}
      <div className="inst-panel" style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span className="inst-k">RETRO / AI 复盘</span>
          <button className="btn" onClick={retro} disabled={busy}>{busy ? '复盘中…' : '生成复盘'}</button>
        </div>
        {detail.work.retrospective ? (
          <p className="small" style={{ marginTop: 12, whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>{detail.work.retrospective}</p>
        ) : (
          <p className="tiny muted" style={{ marginTop: 10 }}>尚未复盘。没有补录数据时，工具会如实说明无法分析，不编造平台数字。</p>
        )}
      </div>

      {/* 增长实验 */}
      <div className="inst-panel" style={{ padding: 16 }}>
        <span className="inst-k">LAB / 增长实验（单变量）{detail.experiments.length}</span>
        <form onSubmit={addExperiment} style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          <input className="input" placeholder="假设：改什么会带来什么变化" value={exp.hypothesis} onChange={(e) => setExp({ ...exp, hypothesis: e.target.value })} />
          <input className="input" placeholder="本次唯一变量（如：标题）" value={exp.variable} onChange={(e) => setExp({ ...exp, variable: e.target.value })} />
          <button className="btn" type="submit" style={{ justifySelf: 'start' }}>建立实验</button>
        </form>
        {detail.experiments.length > 0 && (
          <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
            {detail.experiments.map((x) => (
              <div key={x.id} className="tiny" style={{ display: 'grid', gap: 4, borderTop: '1px solid var(--inst-line)', paddingTop: 8 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <span className="badge badge-warn">变量：{x.variable}</span>
                  <span className="muted">{STATUS_LABEL[x.status] ?? x.status}</span>
                </div>
                <span>{x.hypothesis}</span>
                {x.result && <span className="muted">结果：{x.result}</span>}
                {x.status !== 'done' && <button className="btn btn-quiet" style={{ justifySelf: 'start' }} onClick={() => finishExperiment(x)}>记录结果</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
