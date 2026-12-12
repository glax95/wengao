'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

type Recommendation = {
  id: string;
  title: string;
  why: string;
  angle: string;
  sourcesJson: { kind: string; id: string; label: string; confirmed: boolean }[];
  evidenceBaseJson: string[];
  evidenceGapsJson: string[];
  claimsJson: { text: string; kind: 'confirmed' | 'inferred' | 'hypothesis' }[];
  status: string;
  duplicateOf: string | null;
  savedTopicId: string | null;
};

/** P12.3 选题发现面板：真实来源可见、资料不足明说、保存才入库。 */
export function TopicDiscoveryPanel() {
  const router = useRouter();
  const [focus, setFocus] = useState('');
  const [audience, setAudience] = useState('');
  const [items, setItems] = useState<Recommendation[]>([]);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [runId, setRunId] = useState('');

  async function discover(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setNotice('');
    setItems([]);
    try {
      const res = await fetch('/api/topics/discover', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ focus, audience }),
      });
      const result = await readJsonSafe<{
        recommendations?: Recommendation[]; insufficient?: boolean; reason?: string; error?: string; runId?: string;
      }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setItems(result.data.recommendations ?? []);
      setRunId(result.data.runId ?? '');
      if (result.data.insufficient) setNotice(result.data.reason ?? '资料不足');
      else if (result.data.recommendations?.length === 0) setNotice('暂时没有可推荐的新选题，可以换个关注点再试。');
    } catch { setNotice('网络错误，请重试'); }
    finally { setLoading(false); }
  }

  async function act(id: string, action: 'save' | 'ignore') {
    setNotice('');
    const res = await fetch(`/api/topics/discover/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(action === 'save' ? {} : { action: 'ignore', feedback: '不感兴趣' }),
    });
    const result = await readJsonSafe<{ error?: string; topicId?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    if (action === 'save' && result.data.topicId) {
      setNotice('已保存为选题，可在选题库继续打磨。');
      setItems((prev) => prev.filter((i) => i.id !== id));
      router.refresh();
    } else {
      setNotice('已记下反馈，近期不会重复展示这条。');
      setItems((prev) => prev.filter((i) => i.id !== id));
    }
  }

  return (
    <section id="discover" className="card card-tight" style={{ padding: 16, display: 'grid', gap: 12 }} aria-labelledby="topic-discover-title">
      <div>
        <p className="eyebrow">DISCOVER / 从你的资料里发现</p>
        <h2 id="topic-discover-title" style={{ fontSize: 18, marginTop: 6 }}>帮我发现选题</h2>
        <p className="small muted" style={{ marginTop: 6 }}>
          只从你自己的思想资产、知识资料和已有作品里找；每条都带来源。资料不足会直接告诉你，不会编造。
        </p>
      </div>
      <form onSubmit={discover} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input className="input" placeholder="关注主题（可留空）" value={focus} onChange={(e) => setFocus(e.target.value)} maxLength={120} />
        <input className="input" placeholder="面向读者（可留空）" value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={120} />
        <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? '查找中…' : '发现选题'}</button>
      </form>
      {notice && <p className="small" role="status">{notice}</p>}
      {runId && <p className="tiny muted">本轮编号 {runId.slice(0, 8)}；相同条件重试不会重复生成。</p>}
      {items.map((item) => (
        <article key={item.id} style={{ borderTop: '1px solid var(--inst-line)', paddingTop: 10, display: 'grid', gap: 7 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <strong className="small">{item.title}</strong>
            {item.status === 'duplicate' && <span className="badge" style={{ fontSize: 10 }}>可能重复</span>}
          </div>
          <p className="small muted">{item.why}</p>
          {item.angle && <p className="small muted">切入角度：{item.angle}</p>}
          {item.sourcesJson.length > 0 && (
            <p className="tiny muted">来源：{item.sourcesJson.map((s) => `${s.kind}=${s.label}${s.confirmed ? '（你已确认）' : '（未确认）'}`).join('；')}</p>
          )}
          {item.evidenceBaseJson.length > 0 && <p className="tiny">已有依据：{item.evidenceBaseJson.join('；')}</p>}
          {item.evidenceGapsJson.length > 0 && <p className="tiny muted">待研究：{item.evidenceGapsJson.join('；')}</p>}
          {item.claimsJson.map((claim, i) => (
            <p key={i} className="tiny muted">[{claim.kind === 'confirmed' ? '你已确认' : claim.kind === 'inferred' ? '系统推断' : '待验证假设'}] {claim.text}</p>
          ))}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {item.status === 'saved' && item.savedTopicId
              ? <Link className="btn btn-quiet" href={`/topics/${item.savedTopicId}`}>查看已保存选题</Link>
              : <>
                  <button type="button" className="btn btn-quiet" onClick={() => void act(item.id, 'save')}>保存为选题</button>
                  <button type="button" className="btn btn-quiet" onClick={() => void act(item.id, 'ignore')}>不感兴趣</button>
                </>}
          </div>
        </article>
      ))}
    </section>
  );
}
