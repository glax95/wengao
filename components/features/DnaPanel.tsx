'use client';

import { useState } from 'react';
import { DNA_DIM_ORDER, type DnaProfileView } from '@/components/features/growth-view';

/**
 * 写作 DNA 面板：五维读数 + 每维证据。
 * 明确标注「特征显著度，不是水平分」，不聚合总分；样本不足时如实显示证据里的说明。
 */
export function DnaPanel({
  projectId,
  initialProfile,
}: {
  projectId: string;
  initialProfile: DnaProfileView;
}) {
  const [profile, setProfile] = useState(initialProfile);
  const [busy, setBusy] = useState(false);
  // 成功与失败分状态：错误用珊瑚色强调，成功用常规正文色，不能一律当错误处理。
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);

  async function recompute() {
    setBusy(true);
    setNotice('');
    setNoticeError(false);
    try {
      const res = await fetch('/api/dna', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId }),
      });
      const data = (await res.json()) as { profile?: DnaProfileView; error?: string };
      if (!res.ok || !data.profile) {
        setNotice(data.error ?? '重算失败');
        setNoticeError(true);
        return;
      }
      setProfile(data.profile);
      setNotice('已按这本书的作者正文与观点重算画像。');
    } catch {
      setNotice('网络错误，请重试');
      setNoticeError(true);
    } finally {
      setBusy(false);
    }
  }

  // 有真实统计的证据即算已生成；某维读数为 0 但证据是可数事实时不算「无样本」。
  const hasData = DNA_DIM_ORDER.some((dim) => {
    const ev = profile.evidence[dim] ?? '';
    return ev.length > 0 && !ev.includes('样本不足') && !ev.includes('尚未生成');
  });

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="inst-panel" style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <span className="inst-k">DNA / 五维画像</span>
            <p className="tiny muted" style={{ marginTop: 6, lineHeight: 1.7 }}>
              读数是「该特征的显著度」，从你写下的真实文本统计，不是水平分，也没有总分。
            </p>
          </div>
          <button className="btn" onClick={recompute} disabled={busy}>
            {busy ? '统计中…' : '按这本书重算'}
          </button>
        </div>
        {notice && (
          <p
            className="small"
            style={{ marginTop: 10, color: noticeError ? 'var(--inst-coral)' : undefined }}
          >
            {notice}
          </p>
        )}
        <p className="tiny muted" style={{ marginTop: 8 }}>
          画像按作者保存，跨全书累计；只统计你本人写的正文与观点——AI 草稿和外部资料不进画像。
        </p>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
        {DNA_DIM_ORDER.map((dim) => {
          const score = profile.dimensions[dim] ?? 0;
          const evidence = profile.evidence[dim] ?? '尚未生成。';
          return (
            <div className="inst-panel" key={dim} style={{ padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <strong className="display-sm" style={{ fontSize: 16 }}>{dim}</strong>
                <span className="inst-k">{String(score).padStart(2, '0')}</span>
              </div>
              <div
                aria-hidden
                style={{
                  height: 4,
                  marginTop: 10,
                  background: 'var(--inst-line)',
                  borderRadius: 2,
                  overflow: 'hidden',
                }}
              >
                <div style={{ width: `${Math.min(100, Math.max(0, score))}%`, height: '100%', background: 'var(--inst-green)' }} />
              </div>
              <p className="tiny muted" style={{ marginTop: 10, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>
                {evidence}
              </p>
            </div>
          );
        })}
      </div>

      {!hasData && (
        <p className="small muted" style={{ lineHeight: 1.8 }}>
          还没有足够样本生成画像。先在项目里写下正文，再点「按这本书重算」——我不会拿模板句子冒充你的风格。
        </p>
      )}
    </div>
  );
}
