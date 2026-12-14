import 'server-only';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  agentTasks,
  ideaCards,
  knowledgeSources,
  messages,
  outlineProposals,
  projectRevisions,
  type AgentTaskRow,
  type IdeaCardRow,
  type KnowledgeSourceRow,
  type MessageRow,
  type OutlineProposalChapter,
  type OutlineProposalRow,
  type ProjectRevisionRow,
} from '@/lib/db/schema';
import { DRIVE_LEVELS, type DriveLevel } from '@/lib/agent/types';
import { assertOwnsProject } from '@/lib/repo/writing';
import { decryptSecret, encryptSecret } from '@/lib/crypto/secret';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';

/**
 * 新工作台仓储（P0 地基）。所有写路径第一参数都是 ownerId，且先过项目归属校验。
 * 不复用写作仓储的函数体，只复用公开的那个归属校验函数，避免改动旧仓储语义。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  const owns = await assertOwnsProject(ownerId, projectId);
  if (!owns) throw new Error('找不到这本稿子');
}

/* --------------------------- 消息流 --------------------------- */

export async function listMessages(ownerId: string, projectId: string): Promise<MessageRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.projectId, projectId), eq(messages.ownerId, ownerId)))
    .orderBy(asc(messages.createdAt));
}

/**
 * P7 思想对象卡的可更新字段白名单：确认/排除/标类别/改来源身份只走这里。
 * 带 ownerId 归属校验；patch 之外的字段（含 projectId/content/tag）一律不接受。
 */
export type IdeaCardPatch = {
  objectType?: string | null;
  status?: string;
  source?: string;
  confirmedRef?: string;
};

/** P7 值域：六类思想对象 / 三态状态 / 五类来源。仓储层兜底校验，防任何调用方写入越界值。 */
const IDEA_OBJECT_TYPES = new Set(['claim', 'experience', 'evidence', 'counter', 'fact', 'preference']);
const IDEA_STATUSES = new Set(['pending', 'confirmed', 'excluded']);
const IDEA_SOURCES = new Set(['user', 'confirmed', 'ai', 'knowledge', 'external']);

/** 数据库唯一键冲突（不同驱动的错误对象形状不同，只用可判定的字段识别）。 */
function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const code = (err as { code?: unknown }).code;
  return code === '23505' || /duplicate key|unique constraint/i.test(String(err));
}

/** 按项目+幂等键读回既有消息；没有就返回 null。 */
async function findByDedupeKey(
  ownerId: string,
  projectId: string,
  dedupeKey: string,
): Promise<MessageRow | null> {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.projectId, projectId),
        eq(messages.ownerId, ownerId),
        eq(messages.dedupeKey, dedupeKey),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * 追加一条消息。content 非空，来源标签与 trace 由调用方按来源纪律填好。
 * 传 dedupeKey 时先读后写、冲突再读：重复请求返回既有行，不抛错、不重复插入。
 */
export async function appendMessage(input: {
  ownerId: string;
  projectId: string;
  role: string;
  source: string;
  content: string;
  agentRole?: string;
  taskId?: string;
  trace?: string[];
  dedupeKey?: string | undefined;
  targetChapterId?: string | null | undefined;
  /** P8.10：本消息归属的逻辑轮次，供 turnId 全链路联查 */
  turnId?: string | undefined;
}): Promise<MessageRow> {
  await requireProject(input.ownerId, input.projectId);
  if (!input.content.trim()) throw new Error('消息内容不能为空');
  if (input.dedupeKey) {
    const existing = await findByDedupeKey(input.ownerId, input.projectId, input.dedupeKey);
    if (existing) return existing;
  }
  const values: typeof messages.$inferInsert = {
    projectId: input.projectId,
    ownerId: input.ownerId,
    role: input.role,
    source: input.source,
    content: input.content,
    agentRole: input.agentRole ?? null,
    taskId: input.taskId ?? null,
    trace: input.trace ?? [],
    dedupeKey: input.dedupeKey ?? null,
    targetChapterId: input.targetChapterId ?? null,
    turnId: input.turnId ?? null,
  };
  let rows: MessageRow[];
  try {
    rows = await db.insert(messages).values(values).returning();
  } catch (err) {
    if (input.dedupeKey && isUniqueViolation(err)) {
      const raced = await findByDedupeKey(input.ownerId, input.projectId, input.dedupeKey);
      if (raced) return raced;
    }
    throw err;
  }
  const row = rows[0];
  if (!row) throw new Error('写入消息失败');
  return row;
}

/* --------------------------- Agent 任务 --------------------------- */

export async function listAgentTasks(ownerId: string, projectId: string): Promise<AgentTaskRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(agentTasks)
    .where(and(eq(agentTasks.projectId, projectId), eq(agentTasks.ownerId, ownerId)))
    .orderBy(desc(agentTasks.createdAt));
}

/**
 * 创建一条运行中的 Agent 任务，供长任务状态机追踪。
 * P8.2：写 startedAt/heartbeatAt，接受可选 turnId；任务从创建起就有活动时间戳，供僵尸检测判定。
 */
export async function createAgentTask(input: {
  ownerId: string;
  projectId: string;
  agentRole: string;
  taskInput?: Record<string, unknown>;
  turnId?: string | undefined;
}): Promise<AgentTaskRow> {
  await requireProject(input.ownerId, input.projectId);
  const now = new Date();
  const rows = await db
    .insert(agentTasks)
    .values({
      projectId: input.projectId,
      ownerId: input.ownerId,
      agentRole: input.agentRole,
      input: input.taskInput ?? {},
      status: 'running',
      turnId: input.turnId ?? null,
      startedAt: now,
      heartbeatAt: now,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('创建任务失败');
  return row;
}

/**
 * P8.2：任务状态机统一入口。所有状态迁移必须走这里，Handler 不自己拼状态 SQL。
 * 合法迁移：pending→running/cancelled；running→done/failed/cancelled；终态不可再迁移。
 * 带 CAS（版本条件），并发下只有一个迁移成功。
 */
const TASK_TRANSITIONS: Record<string, string[]> = {
  pending: ['running', 'cancelled'],
  running: ['done', 'failed', 'cancelled'],
  done: [],
  failed: [],
  cancelled: [],
};

export async function transitionAgentTask(input: {
  ownerId: string;
  projectId: string;
  taskId: string;
  expectedVersion: number;
  status: 'pending' | 'running' | 'done' | 'cancelled' | 'failed';
  output?: Record<string, unknown>;
  error?: string;
  errorKind?: string;
}): Promise<AgentTaskRow> {
  await requireProject(input.ownerId, input.projectId);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(agentTasks)
      .where(
        and(
          eq(agentTasks.id, input.taskId),
          eq(agentTasks.projectId, input.projectId),
          eq(agentTasks.ownerId, input.ownerId),
        ),
      )
      .limit(1);
    const task = rows[0];
    if (!task) throw new Error('找不到该任务');
    if (task.version !== input.expectedVersion) throw new Error('任务已被其他 Agent 更新，冲突待处理');
    const allowed = TASK_TRANSITIONS[task.status] ?? [];
    if (!allowed.includes(input.status)) {
      throw new Error(`任务状态 ${task.status} 不允许迁移到 ${input.status}`);
    }
    const isTerminal = input.status === 'done' || input.status === 'failed' || input.status === 'cancelled';
    const updated = await tx
      .update(agentTasks)
      .set({
        status: input.status,
        output: input.output ?? task.output,
        error: input.error ?? '',
        errorKind: input.errorKind ?? null,
        finishedAt: isTerminal ? new Date() : task.finishedAt,
        heartbeatAt: new Date(),
        version: sql`${agentTasks.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentTasks.id, input.taskId),
          eq(agentTasks.projectId, input.projectId),
          eq(agentTasks.ownerId, input.ownerId),
          eq(agentTasks.version, task.version),
        ),
      )
      .returning();
    const row = updated[0];
    if (!row) throw new Error('任务已被其他 Agent 更新，冲突待处理');
    return row;
  });
}

/** 心跳：只更新活动时间，不改状态、不递增版本（避免与终态 CAS 冲突）。 */
export async function heartbeatAgentTask(
  ownerId: string,
  projectId: string,
  taskId: string,
): Promise<boolean> {
  await requireProject(ownerId, projectId);
  const rows = await db
    .update(agentTasks)
    .set({ heartbeatAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(agentTasks.id, taskId),
        eq(agentTasks.projectId, projectId),
        eq(agentTasks.ownerId, ownerId),
        eq(agentTasks.status, 'running'),
      ),
    )
    .returning({ id: agentTasks.id });
  return rows.length > 0;
}

/**
 * 带版本比对的任务状态更新：期望版本不匹配就抛错，由上层保留双方内容并提示冲突。
 * 这是规格 2.3 的「project_revisions 版本比对 + 消息 id 唯一约束」在任务层的落点。
 */
export async function finishAgentTask(input: {
  ownerId: string;
  projectId: string;
  taskId: string;
  expectedVersion: number;
  status: 'done' | 'cancelled' | 'failed';
  output?: Record<string, unknown>;
  error?: string;
  /** P8.2：失败类别（handler/network/model/db/aborted 等），成功可不传 */
  errorKind?: string;
}): Promise<AgentTaskRow> {
  // P8.2：统一走状态机，带终态守卫与 finishedAt/errorKind；签名向后兼容既有调用方。
  return transitionAgentTask({
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    expectedVersion: input.expectedVersion,
    status: input.status,
    ...(input.output !== undefined ? { output: input.output } : {}),
    ...(input.error !== undefined ? { error: input.error } : {}),
    ...(input.errorKind !== undefined ? { errorKind: input.errorKind } : {}),
  });
}

/** 读取一条任务；归属不符返回 null，不抛错。供异常收尾与状态查询使用。 */
export async function getAgentTask(
  ownerId: string,
  projectId: string,
  taskId: string,
): Promise<AgentTaskRow | null> {
  await requireProject(ownerId, projectId);
  const rows = await db
    .select()
    .from(agentTasks)
    .where(
      and(
        eq(agentTasks.id, taskId),
        eq(agentTasks.projectId, projectId),
        eq(agentTasks.ownerId, ownerId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * P8.2 僵尸任务回收：超过阈值仍 running 的任务标记为 failed(error_kind=stale)，
 * 绝不重新调用 LLM、不重放生成；只处理 running，已终态任务不受影响。
 * 返回被标记的任务数。阈值可注入，默认 15 分钟。
 */
export async function reclaimStaleTasks(
  staleMs: number = 15 * 60 * 1000,
  now: Date = new Date(),
): Promise<{ reclaimed: number }> {
  const cutoff = new Date(now.getTime() - staleMs);
  const stale = await db
    .select({ id: agentTasks.id, ownerId: agentTasks.ownerId, projectId: agentTasks.projectId })
    .from(agentTasks)
    .where(
      and(
        eq(agentTasks.status, 'running'),
        sql`${agentTasks.heartbeatAt} < ${cutoff}`,
      ),
    );
  let reclaimed = 0;
  for (const task of stale) {
    const rows = await db
      .update(agentTasks)
      .set({
        status: 'failed',
        errorKind: 'stale',
        error: '任务超时未结束，已标记为失败；如需继续请重新发起。',
        finishedAt: new Date(),
        updatedAt: new Date(),
        version: sql`${agentTasks.version} + 1`,
      })
      .where(
        and(
          eq(agentTasks.id, task.id),
          eq(agentTasks.status, 'running'),
          sql`${agentTasks.heartbeatAt} < ${cutoff}`,
        ),
      )
      .returning({ id: agentTasks.id });
    if (rows[0]) reclaimed += 1;
  }
  return { reclaimed };
}

/* --------------------------- 思想素材卡 --------------------------- */

export async function listIdeaCards(ownerId: string, projectId: string): Promise<IdeaCardRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(ideaCards)
    .where(and(eq(ideaCards.projectId, projectId), eq(ideaCards.ownerId, ownerId)))
    .orderBy(desc(ideaCards.createdAt));
}

/** 存入一张思想素材卡；来源标签与出处由调用方按来源纪律填写。 */
export async function addIdeaCard(input: {
  ownerId: string;
  projectId: string;
  tag: string;
  content: string;
  source: string;
  sourceRef?: string | undefined;
  supports?: string | undefined;
  counter?: string | undefined;
  /** P7 思想对象类别；不传为 NULL（旧卡语义，读取时不按 tag 猜类别） */
  objectType?: string | null | undefined;
  /** P7 状态，默认 pending */
  status?: string | undefined;
  /** P7 确认关联到的具体消息 id，默认空串 */
  confirmedRef?: string | undefined;
  /** P8.10：本思想对象归属的逻辑轮次，供 turnId 全链路联查 */
  turnId?: string | undefined;
}): Promise<IdeaCardRow> {
  await requireProject(input.ownerId, input.projectId);
  if (!input.content.trim()) throw new Error('素材内容不能为空');
  // 与 updateIdeaCard 同一套值域：任何调用方都不能绕过白名单写入越界的来源/类别/状态。
  if (!IDEA_SOURCES.has(input.source)) throw new Error('来源标签不在五类范围内');
  if (input.objectType !== undefined && input.objectType !== null && !IDEA_OBJECT_TYPES.has(input.objectType)) {
    throw new Error('思想对象类别不在六类范围内');
  }
  if (input.status !== undefined && !IDEA_STATUSES.has(input.status)) throw new Error('状态值不合法');
  const rows = await db
    .insert(ideaCards)
    .values({
      projectId: input.projectId,
      ownerId: input.ownerId,
      tag: input.tag,
      content: input.content,
      source: input.source,
      sourceRef: input.sourceRef ?? '',
      supports: input.supports ?? '',
      counter: input.counter ?? '',
      objectType: input.objectType ?? null,
      status: input.status ?? 'pending',
      confirmedRef: input.confirmedRef ?? '',
      turnId: input.turnId ?? null,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('写入素材失败');
  await tryMarkSourceChanged({
    ownerId: input.ownerId,
    sourceType: 'idea_card',
    sourceId: row.id,
    fingerprint: sourceFingerprint(sourcePreview(row.content)),
  });
  return row;
}

/**
 * P7 确认/排除/标类别/改来源身份落库。带 ownerId 归属校验，跨 owner 更新抛错。
 * patch 只取白名单四字段，空 patch 拒绝，避免误改 content/tag/projectId。
 */
export async function updateIdeaCard(
  ownerId: string,
  cardId: string,
  patch: IdeaCardPatch,
): Promise<IdeaCardRow> {
  const values: Partial<typeof ideaCards.$inferInsert> = {};
  if (patch.objectType !== undefined) {
    if (patch.objectType !== null && !IDEA_OBJECT_TYPES.has(patch.objectType)) {
      throw new Error('思想对象类别不在六类范围内');
    }
    values.objectType = patch.objectType;
  }
  if (patch.status !== undefined) {
    if (!IDEA_STATUSES.has(patch.status)) throw new Error('状态值不合法');
    values.status = patch.status;
  }
  if (patch.source !== undefined) {
    if (!IDEA_SOURCES.has(patch.source)) throw new Error('来源标签不在五类范围内');
    values.source = patch.source;
  }
  if (patch.confirmedRef !== undefined) values.confirmedRef = patch.confirmedRef;
  if (Object.keys(values).length === 0) throw new Error('没有可更新的字段');
  const rows = await db
    .update(ideaCards)
    .set(values)
    .where(and(eq(ideaCards.id, cardId), eq(ideaCards.ownerId, ownerId)))
    .returning();
  const row = rows[0];
  if (!row) throw new Error('找不到该素材卡或无权修改');
  return row;
}

/* --------------------------- P7 大纲提议 --------------------------- */

/** 写一行大纲提议；AI 提议只落这里，用户确认前不建正式章节。带 ownerId 归属校验。 */
export async function saveOutlineProposal(input: {
  ownerId: string;
  projectId: string;
  chapters: OutlineProposalChapter[];
  frameworkName: string;
  frameworkParts: string[];
}): Promise<OutlineProposalRow> {
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .insert(outlineProposals)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapters: input.chapters,
      frameworkName: input.frameworkName,
      frameworkParts: input.frameworkParts,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('写入大纲提议失败');
  return row;
}

/** 列出大纲提议（最新在前），确认时以第一行为准。带 ownerId 归属校验。 */
export async function listOutlineProposals(
  ownerId: string,
  projectId: string,
): Promise<OutlineProposalRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(outlineProposals)
    .where(and(eq(outlineProposals.projectId, projectId), eq(outlineProposals.ownerId, ownerId)))
    .orderBy(desc(outlineProposals.createdAt));
}

/* --------------------------- 知识源 --------------------------- */

/** 前端可见的知识源形状：绝不含凭证密文。 */
export type SafeKnowledgeSource = Omit<KnowledgeSourceRow, 'credential'>;

export async function listKnowledgeSources(
  ownerId: string,
  projectId?: string,
): Promise<SafeKnowledgeSource[]> {
  const conditions = [eq(knowledgeSources.ownerId, ownerId)];
  if (projectId) {
    await requireProject(ownerId, projectId);
    conditions.push(eq(knowledgeSources.projectId, projectId));
  }
  const rows = await db
    .select({
      id: knowledgeSources.id,
      ownerId: knowledgeSources.ownerId,
      projectId: knowledgeSources.projectId,
      name: knowledgeSources.name,
      kind: knowledgeSources.kind,
      content: knowledgeSources.content,
      enabled: knowledgeSources.enabled,
      createdAt: knowledgeSources.createdAt,
    })
    .from(knowledgeSources)
    .where(and(...conditions))
    .orderBy(desc(knowledgeSources.createdAt));
  return rows;
}

/**
 * 存知识源：明文凭证在服务端加密后入库，返回给调用方的对象绝不含 credential。
 * 传了 projectId 就必须校验归属；P2 前只做粘贴/文件导入，最小 API 凭证也走这条。
 */
export async function addKnowledgeSource(input: {
  ownerId: string;
  projectId?: string | undefined;
  name: string;
  kind: string;
  /** 明文凭证，只在服务端短暂存在，立即加密入库 */
  credential?: string | undefined;
  content?: string | undefined;
}): Promise<SafeKnowledgeSource> {
  if (input.projectId) await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .insert(knowledgeSources)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId ?? null,
      name: input.name,
      kind: input.kind,
      credential: encryptSecret(input.credential ?? ''),
      content: input.content ?? '',
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('写入知识源失败');
  await tryMarkSourceChanged({
    ownerId: input.ownerId,
    sourceType: 'knowledge_source',
    sourceId: row.id,
    fingerprint: sourceFingerprint(sourcePreview(row.content)),
  });
  const { credential: _credential, ...safe } = row;
  return safe;
}

/**
 * 仅服务端调用：取一条知识源的明文凭证供 Agent 发请求用。
 * 带 ownerId 归属校验，任何页面/Server Action 都不得把它返回前端。
 */
export async function getKnowledgeCredential(ownerId: string, sourceId: string): Promise<string> {
  const rows = await db
    .select({ credential: knowledgeSources.credential, enabled: knowledgeSources.enabled })
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.id, sourceId), eq(knowledgeSources.ownerId, ownerId)))
    .limit(1);
  const row = rows[0];
  if (!row || !row.enabled) return '';
  return decryptSecret(row.credential);
}

/** 撤销知识源即清空凭证并禁用，不物理删除历史内容。 */
export async function revokeKnowledgeSource(ownerId: string, sourceId: string): Promise<void> {
  const rows = await db
    .update(knowledgeSources)
    .set({ credential: '', enabled: false })
    .where(and(eq(knowledgeSources.id, sourceId), eq(knowledgeSources.ownerId, ownerId)))
    .returning();
  if (rows.length === 0) throw new Error('找不到该知识源');
}

/* --------------------------- 项目版本与驾驶等级 --------------------------- */

/**
 * 读取（或按需初始化）项目的版本行。旧项目没有这一行时按 Q7 默认 L3 建一行，
 * 但不改任何旧表，也不回填历史数据。
 */
export async function ensureProjectRevision(
  ownerId: string,
  projectId: string,
): Promise<ProjectRevisionRow> {
  await requireProject(ownerId, projectId);
  const existing = await db
    .select()
    .from(projectRevisions)
    .where(eq(projectRevisions.projectId, projectId))
    .limit(1);
  if (existing[0]) return existing[0];
  const rows = await db
    .insert(projectRevisions)
    .values({ projectId, ownerId, version: 0, driveLevel: 'L3', stage: 'conversation' })
    .onConflictDoNothing()
    .returning();
  if (rows[0]) return rows[0];
  const again = await db
    .select()
    .from(projectRevisions)
    .where(eq(projectRevisions.projectId, projectId))
    .limit(1);
  const row = again[0];
  if (!row) throw new Error('初始化项目版本失败');
  return row;
}

/**
 * 切换某本书的驾驶等级（Q7），写入 project_revisions，不改任何旧表。
 * DEBT-007：带期望版本 CAS——并发下两人同时切换时只有一次成功，另一次报冲突，
 * 不静默覆盖；阶段随等级写入 stage，按项目+阶段持久化。
 */
export async function setDriveLevel(
  ownerId: string,
  projectId: string,
  level: DriveLevel,
  input?: { expectedVersion?: number; stage?: string },
): Promise<ProjectRevisionRow> {
  if (!DRIVE_LEVELS.includes(level)) throw new Error('未知驾驶等级');
  const current = await ensureProjectRevision(ownerId, projectId);
  const expected = input?.expectedVersion ?? current.version;
  if (current.version !== expected) {
    throw new Error('版本冲突：这本稿子的驾驶等级刚被改过，请刷新后重试');
  }
  // UPDATE 内原子自增版本：第二个并发请求带着旧 expected 进来时 WHERE version=expected 不再匹配，
  // 返回空行→报冲突。只比对不自增等于没有 CAS（深审 Must Fix）。
  const updated: Record<string, unknown> = {
    driveLevel: level,
    updatedAt: new Date(),
    version: sql`${projectRevisions.version} + 1`,
  };
  if (input?.stage !== undefined) updated.stage = input.stage;
  const rows = await db
    .update(projectRevisions)
    .set(updated)
    .where(
      and(
        eq(projectRevisions.projectId, projectId),
        eq(projectRevisions.ownerId, ownerId),
        eq(projectRevisions.version, expected),
      ),
    )
    .returning();
  const row = rows[0];
  if (!row) throw new Error('版本冲突：更新驾驶等级失败，请刷新后重试');
  return row;
}

/**
 * P6.1：只写写作阶段到同一版本行，不改驾驶等级。
 * 与 setDriveLevel 同一套 CAS：带期望版本，UPDATE 内 WHERE version=expected 且原子自增；
 * 并发下第二个请求版本不再匹配→报错，由编排层 catch 后留痕，不阻断一轮对话。
 * resume 时传入的是历史快照的人类阶段，而不是本轮恢复标记。
 */
export async function setProjectStage(
  ownerId: string,
  projectId: string,
  stage: string,
  expectedVersion?: number,
): Promise<ProjectRevisionRow> {
  const current = await ensureProjectRevision(ownerId, projectId);
  const expected = expectedVersion ?? current.version;
  const rows = await db
    .update(projectRevisions)
    .set({ stage, version: sql`${projectRevisions.version} + 1`, updatedAt: new Date() })
    .where(
      and(
        eq(projectRevisions.projectId, projectId),
        eq(projectRevisions.ownerId, ownerId),
        eq(projectRevisions.version, expected),
      ),
    )
    .returning();
  const row = rows[0];
  if (!row) throw new Error('版本冲突：写入写作阶段失败，请刷新后重试');
  return row;
}

/** 版本递增：写入前调用，返回递增后的版本号；冲突由调用方比对。 */
export async function bumpRevision(ownerId: string, projectId: string): Promise<number> {
  await ensureProjectRevision(ownerId, projectId);
  const rows = await db
    .update(projectRevisions)
    .set({ version: sql`${projectRevisions.version} + 1`, updatedAt: new Date() })
    .where(and(eq(projectRevisions.projectId, projectId), eq(projectRevisions.ownerId, ownerId)))
    .returning({ version: projectRevisions.version });
  const row = rows[0];
  if (!row) throw new Error('递增版本失败');
  return row.version;
}

/** 确认项目归属（供新工作台页面与 API 直接调用）。 */
export async function ownsProject(ownerId: string, projectId: string): Promise<boolean> {
  return assertOwnsProject(ownerId, projectId);
}
