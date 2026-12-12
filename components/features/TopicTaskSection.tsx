'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';
import { CONTENT_FORMS, PURPOSES, CHANNEL_FAMILIES } from '@/lib/p11/taxonomy';

type DerivedTask = {
  id: string; title: string; contentForm: string; primaryPurpose: string;
  channelFamily: string; workflowStatus: string; confirmedFields: string[];
  projectId?: string | undefined;
};

/** P12.4 一题多作：复用 P11 的形态/目的/渠道，每次创建独立任务与快照。 */
export function TopicTaskSection({
  topicId,
  initialTasks,
  projects,
}: {
  topicId: string;
  initialTasks: DerivedTask[];
  projects: { id: string; title: string }[];
}) {
  const router = useRouter();
  const [tasks, setTasks] = useState(initialTasks);
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [form, setForm] = useState('long_form');
  const [purpose, setPurpose] = useState('share');
  const [channel, setChannel] = useState('general');
  const [valuePromise, setValuePromise] = useState('');
  const [callToAction, setCallToAction] = useState('');
  const [notice, setNotice] = useState('');

  async function createTask(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    if (!projectId) { setNotice('请先创建一个项目，再从中派生写作任务。'); return; }
    try {
      const res = await fetch(`/api/topics/${topicId}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId, title, contentForm: form, primaryPurpose: purpose, channelFamily: channel,
          valuePromise, callToAction,
        }),
      });
      const result = await readJsonSafe<{ output?: { id: string; title: string }; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      if (result.data.output) {
        setTasks((prev) => [...prev, {
          id: result.data.output!.id,
          title: result.data.output!.title,
          contentForm: form, primaryPurpose: purpose, channelFamily: channel,
          workflowStatus: 'draft', confirmedFields: [], projectId,
        }]);
      }
      setTitle('');
      setNotice('已创建独立写作任务；选题原文与确认态已冻结进来源快照。');
      router.refresh();
    } catch { setNotice('网络错误，请重试'); }
  }

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
      <p className="eyebrow">TASKS / 一个选题，多种作品</p>
      <p className="small muted">任务配置完全复用 P11 的内容形态、目的与渠道；创建后独立拥有正文、版本与实验。</p>
      {tasks.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
          {tasks.map((task) => (
            <li key={task.id} className="small">
              <Link href={`/studio/${task.projectId ?? ''}/outputs`}>{task.title}</Link>
              <span className="tiny muted"> · {task.contentForm} / {task.primaryPurpose} / {task.channelFamily}</span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={createTask} style={{ display: 'grid', gap: 8 }}>
        <label className="field">归属项目
          <select className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.length === 0 && <option value="">暂无项目</option>}
            {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <label className="field">任务标题<input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} placeholder="例如：把它写成公众号长文" /></label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 8 }}>
          <label className="field">内容形态<select className="input" value={form} onChange={(e) => setForm(e.target.value)}>{CONTENT_FORMS.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
          <label className="field">主要目的<select className="input" value={purpose} onChange={(e) => setPurpose(e.target.value)}>{PURPOSES.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
          <label className="field">渠道族<select className="input" value={channel} onChange={(e) => setChannel(e.target.value)}>{CHANNEL_FAMILIES.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
        </div>
        {purpose === 'convert' && (<>
          <label className="field">价值承诺<input className="input" value={valuePromise} onChange={(e) => setValuePromise(e.target.value)} required maxLength={1000} placeholder="读者按你说的做，能得到什么" /></label>
          <label className="field">行动路径 CTA<input className="input" value={callToAction} onChange={(e) => setCallToAction(e.target.value)} required maxLength={1000} placeholder="希望他们下一步做什么" /></label>
        </>)}
        <button type="submit" className="btn btn-quiet">从这个选题创建任务</button>
      </form>
      {notice && <p className="small" role="status">{notice}</p>}
    </section>
  );
}
