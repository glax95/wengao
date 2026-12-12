import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { StandardAuditItem } from '@/lib/standard/rules';

/**
 * 表结构唯一真源。迁移脚本 `db/schema.sql` 与这里逐列对应。
 * 所有表都带 owner_id / project_id，任何查询必须带归属条件，禁止全表读。
 */

export const users = pgTable('users', {
  /** 由浏览器会话 cookie 里的匿名编号决定，不存邮箱密码 */
  id: uuid('id').primaryKey(),
  name: text('name').notNull().default('作者'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    title: text('title').notNull(),
    /** 这本书只解决哪一个问题 */
    premise: text('premise').notNull().default(''),
    /** 写给谁：具体的人与处境 */
    reader: text('reader').notNull().default(''),
    /** 读完当天能做成哪件事 */
    promise: text('promise').notNull().default(''),
    /** 六族十五类里的主类 id */
    modelType: text('model_type').notNull().default(''),
    /** 框架名：3–5 字 */
    frameworkName: text('framework_name').notNull().default(''),
    /** 框架部件：3–5 个 */
    frameworkParts: jsonb('framework_parts').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** 失效边界 */
    boundary: text('boundary').notNull().default(''),
    /** setup | writing | auditing | done */
    status: text('status').notNull().default('setup'),
    /** P8.4：归档/删除时间戳；NULL=正常 */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('projects_owner_idx').on(t.ownerId)],
);

/** 作者自己的规则库：预置规则在首次使用时写入，自定义规则同表存放。 */
export const rules = pgTable(
  'rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** 稳定 key：claim / evidence / custom-*；审校记录只存 key，不存数据库 uuid */
    key: text('key').notNull(),
    name: text('name').notNull(),
    ruleText: text('rule_text').notNull(),
    plain: text('plain').notNull().default(''),
    checkText: text('check_text').notNull().default(''),
    origin: text('origin').notNull().default(''),
    stage: text('stage').notNull().default('draft'),
    ask: jsonb('ask').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    builtIn: boolean('built_in').notNull().default(false),
    position: integer('position').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('rules_owner_idx').on(t.ownerId),
    uniqueIndex('rules_owner_key_unique').on(t.ownerId, t.key),
  ],
);

/** 每本书独立选择启用哪些规则。 */
export const projectRules = pgTable(
  'project_rules',
  {
    projectId: uuid('project_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.ruleId] }),
    index('project_rules_project_idx').on(t.projectId),
  ],
);

/** 自定义规则没有机械判据，作者在这里写下人工证据与判定。 */
export const ruleJudgments = pgTable(
  'rule_judgments',
  {
    projectId: uuid('project_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    pass: boolean('pass').notNull().default(false),
    evidence: text('evidence').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.ruleId] }),
    index('rule_judgments_project_idx').on(t.projectId),
  ],
);

export const chapters = pgTable(
  'chapters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    /** 第几章，从 1 开始 */
    idx: integer('idx').notNull(),
    title: text('title').notNull().default(''),
    /** 本章要点：30–60 字 */
    claim: text('claim').notNull().default(''),
    /** 正文（Markdown 轻量：## 小节） */
    body: text('body').notNull().default(''),
    /** 删掉这一章，全书会缺什么 */
    gap: text('gap').notNull().default(''),
    /** P8.5：内容版本号，每次内容变更 CAS +1；历史写入 chapter_versions */
    contentVersion: integer('content_version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('chapters_project_idx').on(t.projectId),
    uniqueIndex('chapters_project_slot_unique').on(t.projectId, t.idx),
  ],
);

export const interviews = pgTable(
  'interviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id'),
    /** 素材类型：scene / mechanism / evidence / boundary / ... */
    tag: text('tag').notNull(),
    question: text('question').notNull(),
    /** 作者的原话，一字不改 */
    answer: text('answer').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('interviews_project_idx').on(t.projectId)],
);

export const audits = pgTable(
  'audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    /** 按本次启用的规则逐条判定，pass 必带 evidence */
    items: jsonb('items').$type<StandardAuditItem[]>().notNull(),
    /** 审校的一句话结论，未过项照写 */
    summary: text('summary').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('audits_project_idx').on(t.projectId)],
);

/* ------------------------------------------------------------------ *
 * P0 新工作台数据底座（纯追加：不改上面任何旧表的列）。
 * 所有新表仍带 project_id / owner_id，查询必须带归属条件。
 * ------------------------------------------------------------------ */

/** 群聊消息流：角色、来源标签与 Agent 任务引用都在行内，便于时间线渲染。 */
export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    /** user | agent | system */
    role: text('role').notNull(),
    /** 四类来源标签：user / knowledge / external / ai */
    source: text('source').notNull().default('user'),
    /** Agent 角色 id（thought-coach 等），user 消息为空 */
    agentRole: text('agent_role'),
    content: text('content').notNull(),
    /** 对应的 Agent 任务 id，可空 */
    taskId: uuid('task_id'),
    /** 建议段落的可溯源 id 列表，JSON 数组 */
    trace: jsonb('trace').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** UX-7.3：草稿归属章节；NULL=历史消息/未分配，读时不按时间或角色猜章节 */
    targetChapterId: uuid('target_chapter_id').references(() => chapters.id, { onDelete: 'set null' }),
    /** UX-7.1：请求级幂等键；NULL 不参与部分唯一索引 */
    dedupeKey: text('dedupe_key'),
    /** P8.10：一轮对话的统一追踪 id */
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('messages_project_idx').on(t.projectId),
    index('messages_owner_idx').on(t.ownerId),
    uniqueIndex('messages_project_dedupe_unique')
      .on(t.projectId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`),
  ],
);

/** Agent 长任务状态机：running | cancelled | done | failed。 */
export const agentTasks = pgTable(
  'agent_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    agentRole: text('agent_role').notNull(),
    /** running | cancelled | done | failed */
    status: text('status').notNull().default('running'),
    /** 任务输入摘要（不存密钥） */
    input: jsonb('input').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** 已落盘的产出摘要；未落盘的生成片段不写这里 */
    output: jsonb('output').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    error: text('error').notNull().default(''),
    /** 并发版本：写入前比对，冲突保留双方 */
    version: integer('version').notNull().default(0),
    /** P8.10：一个逻辑轮次贯穿消息/任务/快照/交接/调用 */
    turnId: uuid('turn_id'),
    /** P8.2：创建/最近活动/结束时间与失败类别 */
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    errorKind: text('error_kind'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('agent_tasks_project_idx').on(t.projectId),
    index('agent_tasks_owner_idx').on(t.ownerId),
    index('agent_tasks_stale_idx').on(t.status, t.heartbeatAt),
    index('agent_tasks_turn_idx').on(t.turnId),
  ],
);

/** 思想素材卡：观点/场景/证据等，署名来源，供研究员与写作编辑引用。 */
export const ideaCards = pgTable(
  'idea_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    /** scene / mechanism / evidence / boundary / ... */
    tag: text('tag').notNull(),
    content: text('content').notNull(),
    /** 来源标签：user / knowledge / external / ai */
    source: text('source').notNull().default('user'),
    /** 来源出处：知识源 id / URL / 访谈原话 id */
    sourceRef: text('source_ref').notNull().default(''),
    /** 支持哪个论点 / 规则 key */
    supports: text('supports').notNull().default(''),
    /** 反证，可空 */
    counter: text('counter').notNull().default(''),
    /** P7 思想对象类别：claim/experience/evidence/counter/fact/preference；NULL=旧卡按 tag 推断 */
    objectType: text('object_type'),
    /** P7 状态：pending/confirmed/excluded */
    status: text('status').notNull().default('pending'),
    /** P7 作者确认关联到的具体消息 id；旧卡为空串 */
    confirmedRef: text('confirmed_ref').notNull().default(''),
    /** P8.10：产生这张卡的轮次 */
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idea_cards_project_idx').on(t.projectId),
    index('idea_cards_owner_idx').on(t.ownerId),
  ],
);

/**
 * P7 大纲提议章节：每条指回具体思想对象 id。
 * sourceRef 是主匹配键（确认建章时按它做幂等），sourceRefs 收全部引用。
 */
export type OutlineProposalChapter = {
  idx: number;
  title: string;
  claim: string;
  gap: string;
  sourceRef: string;
  sourceRefs: string[];
};

/** P7 大纲提议：AI 提议只落这里，用户确认前绝不建正式章节。 */
export const outlineProposals = pgTable(
  'outline_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    chapters: jsonb('chapters').$type<OutlineProposalChapter[]>().notNull().default(sql`'[]'::jsonb`),
    frameworkName: text('framework_name').notNull().default(''),
    frameworkParts: jsonb('framework_parts').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('outline_proposals_project_idx').on(t.projectId),
    index('outline_proposals_owner_idx').on(t.ownerId),
  ],
);

/** 知识源：外部知识库连接或导入文件；凭证密文存服务端，不进前端。 */
export const knowledgeSources = pgTable(
  'knowledge_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id'),
    name: text('name').notNull(),
    /** paste | file | api */
    kind: text('kind').notNull(),
    /** 凭证密文；撤销即清空。绝不下发前端 */
    credential: text('credential').notNull().default(''),
    /** 导入/连接的原文内容或摘要 */
    content: text('content').notNull().default(''),
    /** 是否启用 */
    enabled: boolean('enabled').notNull().default(true),
    /** registered | synced | failed | needs_auth；没有真实抓取就只能停在 registered */
    syncStatus: text('sync_status').notNull().default('registered'),
    /** 同步失败摘要；不写凭证明文 */
    syncError: text('sync_error').notNull().default(''),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    /** 资料本身的发布时间，不等同于落库时间 */
    sourceTime: timestamp('source_time', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('knowledge_sources_owner_idx').on(t.ownerId),
    index('knowledge_sources_project_idx').on(t.projectId),
  ],
);

/** 知识源分块：BM25 检索的最小单位，逐块指回知识源 id。 */
export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sourceId: uuid('source_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id'),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    tokenCount: integer('token_count').notNull().default(0),
    /** 资料本身的发布时间，可为空 */
    sourceTime: timestamp('source_time', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('knowledge_chunks_source_chunk_unique').on(t.sourceId, t.chunkIndex),
    index('knowledge_chunks_owner_idx').on(t.ownerId),
    index('knowledge_chunks_project_idx').on(t.projectId),
  ],
);

/** 写作 DNA 画像：五维分数 + 证据，按作者一份。 */
export const styleProfiles = pgTable(
  'style_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** 五维分数：0–100，JSON 对象 */
    dimensions: jsonb('dimensions').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
    /** 每个维度的证据（来自作品文本） */
    evidence: jsonb('evidence').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('style_profiles_owner_idx').on(t.ownerId)],
);

/**
 * P10.1 思想对象关系：七类关系，AI 建议须作者确认才成为事实。
 * from/to 必须同 owner；允许跨项目连边，删项目/删思想卡时清边。
 */
export const ideaRelations = pgTable(
  'idea_relations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    fromIdeaId: uuid('from_idea_id').notNull(),
    toIdeaId: uuid('to_idea_id').notNull(),
    /** supports/refutes/derives_from/depends_on/contradicts/related_to/sourced_from */
    relationType: text('relation_type').notNull(),
    source: text('source').notNull().default('ai'),
    status: text('status').notNull().default('pending'),
    reason: text('reason').notNull().default(''),
    confirmedRef: text('confirmed_ref').notNull().default(''),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idea_relations_project_idx').on(t.projectId),
    index('idea_relations_from_idx').on(t.ownerId, t.fromIdeaId),
    index('idea_relations_to_idx').on(t.ownerId, t.toIdeaId),
    index('idea_relations_status_idx').on(t.ownerId, t.status),
  ],
);

/** P10.2 文章→资产提取建议：作者确认前不是长期思想资产。 */
export const assetExtractionSuggestions = pgTable(
  'asset_extraction_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id').notNull(),
    quote: text('quote').notNull().default(''),
    segmentOffset: integer('segment_offset'),
    segmentLength: integer('segment_length'),
    objectType: text('object_type').notNull(),
    content: text('content').notNull(),
    category: text('category').notNull().default(''),
    dedupeKey: text('dedupe_key').notNull().default(''),
    status: text('status').notNull().default('pending'),
    reason: text('reason').notNull().default(''),
    sourceChapterTitle: text('source_chapter_title').notNull().default(''),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('asset_extraction_project_idx').on(t.projectId),
    index('asset_extraction_owner_status_idx').on(t.ownerId, t.status),
  ],
);

/** P10.3 作者可控表达偏好：作者级，scope_project_id 为空表示全局。 */
export const stylePreferences = pgTable(
  'style_preferences',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    dimension: text('dimension').notNull(),
    /** observed / preferred / suggested */
    mode: text('mode').notNull().default('suggested'),
    enabled: boolean('enabled').notNull().default(true),
    value: jsonb('value').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    scopeProjectId: uuid('scope_project_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('style_preferences_owner_idx').on(t.ownerId, t.dimension)],
);

/** P10.3 草稿反馈记录：只记录行为，不自动固化偏好。 */
export const styleFeedback = pgTable(
  'style_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id'),
    action: text('action').notNull(),
    preferenceKey: text('preference_key').notNull().default(''),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('style_feedback_project_idx').on(t.projectId),
    index('style_feedback_owner_idx').on(t.ownerId),
  ],
);

/** 作品档案：写完之后的一本书，连到原项目，带 AI 复盘。 */
export const works = pgTable(
  'works',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    title: text('title').notNull(),
    /** 导出快照 / 交付摘要 */
    summary: text('summary').notNull().default(''),
    /** AI 复盘文本，标 source=ai */
    retrospective: text('retrospective').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('works_project_idx').on(t.projectId),
    index('works_owner_idx').on(t.ownerId),
  ],
);

/** 作品指标：手动补录或文件导入，禁止编造平台数据。 */
export const workMetrics = pgTable(
  'work_metrics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workId: uuid('work_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    /** 平台名：手动补录时由用户填 */
    platform: text('platform').notNull(),
    /** 指标名与值 */
    metric: text('metric').notNull(),
    value: text('value').notNull(),
    /** manual | file */
    source: text('source').notNull().default('manual'),
    capturedAt: timestamp('captured_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('work_metrics_work_idx').on(t.workId)],
);

/** 增长实验：单变量实验，记录假设/变量/结果，不编造数据。 */
export const growthExperiments = pgTable(
  'growth_experiments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workId: uuid('work_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    hypothesis: text('hypothesis').notNull(),
    /** 单变量名 */
    variable: text('variable').notNull(),
    result: text('result').notNull().default(''),
    /** planned | running | done */
    status: text('status').notNull().default('planned'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('growth_experiments_work_idx').on(t.workId)],
);

/** LLM 配额：按 owner 统计每日用量与单次上限；自备 Key 不记配额。 */
export const llmQuotas = pgTable(
  'llm_quotas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** 日期 YYYY-MM-DD */
    day: text('day').notNull(),
    /** 当日已用调用次数 */
    used: integer('used').notNull().default(0),
    /** 当日上限（limit 是 SQL 保留字，故列名加 daily_ 前缀） */
    dailyLimit: integer('daily_limit').notNull().default(50),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('llm_quotas_owner_day_unique').on(t.ownerId, t.day)],
);

/**
 * P8.1 额度预留：reserved/committed/refunded/expired 四态，状态迁移走条件 UPDATE。
 * 一次逻辑模型调用一条；跨 UTC 零点退款按本行 day，不按当前日期。
 */
export const llmQuotaReservations = pgTable(
  'llm_quota_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** 占额当日 YYYY-MM-DD */
    day: text('day').notNull(),
    /** keyless（custom 不占额不写本表） */
    kind: text('kind').notNull().default('keyless'),
    /** 可选业务幂等键 */
    reservationKey: text('reservation_key'),
    /** reserved | committed | refunded | expired */
    status: text('status').notNull().default('reserved'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('llm_quota_reservations_owner_day_idx').on(t.ownerId, t.day),
    index('llm_quota_reservations_status_expires_idx').on(t.status, t.expiresAt),
    uniqueIndex('llm_quota_reservations_key_unique')
      .on(t.ownerId, t.reservationKey)
      .where(sql`${t.reservationKey} is not null`),
  ],
);

/**
 * P8.3 服务端幂等记录：owner + operation + opKey 唯一。
 * 同 key 同摘要返回原状态；同 key 不同摘要 409；清理记录不删业务数据。
 */
export const idempotencyOperations = pgTable(
  'idempotency_operations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    operation: text('operation').notNull(),
    opKey: text('op_key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** in_progress | done | failed | cancelled */
    status: text('status').notNull().default('in_progress'),
    taskId: uuid('task_id'),
    resultRef: jsonb('result_ref').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    error: text('error').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('idempotency_operations_unique').on(t.ownerId, t.operation, t.opKey),
    index('idempotency_operations_owner_created_idx').on(t.ownerId, t.createdAt),
  ],
);

/** 项目版本：并发写入比对用，按项目单调递增。 */
export const projectRevisions = pgTable(
  'project_revisions',
  {
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    version: integer('version').notNull().default(0),
    /** 当前驾驶等级与阶段，按 Q7 存这里；默认 L3 */
    driveLevel: text('drive_level').notNull().default('L3'),
    stage: text('stage').notNull().default('conversation'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId] })],
);

/** 自备 LLM Key（决策 Q2 / DEBT-005）：按 owner 一行，密钥只以密文入库，响应不含明文。 */
export const llmSettings = pgTable('llm_settings', {
  ownerId: uuid('owner_id').primaryKey(),
  /** OpenAI 兼容 Base URL */
  baseUrl: text('base_url').notNull().default(''),
  /** AES-256-GCM 密文，明文只在内存里传给模型网关 */
  apiKeyEncrypted: text('api_key_encrypted').notNull().default(''),
  model: text('model').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** P5 规则补充信息（docs/03 第 3.2 条 13 字段）：不动 rules 旧列，独立承载场景/预期/副作用/优先级。 */
export const ruleMeta = pgTable(
  'rule_meta',
  {
    ruleId: uuid('rule_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    articleType: text('article_type').notNull().default(''),
    scene: text('scene').notNull().default(''),
    expected: text('expected').notNull().default(''),
    sideEffect: text('side_effect').notNull().default(''),
    priority: integer('priority').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ruleId, t.ownerId] }),
    index('rule_meta_owner_idx').on(t.ownerId),
  ],
);

/** P5 消融实验主表：一次实验只关一条规则，status 可为 planned/running/done/cancelled。 */
export const ablationExperiments = pgTable(
  'ablation_experiments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    chapterId: uuid('chapter_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    /** P6.1：可选关联作品；为空的旧实验继续可查看，但不计入新结论证据 */
    workId: uuid('work_id'),
    mode: text('mode').notNull().default('single'),
    hypothesis: text('hypothesis').notNull().default(''),
    /** 生成时若检测到目标以外的规则也变了，标 true 且结论不可归因 */
    multiVariable: boolean('multi_variable').notNull().default(false),
    status: text('status').notNull().default('planned'),
    decidedVariant: text('decided_variant').notNull().default(''),
    /** 应用/回滚后的当前落位版本；空表示尚未应用或已回滚 */
    appliedVariant: text('applied_variant').notNull().default(''),
    /** 状态/偏好更新 CAS */
    version: integer('version').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ablation_experiments_owner_path_unique').on(t.id, t.projectId, t.ownerId),
    index('ablation_experiments_project_idx').on(t.projectId),
    index('ablation_experiments_rule_idx').on(t.ruleId),
  ],
);

/** P5 对照版本快照：独立存储，绝不写 chapters。 */
export const ablationVersions = pgTable(
  'ablation_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    experimentId: uuid('experiment_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    /** A=原稿 / B=实验版 / A-applied-before=应用回写前的回滚快照 */
    variant: text('variant').notNull(),
    title: text('title').notNull().default(''),
    claim: text('claim').notNull().default(''),
    body: text('body').notNull().default(''),
    ruleChanges: jsonb('rule_changes').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    trace: jsonb('trace').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('ablation_versions_experiment_owner_idx').on(t.experimentId, t.ownerId),
    index('ablation_versions_project_idx').on(t.projectId),
  ],
);

/** P5 四维评价：每维多行、互不合并，AI 定性结论标 opinionFlag。 */
export const ablationEvaluations = pgTable(
  'ablation_evaluations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    experimentId: uuid('experiment_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    dimension: text('dimension').notNull(),
    /** ai / author / platform */
    source: text('source').notNull(),
    summary: text('summary').notNull().default(''),
    evidence: jsonb('evidence').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** true = model-opinion，必须附 evidence，不能冒充客观结论 */
    opinionFlag: boolean('opinion_flag').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('ablation_evaluations_experiment_owner_idx').on(t.experimentId, t.ownerId)],
);

/** P5 用户偏好：一作者一书一规则只保留一条当前态，历史从实验表回溯。 */
export const rulePreferences = pgTable(
  'rule_preferences',
  {
    projectId: uuid('project_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    /** keep / drop / undecided */
    preference: text('preference').notNull().default('undecided'),
    experimentId: uuid('experiment_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.ruleId, t.ownerId] })],
);

/**
 * P6-2 写作上下文快照：append-only。用户纠正后新增快照并用 supersedes_id 指向旧快照，
 * 旧快照与原话都保留，绝不物理覆盖。payload 存确定性组装的上下文，不存明文 Key。
 */
export const writingContextSnapshots = pgTable(
  'writing_context_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** capture/draft/review/outline/resume 等任务类型 */
    stage: text('stage').notNull(),
    /** payload 的确定性哈希，便于去重与溯源 */
    contextHash: text('context_hash').notNull(),
    /** 纠正/覆盖时指向上一版快照；空表示首版 */
    supersedesId: uuid('supersedes_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** P8.10：本快照归属的逻辑轮次 */
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('writing_context_snapshots_owner_project_idx').on(t.ownerId, t.projectId),
    index('writing_context_snapshots_supersedes_idx').on(t.supersedesId),
  ],
);

/** P6-2 角色间结构化交接：append-only，只读前序，不改历史。 */
export const agentHandoffs = pgTable(
  'agent_handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    taskId: uuid('task_id').notNull(),
    fromRole: text('from_role').notNull(),
    toRole: text('to_role').notNull(),
    intent: text('intent').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** P8.10：本交接归属的逻辑轮次 */
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('agent_handoffs_owner_project_idx').on(t.ownerId, t.projectId),
    index('agent_handoffs_task_idx').on(t.taskId),
  ],
);

/**
 * P6-2 模型调用审计：只记哈希与用量，不存明文 Key、不存完整 Prompt。
 * 一次逻辑调用可能因重试产生多行，用 attempt 序号标识。
 */
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** draft / ablation-diff / retrospective 等用途 */
    purpose: text('purpose').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    /** 对 messages 的确定性哈希，不存明文 */
    promptHash: text('prompt_hash').notNull(),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** success / call_failed / empty_content / business_invalid / unconfigured */
    status: text('status').notNull(),
    errorKind: text('error_kind'),
    usage: jsonb('usage').$type<Record<string, unknown>>(),
    latencyMs: integer('latency_ms').notNull().default(0),
    attempt: integer('attempt').notNull().default(1),
    taskId: uuid('task_id'),
    /** P8.1：本次逻辑调用对应的配额预留 */
    reservationId: uuid('reservation_id'),
    /** P8.10：本调用归属的逻辑轮次 */
    turnId: uuid('turn_id'),
    /** P9.6：发起本次调用的 Agent 角色；旧行为空 */
    agentRole: text('agent_role'),
    /** P9.6：Prompt/任务说明版本，供回归对比 */
    promptVersion: text('prompt_version'),
    /** P9.6：token 用量估算，不是金额（无可信价格表不编造费用） */
    tokenEstimate: integer('token_estimate').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('llm_calls_owner_project_idx').on(t.ownerId, t.projectId),
    index('llm_calls_task_idx').on(t.taskId),
    index('llm_calls_role_idx').on(t.ownerId, t.agentRole, t.createdAt),
  ],
);

/**
 * P6-3 消融实验溯源：一实验一条，只读审计。
 * 不参与也不改变 P5 apply/restore 的 CAS 与快照路径。
 */
export const ablationProvenance = pgTable(
  'ablation_provenance',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    experimentId: uuid('experiment_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    /** 生成版本 B 时用的模型与提示哈希；不存完整 Prompt 与明文 Key */
    model: text('model').notNull().default(''),
    provider: text('provider').notNull().default(''),
    promptHash: text('prompt_hash').notNull().default(''),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** 目标规则改前/改后状态，用于核对是否只动一条 */
    ruleBefore: jsonb('rule_before').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    ruleAfter: jsonb('rule_after').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** 上下文哈希与生成条件摘要 */
    conditions: jsonb('conditions').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** ok / degraded / failed */
    generationStatus: text('generation_status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ablation_provenance_experiment_unique').on(t.experimentId, t.ownerId),
    index('ablation_provenance_owner_project_idx').on(t.ownerId, t.projectId),
  ],
);

/**
 * P6-3 规则结论状态：独立证据状态，只前进不后退。
 * 不写 decidedVariant、不写 rule_preferences——不改变 P5「偏好只由 preference 写、complete 只标完成」语义。
 */
export const ablationConclusions = pgTable(
  'ablation_conclusions',
  {
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ruleId: uuid('rule_id').notNull(),
    /** pending → preliminary → supported → long_term */
    status: text('status').notNull().default('pending'),
    evidenceCount: integer('evidence_count').notNull().default(0),
    summary: text('summary').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.projectId, t.ruleId] })],
);

/* ------------------------------------------------------------------ *
 * UX-7.1：首轮启动状态与幂等。纯追加；老项目没有 first-run 行即无需自动首轮。
 * ------------------------------------------------------------------ */

export const FIRST_RUN_STATUSES = ['pending', 'processing', 'completed', 'failed'] as const;
export type FirstRunStatus = (typeof FIRST_RUN_STATUSES)[number];

/**
 * 一本书最多一条首轮状态行。openingText 是作者首句的持久化副本，
 * 即使 messages 写入失败也能在重试时原样落回消息流。
 */
export const projectFirstRuns = pgTable(
  'project_first_runs',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').notNull(),
    status: text('status').$type<FirstRunStatus>().notNull().default('pending'),
    openingText: text('opening_text').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    taskId: uuid('task_id'),
    attempts: integer('attempts').notNull().default(0),
    version: integer('version').notNull().default(0),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    error: text('error').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('project_first_runs_owner_idx').on(t.ownerId),
    uniqueIndex('project_first_runs_idempotency_unique').on(t.projectId, t.idempotencyKey),
    check('project_first_runs_status_check', sql`${t.status} in ('pending', 'processing', 'completed', 'failed')`),
    check('project_first_runs_opening_text_check', sql`btrim(${t.openingText}) <> ''`),
  ],
);

/** UX-7.3 采纳记录预留：本期只建表，不接采纳流程。 */
export const draftAdoptions = pgTable(
  'draft_adoptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id').notNull(),
    messageId: uuid('message_id').notNull(),
    dedupeKey: text('dedupe_key').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('draft_adoptions_project_chapter_message_unique').on(t.projectId, t.chapterId, t.messageId),
    index('draft_adoptions_owner_project_idx').on(t.ownerId, t.projectId),
  ],
);

/**
 * P8.5 章节版本历史：append-only。每次正文/要点变更写一行，旧版本永不覆盖。
 * 恢复历史内容不是回滚，而是以新版本号再写一行，审计链完整。
 */
export const chapterVersions = pgTable(
  'chapter_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    contentVersion: integer('content_version').notNull(),
    title: text('title').notNull().default(''),
    claim: text('claim').notNull().default(''),
    body: text('body').notNull().default(''),
    gap: text('gap').notNull().default(''),
    /** save | draft-adopt | restore | outline-apply */
    changeKind: text('change_kind').notNull().default('save'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('chapter_versions_chapter_idx').on(t.chapterId, t.contentVersion),
    index('chapter_versions_project_idx').on(t.projectId),
    uniqueIndex('chapter_versions_chapter_version_unique').on(t.chapterId, t.contentVersion),
  ],
);

/** P8.4 删除审计：最小元数据，不含正文/密钥/Prompt。 */
export const projectDeletionEvents = pgTable(
  'project_deletion_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    action: text('action').notNull(),
    reason: text('reason').notNull().default(''),
    tableCounts: jsonb('table_counts').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('project_deletion_events_owner_idx').on(t.ownerId, t.createdAt)],
);

export type ProjectRow = typeof projects.$inferSelect;
export type ChapterRow = typeof chapters.$inferSelect;
export type InterviewRow = typeof interviews.$inferSelect;
export type AuditRow = typeof audits.$inferSelect;
export type RuleRow = typeof rules.$inferSelect;
export type ProjectRuleRow = typeof projectRules.$inferSelect;
export type RuleJudgmentRow = typeof ruleJudgments.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type AgentTaskRow = typeof agentTasks.$inferSelect;
export type IdeaCardRow = typeof ideaCards.$inferSelect;
export type OutlineProposalRow = typeof outlineProposals.$inferSelect;
/** 完整行（含 P9 同步字段），供直接读表使用。 */
export type KnowledgeSourceFullRow = typeof knowledgeSources.$inferSelect;
/**
 * 兼容旧仓储的安全行形状：listKnowledgeSources 显式 select 的列集不含 P9 同步字段，
 * 保持该导出类型不变可避免旧调用方误以为安全视图已经下发同步状态。
 */
export type KnowledgeSourceRow = Omit<
  KnowledgeSourceFullRow,
  'syncStatus' | 'syncError' | 'lastSyncedAt' | 'sourceTime'
>;
/**
 * P9.1 思想教练候选问题：模型候选与作者确认分离。
 * 候选不自动成为作者观点，作者确认后才落 idea_cards。
 */
export const coachQuestions = pgTable(
  'coach_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    text: text('text').notNull(),
    contextRefs: jsonb('context_refs').$type<unknown>().notNull().default(sql`'[]'::jsonb`),
    reason: text('reason').notNull().default(''),
    /** ai=模型候选 / rule=确定性降级题库 */
    source: text('source').notNull().default('rule'),
    /** pending | confirmed | rejected | expired */
    status: text('status').notNull().default('pending'),
    confirmedCardId: uuid('confirmed_card_id'),
    dedupeKey: text('dedupe_key').notNull().default(''),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('coach_questions_owner_project_idx').on(t.ownerId, t.projectId),
    index('coach_questions_status_idx').on(t.projectId, t.status),
    index('coach_questions_dedupe_idx').on(t.ownerId, t.projectId, t.dedupeKey),
  ],
);

/**
 * P9.5 批判编辑审查意见：句段定位 + 分类 + 作者处置，与确定性门禁分开保存。
 */
export const reviewComments = pgTable(
  'review_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    chapterId: uuid('chapter_id'),
    segmentOffset: integer('segment_offset'),
    segmentLength: integer('segment_length'),
    quote: text('quote').notNull().default(''),
    /** fact/evidence/logic/expression/preference */
    category: text('category').notNull(),
    /** rule=确定性门禁 / ai=模型审查 */
    source: text('source').notNull(),
    text: text('text').notNull(),
    /** pending/accepted/rejected/deferred */
    decision: text('decision').notNull().default('pending'),
    rejectReason: text('reject_reason').notNull().default(''),
    turnId: uuid('turn_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('review_comments_owner_project_idx').on(t.ownerId, t.projectId),
    index('review_comments_chapter_idx').on(t.projectId, t.chapterId),
    index('review_comments_decision_idx').on(t.projectId, t.decision),
  ],
);

export type ReviewCommentRow = typeof reviewComments.$inferSelect;
export type CoachQuestionRow = typeof coachQuestions.$inferSelect;
export type KnowledgeChunkRow = typeof knowledgeChunks.$inferSelect;
export type StyleProfileRow = typeof styleProfiles.$inferSelect;
export type WorkRow = typeof works.$inferSelect;
export type WorkMetricRow = typeof workMetrics.$inferSelect;
export type GrowthExperimentRow = typeof growthExperiments.$inferSelect;
export type LlmQuotaRow = typeof llmQuotas.$inferSelect;
export type LlmQuotaReservationRow = typeof llmQuotaReservations.$inferSelect;
export type IdempotencyOperationRow = typeof idempotencyOperations.$inferSelect;
export type ChapterVersionRow = typeof chapterVersions.$inferSelect;
export type ProjectDeletionEventRow = typeof projectDeletionEvents.$inferSelect;
export type ProjectRevisionRow = typeof projectRevisions.$inferSelect;
export type LlmSettingRow = typeof llmSettings.$inferSelect;
export type RuleMetaRow = typeof ruleMeta.$inferSelect;
export type AblationExperimentRow = typeof ablationExperiments.$inferSelect;
export type AblationVersionRow = typeof ablationVersions.$inferSelect;
export type AblationEvaluationRow = typeof ablationEvaluations.$inferSelect;
export type RulePreferenceRow = typeof rulePreferences.$inferSelect;
export type WritingContextSnapshotRow = typeof writingContextSnapshots.$inferSelect;
export type AgentHandoffRow = typeof agentHandoffs.$inferSelect;
export type LlmCallRow = typeof llmCalls.$inferSelect;
export type AblationProvenanceRow = typeof ablationProvenance.$inferSelect;
export type AblationConclusionRow = typeof ablationConclusions.$inferSelect;
export type ProjectFirstRunRow = typeof projectFirstRuns.$inferSelect;
export type DraftAdoptionRow = typeof draftAdoptions.$inferSelect;
export type IdeaRelationRow = typeof ideaRelations.$inferSelect;
export type AssetExtractionSuggestionRow = typeof assetExtractionSuggestions.$inferSelect;
export type StylePreferenceRow = typeof stylePreferences.$inferSelect;
export type StyleFeedbackRow = typeof styleFeedback.$inferSelect;
