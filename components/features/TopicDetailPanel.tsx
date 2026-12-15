'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';
import { topicStatusLabel } from '@/lib/p12/topic-status';
import { TopicTaskSection } from '@/components/features/TopicTaskSection';
import { TopicInterviewSection } from '@/components/features/TopicInterviewSection';

type TopicDetail = {
  id: string;
  rawInput: string;
  title: string;
  summary: string;
  coreQuestion: string;
  coreAngle: string;
  intendedAudience: string;
  valueProposition: string;
  status: string;
  sourceType: string;
  suggestedContentForms: string[];
  suggestedChannels: string[];
  evidenceGaps: string[];
  ownerConfirmedFields: string[];
  createdAt: string;
};

type Field = 'title' | 'summary' | 'coreQuestion' | 'coreAngle' | 'intendedAudience' | 'valueProposition';

const FIELDS: { key: Field; label: string; rows: number }[] = [
  { key: 'title', label: '建议标题', rows: 1 },
  { key: 'coreQuestion', label: '核心问题', rows: 2 },
  { key: 'coreAngle', label: '独特角度', rows: 2 },
  { key: 'intendedAudience', label: '目标读者', rows: 2 },
  { key: 'valueProposition', label: '预期价值', rows: 2 },
  { key: 'summary', label: '选题摘要', rows: 3 },
];

/** P12.1 选题详情：原文置顶不可编辑，结构化字段逐步补全并显式确认。 */
type DerivedTask = {
  id: string; title: string; contentForm: string; primaryPurpose: string; channelFamily: string;
  workflowStatus: string; confirmedFields: string[]; projectId?: string | undefined;
};

export function TopicDetailPanel({
  topic,
  possibleDuplicates,
  projects,
  tasks,
  projectId,
}: {
  topic: TopicDetail;
  possibleDuplicates: { id: string; title: string; rawInput: string }[];
  projects: { id: string; title: string }[];
  tasks: DerivedTask[];
  projectId: string;
}) {
  const router = useRouter();
  const [values, setValues] = useState<Record<Field, string>>({
    title: topic.title,
    summary: topic.summary,
    coreQuestion: topic.coreQuestion,
    coreAngle: topic.coreAngle,
    intendedAudience: topic.intendedAudience,
    valueProposition: topic.valueProposition,
  });
  const [notice, setNotice] = useState('');
  const [coaching, setCoaching] = useState(false);
  const [proposal, setProposal] = useState<{
    proposedTitle: string; coreQuestion: string; strengths: string[]; uncertainties: string[];
    keyQuestions: string[]; appliedRuleRefs: { ruleId: string; version: string; stage: string }[];
  } | null>(null);
  const [proposalNote, setProposalNote] = useState('');

  async function coach() {
    setCoaching(true);
    setNotice('');
    setProposal(null);
    try {
      const res = await fetch(`/api/topics/${topic.id}/coach`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const result = await readJsonSafe<{
        proposal?: typeof proposal; note?: string; error?: string;
      }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setProposal(result.data.proposal ?? null);
      setProposalNote(result.data.note ?? '');
    } catch { setNotice('网络错误，请重试'); }
    finally { setCoaching(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    const res = await fetch(`/api/topics/${topic.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...values, confirmFields: Object.keys(values) }),
    });
    const result = await readJsonSafe<{ error?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    setNotice('已保存。原始想法没有改动。');
    router.refresh();
  }

  async function remove() {
    const answer = window.prompt('删除选题请输入 DELETE（不会删除已创建的作品与思想资产）：');
    if (answer !== 'DELETE') return;
    const res = await fetch(`/api/topics/${topic.id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: 'DELETE' }),
    });
    const result = await readJsonSafe<{ error?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    window.location.href = '/topics';
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <section className="card card-tight" style={{ padding: 16, borderLeft: '3px solid var(--inst-green)' }}>
        <p className="eyebrow">ORIGINAL / 作者原话</p>
        <p style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>{topic.rawInput}</p>
        <p className="tiny muted" style={{ marginTop: 10 }}>
          来源：{topic.sourceType} · {topicStatusLabel(topic.status)} · 创建于 {topic.createdAt.slice(0, 10)}。这段原文不会被 AI 改写。
        </p>
      </section>

      {possibleDuplicates.length > 0 && (
        <section className="card card-tight" style={{ padding: 16 }}>
          <p className="eyebrow">可能重复 / 仅供提示</p>
          <p className="small muted" style={{ marginTop: 6 }}>系统只做字面提示，不会自动合并或删除；由你判断是否同一选题。</p>
          {possibleDuplicates.map((d) => (
            <p key={d.id} className="small" style={{ marginTop: 6 }}>
              <Link href={`/topics/${d.id}`}>{d.title || d.rawInput.slice(0, 50)}</Link>
            </p>
          ))}
        </section>
      )}

      <form onSubmit={save} className="card card-tight" style={{ padding: 16, display: 'grid', gap: 12 }}>
        <p className="eyebrow">STRUCTURE / 逐步补全（都可留空）</p>
        {FIELDS.map((field) => (
          <label className="field" key={field.key}>
            {field.label}
            <textarea
              className="textarea"
              rows={field.rows}
              value={values[field.key]}
              onChange={(e) => setValues((p) => ({ ...p, [field.key]: e.target.value }))}
              maxLength={4000}
            />
          </label>
        ))}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="submit" className="btn btn-primary">保存选题信息</button>
          <button type="button" className="btn btn-quiet" onClick={() => void remove()}>删除选题</button>
          <span className="tiny muted">当前已确认字段：{topic.ownerConfirmedFields.length} 个</span>
        </div>
        {notice && <p className="small" role="status">{notice}</p>}
      </form>

      <TopicInterviewSection
        topicId={topic.id}
        projectId={projectId}
        title={topic.title}
        evidenceGaps={topic.evidenceGaps}
      />

      <TopicTaskSection topicId={topic.id} initialTasks={tasks} projects={projects} />

      <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">COACH / 选题打磨</p>
        <p className="small muted">按现有规则检查问题意识、证据基础与延展空间。当前为规则驱动的确定性整理，不调模型、不编造来源；模型接入后会明确标注。</p>
        <button type="button" className="btn btn-quiet" onClick={() => void coach()} disabled={coaching}>
          {coaching ? '整理中…' : '按规则整理选题'}
        </button>
        {proposalNote && <p className="tiny muted">{proposalNote}</p>}
        {proposal && (
          <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--inst-line)', paddingTop: 10 }}>
            <p className="small"><strong>建议标题：</strong>{proposal.proposedTitle}</p>
            {proposal.coreQuestion && <p className="small"><strong>核心问题：</strong>{proposal.coreQuestion}</p>}
            {proposal.strengths.length > 0 && <p className="small"><strong>已具备：</strong>{proposal.strengths.join('；')}</p>}
            {proposal.uncertainties.length > 0 && <p className="small"><strong>缺口：</strong>{proposal.uncertainties.join('；')}</p>}
            {proposal.keyQuestions.length > 0 && (
              <div className="small"><strong>建议追问：</strong>
                <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>{proposal.keyQuestions.map((q) => <li key={q}>{q}</li>)}</ol>
              </div>
            )}
            {proposal.appliedRuleRefs.length > 0 && (
              <p className="tiny muted">当次规则：{proposal.appliedRuleRefs.map((r) => `${r.ruleId}@${r.version}`).join('、')}</p>
            )}
            <p className="tiny muted">以上只是建议，不会自动改你的原文或选题卡；要把建议写回上面字段，请手动修改后保存。</p>
          </div>
        )}
      </section>
    </div>
  );
}
