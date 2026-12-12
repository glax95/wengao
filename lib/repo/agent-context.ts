import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  agentHandoffs,
  agentTasks,
  llmCalls,
  writingContextSnapshots,
  type AgentHandoffRow,
  type LlmCallRow,
  type WritingContextSnapshotRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * P6-2 上下文/交接/调用审计仓储。
 * 三张表都是 append-only：只新增，不更新、不物理删除。
 * 所有读写第一参数 ownerId，且先过项目归属校验；不存在则抛错，不返回空冒充成功。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  const owns = await assertOwnsProject(ownerId, projectId);
  if (!owns) throw new Error('找不到这本稿子');
}

/* --------------------------- 写作上下文快照 --------------------------- */

export async function saveContextSnapshot(input: {
  ownerId: string;
  projectId: string;
  stage: string;
  contextHash: string;
  supersedesId?: string | null;
  payload: Record<string, unknown>;
  /** P8.10：本快照归属的逻辑轮次；不传为 NULL（旧行兼容） */
  turnId?: string | null;
}): Promise<WritingContextSnapshotRow> {
  await requireProject(input.ownerId, input.projectId);
  // supersedesId 若指定，必须同 owner+project 且确实存在，防止跨书串联快照。
  if (input.supersedesId) {
    const [prev] = await db
      .select({ id: writingContextSnapshots.id })
      .from(writingContextSnapshots)
      .where(
        and(
          eq(writingContextSnapshots.id, input.supersedesId),
          eq(writingContextSnapshots.ownerId, input.ownerId),
          eq(writingContextSnapshots.projectId, input.projectId),
        ),
      )
      .limit(1);
    if (!prev) throw new Error('上游快照不存在或不属于这本书');
  }
  const rows = await db
    .insert(writingContextSnapshots)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      stage: input.stage,
      contextHash: input.contextHash,
      supersedesId: input.supersedesId ?? null,
      payload: input.payload,
      turnId: input.turnId ?? null,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('上下文快照写入失败');
  return row;
}

/** 读取最近一条上下文快照；可按 stage 过滤，无记录返回 null，不伪造。 */
export async function latestContextSnapshot(
  ownerId: string,
  projectId: string,
  stage?: string,
): Promise<WritingContextSnapshotRow | null> {
  await requireProject(ownerId, projectId);
  const where = stage
    ? and(
        eq(writingContextSnapshots.ownerId, ownerId),
        eq(writingContextSnapshots.projectId, projectId),
        eq(writingContextSnapshots.stage, stage),
      )
    : and(
        eq(writingContextSnapshots.ownerId, ownerId),
        eq(writingContextSnapshots.projectId, projectId),
      );
  const [row] = await db
    .select()
    .from(writingContextSnapshots)
    .where(where)
    .orderBy(desc(writingContextSnapshots.createdAt))
    .limit(1);
  return row ?? null;
}

/* --------------------------- 角色交接 --------------------------- */

export async function appendHandoff(input: {
  ownerId: string;
  projectId: string;
  taskId: string;
  fromRole: string;
  toRole: string;
  intent: string;
  payload: Record<string, unknown>;
  /** P8.10：本交接归属的逻辑轮次 */
  turnId?: string | null;
}): Promise<AgentHandoffRow> {
  await requireProject(input.ownerId, input.projectId);
  // taskId 必须属于同一 owner+project，防止跨书交接串味。
  const [task] = await db
    .select({ id: agentTasks.id })
    .from(agentTasks)
    .where(
      and(
        eq(agentTasks.id, input.taskId),
        eq(agentTasks.ownerId, input.ownerId),
        eq(agentTasks.projectId, input.projectId),
      ),
    )
    .limit(1);
  if (!task) throw new Error('交接所属任务不存在或不属于这本书');
  const rows = await db
    .insert(agentHandoffs)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.taskId,
      fromRole: input.fromRole,
      toRole: input.toRole,
      intent: input.intent,
      payload: input.payload,
      turnId: input.turnId ?? null,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('角色交接写入失败');
  return row;
}

/** 读取某任务的前序交接，按时间正序，供后续角色从上下文承接。 */
export async function listHandoffs(
  ownerId: string,
  projectId: string,
  taskId: string,
): Promise<AgentHandoffRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(agentHandoffs)
    .where(
      and(
        eq(agentHandoffs.ownerId, ownerId),
        eq(agentHandoffs.projectId, projectId),
        eq(agentHandoffs.taskId, taskId),
      ),
    )
    .orderBy(agentHandoffs.createdAt);
}

/* --------------------------- 模型调用审计 --------------------------- */

export type LlmCallAudit = {
  ownerId: string;
  projectId: string;
  purpose: string;
  provider: string;
  model: string;
  promptHash: string;
  params?: Record<string, unknown>;
  status: string;
  errorKind?: string | null;
  usage?: Record<string, unknown> | null;
  latencyMs: number;
  attempt: number;
  taskId?: string | null;
  /** P8.1：本次逻辑调用对应的配额预留 id */
  reservationId?: string | null;
  /** P8.10：本调用归属的逻辑轮次 */
  turnId?: string | null;
  /** P9.6：发起调用的角色；未知用途留空，不冒充角色 */
  agentRole?: string | null;
  /** P9.6：Prompt/任务说明版本 */
  promptVersion?: string | null;
  /** P9.6：token 估算（非金额） */
  tokenEstimate?: number;
};

/** 追加一条模型调用审计；校验 taskId 归属，不写明文 Key 与完整 Prompt。 */
export async function recordLlmCall(audit: LlmCallAudit): Promise<LlmCallRow> {
  await requireProject(audit.ownerId, audit.projectId);
  // taskId 若指定，必须同 owner+project，防止审计串到别的任务/项目。
  if (audit.taskId) {
    const [task] = await db
      .select({ id: agentTasks.id })
      .from(agentTasks)
      .where(
        and(
          eq(agentTasks.id, audit.taskId),
          eq(agentTasks.ownerId, audit.ownerId),
          eq(agentTasks.projectId, audit.projectId),
        ),
      )
      .limit(1);
    if (!task) throw new Error('调用审计所属任务不存在或不属于这本书');
  }
  // 审计失败不能让真正的模型调用失败；但归属错误属于编程缺陷，仍抛出。
  const rows = await db
    .insert(llmCalls)
    .values({
      ownerId: audit.ownerId,
      projectId: audit.projectId,
      purpose: audit.purpose,
      provider: audit.provider,
      model: audit.model,
      promptHash: audit.promptHash,
      params: audit.params ?? {},
      status: audit.status,
      errorKind: audit.errorKind ?? null,
      usage: audit.usage ?? null,
      latencyMs: audit.latencyMs,
      attempt: audit.attempt,
      taskId: audit.taskId ?? null,
      reservationId: audit.reservationId ?? null,
      turnId: audit.turnId ?? null,
      agentRole: audit.agentRole ?? null,
      promptVersion: audit.promptVersion ?? null,
      tokenEstimate: Math.max(0, Math.trunc(audit.tokenEstimate ?? 0)),
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('调用审计写入失败');
  return row;
}

/** 按 owner+project 列调用审计，可按 purpose 过滤，按时间倒序。 */
export async function listLlmCalls(
  ownerId: string,
  projectId: string,
  purpose?: string,
): Promise<LlmCallRow[]> {
  await requireProject(ownerId, projectId);
  const where = purpose
    ? and(
        eq(llmCalls.ownerId, ownerId),
        eq(llmCalls.projectId, projectId),
        eq(llmCalls.purpose, purpose),
      )
    : and(eq(llmCalls.ownerId, ownerId), eq(llmCalls.projectId, projectId));
  return db.select().from(llmCalls).where(where).orderBy(desc(llmCalls.createdAt));
}
