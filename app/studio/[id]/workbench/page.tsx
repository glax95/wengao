import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { ensureProjectRevision } from '@/lib/repo/conversation';
import { availableAgents } from '@/lib/agent/roles';
import { AGENT_ROLE_LABELS, type DriveLevel } from '@/lib/agent/types';
import { DRIVE_LEVELS } from '@/lib/agent/types';
import { DriveControl } from '@/components/features/DriveControl';

type Props = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: '工作台' };

export default async function WorkbenchPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();
  const revision = await ensureProjectRevision(ownerId, id);
  const level: DriveLevel = DRIVE_LEVELS.includes(revision.driveLevel as DriveLevel)
    ? (revision.driveLevel as DriveLevel)
    : 'L3';
  const agents = availableAgents(level);

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 16 }}>
      <div className="inst-section-head">
        <span className="inst-k">WORKBENCH / AI 原生思想写作工作台</span>
        <h2 className="display-sm" style={{ fontSize: 22 }}>先把想法说出来，再决定谁来接手。</h2>
      </div>

      <DriveControl projectId={id} level={level} />

      <div className="inst-panel" style={{ padding: '14px 16px' }}>
        <span className="inst-k">AGENTS ON DUTY / 当前等级可介入的角色</span>
        {agents.length === 0 ? (
          <p className="small muted" style={{ marginTop: 10 }}>
            L0 纯手动：没有 Agent 介入，工具只做门禁与归档。调高驾驶等级即可启用角色。
          </p>
        ) : (
          <ul style={{ marginTop: 10, display: 'grid', gap: 8, paddingLeft: 18 }}>
            {agents.map((agent) => (
              <li key={agent.role} className="small">
                <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--inst-green)' }}>
                  {AGENT_ROLE_LABELS[agent.role]}
                </strong>
                <span className="muted" style={{ marginLeft: 10 }}>{agent.duty}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="small muted">
        当前为 P0 地基：驾驶等级与角色编排已就位，主对话空间与素材流将在下一阶段接入。
        想继续用原有流程，可到 <Link href={`/studio/${id}`}>概览</Link>。
      </p>
    </section>
  );
}
