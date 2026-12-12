import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { resolvedProfileSnapshots, writingOutputs } from '@/lib/db/schema';
import {
  buildResolvedProfileSnapshot,
  type ResolvedProfileSnapshotDraft,
  type SnapshotDraft,
  type SnapshotRule,
  type SnapshotTool,
  type WritingTaskProfile,
} from '@/lib/p11/profile';
import {
  resolveRules,
  resolveWorkflow,
  toSnapshotRules,
} from '@/lib/p11/rule-resolver';
import { selectTools, toSnapshotTools } from '@/lib/p11/tool-registry';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type SnapshotStore = typeof db | Transaction;

/**
 * 从当前真实配置解析一次结果，供快照冻结。未启用 P11.2 的作者返回空数组，
 * 保持 P11.1 的快照行为；已配置后规则/工具条数来自真实解析，不是写死的数。
 */
export async function resolveSnapshotFields(
  ownerId: string,
  projectId: string,
  profile: WritingTaskProfile,
): Promise<{
  rules: SnapshotRule[];
  tools: SnapshotTool[];
  workflowVersion: string;
  outputSchemaVersion: string;
  conflicts: string[];
}> {
  const [rules, tools, workflow] = await Promise.all([
    resolveRules({ ownerId, projectId, profile }),
    selectTools({ ownerId, profile }),
    resolveWorkflow(ownerId, profile.contentForm),
  ]);
  return {
    rules: toSnapshotRules(rules),
    tools: toSnapshotTools(tools),
    workflowVersion: workflow.workflowVersion,
    outputSchemaVersion: workflow.outputSchemaVersion,
    conflicts: rules.conflicts.map((c) => `${c.ruleId}: ${c.note}`),
  };
}

/** 快照只提供 INSERT 与只读查询；没有 update/delete API。 */
export async function insertResolvedProfileSnapshot(
  ownerId: string,
  draft: Omit<SnapshotDraft, 'ownerId'>,
  store: SnapshotStore = db,
): Promise<ResolvedProfileSnapshotDraft & { id: string; createdAt: Date }> {
  if (draft.outputId) {
    const [owned] = await store
      .select({ id: writingOutputs.id })
      .from(writingOutputs)
      .where(and(eq(writingOutputs.id, draft.outputId), eq(writingOutputs.ownerId, ownerId)))
      .limit(1);
    if (!owned) throw new Error('找不到该写作输出，拒绝写入快照');
  }
  const draftRow = buildResolvedProfileSnapshot({ ...draft, ownerId });
  const [row] = await store.insert(resolvedProfileSnapshots).values(draftRow).returning();
  if (!row) throw new Error('快照写入失败：数据库没有返回记录');
  return row;
}

/** 独立创建快照的入口；挂输出时仍要先校验 owner。 */
export async function createResolvedProfileSnapshot(
  ownerId: string,
  draft: Omit<SnapshotDraft, 'ownerId'>,
) {
  return insertResolvedProfileSnapshot(ownerId, draft);
}

/** 按 owner（可再按输出）列出快照，按创建时间倒序。 */
export async function listResolvedProfileSnapshots(
  ownerId: string,
  outputId?: string,
) {
  return db
    .select()
    .from(resolvedProfileSnapshots)
    .where(
      outputId
        ? and(eq(resolvedProfileSnapshots.ownerId, ownerId), eq(resolvedProfileSnapshots.outputId, outputId))
        : eq(resolvedProfileSnapshots.ownerId, ownerId),
    )
    .orderBy(desc(resolvedProfileSnapshots.createdAt));
}

/** 按 id 与 owner 读取单个不可变快照。 */
export async function getResolvedProfileSnapshot(ownerId: string, snapshotId: string) {
  const [row] = await db
    .select()
    .from(resolvedProfileSnapshots)
    .where(and(eq(resolvedProfileSnapshots.id, snapshotId), eq(resolvedProfileSnapshots.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}
