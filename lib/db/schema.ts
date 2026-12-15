import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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
import type {
  Audience,
  SnapshotRule,
  SnapshotTool,
  TaskConstraints,
  WritingTaskProfile,
} from '@/lib/p11/profile';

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
    /** argument/structure/source/general；旧行默认 general */
    relationSemantic: text('relation_semantic').notNull().default('general'),
    fromEndpointId: uuid('from_endpoint_id'),
    toEndpointId: uuid('to_endpoint_id'),
    originProjectId: uuid('origin_project_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idea_relations_project_idx').on(t.projectId),
    index('idea_relations_from_idx').on(t.ownerId, t.fromIdeaId),
    index('idea_relations_to_idx').on(t.ownerId, t.toIdeaId),
    index('idea_relations_status_idx').on(t.ownerId, t.status),
    index('idea_relations_semantic_idx').on(t.ownerId, t.relationSemantic),
    index('idea_relations_origin_project_idx').on(t.ownerId, t.originProjectId),
  ],
);

/** P11.4a 关系端点：两端可指任意知识对象，并保留版本/哈希/偏移定位。 */
export const relationEndpoints = pgTable(
  'relation_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    relationId: uuid('relation_id').notNull(),
    /** from | to */
    side: text('side').notNull(),
    /** idea_card | knowledge_source | knowledge_chunk | message | output_block */
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    targetProjectId: uuid('target_project_id'),
    sourceRef: text('source_ref').notNull().default(''),
    versionId: uuid('version_id'),
    contentHash: text('content_hash').notNull().default(''),
    offset: integer('offset'),
    length: integer('length'),
    snapshotText: text('snapshot_text').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('relation_endpoints_relation_side_unique').on(t.relationId, t.side),
    index('relation_endpoints_owner_target_idx').on(t.ownerId, t.targetKind, t.targetId),
    index('relation_endpoints_owner_relation_idx').on(t.ownerId, t.relationId),
    index('relation_endpoints_target_project_idx').on(t.ownerId, t.targetProjectId),
  ],
);

/** P11.4a 确认事件：关系确认只能引用真实消息/操作/导入，且 owner/project 必须匹配。 */
export const confirmationEvents = pgTable(
  'confirmation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** NULL=作者级最小审计，项目删除时只清 source_ref 不删行 */
    projectId: uuid('project_id'),
    /** message | action | import */
    eventType: text('event_type').notNull(),
    sourceRef: text('source_ref').notNull(),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    payloadHash: text('payload_hash').notNull().default(''),
  },
  (t) => [
    index('confirmation_events_owner_project_idx').on(t.ownerId, t.projectId),
    index('confirmation_events_source_ref_idx').on(t.ownerId, t.sourceRef),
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
    /** P11.4a 来源定位：旧行全空表示来源待核验。 */
    sourceVersionId: uuid('source_version_id'),
    contentHash: text('content_hash'),
    offset: integer('offset'),
    length: integer('length'),
    dedupeHash: text('dedupe_hash'),
    outputId: uuid('output_id'),
    blockId: uuid('block_id'),
    sourceKind: text('source_kind'),
    generationSource: text('generation_source'),
    generationSnapshotId: uuid('generation_snapshot_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('asset_extraction_project_idx').on(t.projectId),
    index('asset_extraction_owner_status_idx').on(t.ownerId, t.status),
    index('asset_extraction_dedupe_hash_idx').on(t.ownerId, t.dedupeHash),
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
    /** P11.4a 多维作用域；旧行全空=全局，status=preferred 仅表示未降级。 */
    scopeForm: text('scope_form'),
    scopePurpose: text('scope_purpose'),
    scopeChannelFamily: text('scope_channel_family'),
    scopeOutputId: uuid('scope_output_id'),
    status: text('status').notNull().default('preferred'),
    sourceEventId: uuid('source_event_id'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('style_preferences_owner_idx').on(t.ownerId, t.dimension),
    uniqueIndex('style_preferences_owner_dimension_scope_v2_unique').on(
      t.ownerId,
      t.dimension,
      sql`coalesce(${t.scopeProjectId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${t.scopeForm}, '')`,
      sql`coalesce(${t.scopePurpose}, '')`,
      sql`coalesce(${t.scopeChannelFamily}, '')`,
      sql`coalesce(${t.scopeOutputId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    ),
  ],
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
    /** P11.5：rule / purpose / channel / multi_factor；旧行保持 rule */
    experimentType: text('experiment_type').notNull().default('rule'),
    /** P11.5：本次对照生成时的解析快照，缺失表示旧 A/B 实验 */
    snapshotId: uuid('snapshot_id'),
    rubricVersion: text('rubric_version'),
    /** P11.5：form/purpose/channelFamily/ruleSetHash/model 与基线 */
    conditionJson: jsonb('condition_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** P11.5：同一配对组下的多次生成共享此 id */
    pairedGroupId: uuid('paired_group_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('ablation_experiments_owner_path_unique').on(t.id, t.projectId, t.ownerId),
    index('ablation_experiments_project_idx').on(t.projectId),
    index('ablation_experiments_rule_idx').on(t.ruleId),
    index('ablation_experiments_paired_group_idx').on(t.ownerId, t.pairedGroupId),
    index('ablation_experiments_type_idx').on(t.ownerId, t.experimentType),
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

/* ------------------------------------------------------------------ *
 * P11.1 写作输出领域模型（纯追加）。Project 仍是思想工作空间；
 * 一个 Project 可有多个独立 WritingOutput。快照只 INSERT，禁止 UPDATE。
 * ------------------------------------------------------------------ */

/** 一个项目下的具体交付物；与 works 档案完全独立，历史 chapters 不回填。 */
export const writingOutputs = pgTable(
  'writing_outputs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    title: text('title').notNull(),
    contentForm: text('content_form').notNull().default('long_form'),
    primaryPurpose: text('primary_purpose').notNull().default('share'),
    secondaryPurpose: text('secondary_purpose'),
    channelFamily: text('channel_family').notNull().default('general'),
    channelProfileId: uuid('channel_profile_id'),
    channelProfileVersion: text('channel_profile_version'),
    audience: jsonb('audience').$type<Audience>().notNull(),
    taskConstraints: jsonb('task_constraints').$type<TaskConstraints>().notNull(),
    /** draft | writing | auditing | done | archived */
    workflowStatus: text('workflow_status').notNull().default('draft'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** 仅当前展示指针；历史快照由 output_blocks 与实验独立引用 */
    latestResolvedProfileId: uuid('latest_resolved_profile_id'),
    /** P12.4 主选题指针（可空）；旧作品与直接创作的任务保持 NULL。 */
    primaryTopicId: uuid('primary_topic_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('writing_outputs_owner_project_idx').on(t.ownerId, t.projectId),
    index('writing_outputs_owner_form_idx').on(t.ownerId, t.contentForm),
    index('writing_outputs_owner_status_idx').on(t.ownerId, t.workflowStatus),
    check(
      'writing_outputs_form_check',
      sql`${t.contentForm} in ('long_form', 'spoken_script', 'course', 'research_document')`,
    ),
    check(
      'writing_outputs_purpose_check',
      sql`${t.primaryPurpose} in ('share', 'explain', 'persuade', 'teach', 'convert', 'research')`,
    ),
  ],
);

/** 输出正文块：同一 ordinal 每次保存新增 content_version，不覆盖历史。 */
export const outputBlocks = pgTable(
  'output_blocks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    outputId: uuid('output_id').notNull(),
    projectId: uuid('project_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    blockType: text('block_type').notNull(),
    title: text('title').notNull().default(''),
    content: text('content').notNull().default(''),
    plainText: text('plain_text').notNull().default(''),
    structured: jsonb('structured').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    contentVersion: integer('content_version').notNull().default(1),
    /** 该块版本生成时冻结的快照；历史版本不随当前指针改变 */
    resolvedProfileSnapshotId: uuid('resolved_profile_snapshot_id'),
    sourceRefs: jsonb('source_refs').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** user | ai */
    createdBy: text('created_by').notNull().default('user'),
    confirmedBy: text('confirmed_by'),
    turnId: uuid('turn_id'),
    contentHash: text('content_hash').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('output_blocks_version_unique').on(t.outputId, t.contentVersion, t.ordinal),
    index('output_blocks_owner_output_ordinal_idx').on(t.ownerId, t.outputId, t.ordinal),
    index('output_blocks_snapshot_idx').on(t.outputId, t.resolvedProfileSnapshotId),
  ],
);

/** 可编辑的 Profile 定义；改配置写新 version，不覆盖旧定义。 */
export const writingTaskProfiles = pgTable(
  'writing_task_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    outputId: uuid('output_id').notNull(),
    projectId: uuid('project_id').notNull(),
    profileJson: jsonb('profile_json').$type<WritingTaskProfile>().notNull(),
    version: integer('version').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('writing_task_profiles_output_version_unique').on(t.outputId, t.version),
    index('writing_task_profiles_owner_output_idx').on(t.ownerId, t.outputId),
  ],
);

/** 生成/审校时一次冻结的解析结果；数据库触发器禁止 UPDATE。 */
export const resolvedProfileSnapshots = pgTable(
  'resolved_profile_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** 消融对照实验可创建无输出快照 */
    outputId: uuid('output_id'),
    profileJson: jsonb('profile_json').$type<WritingTaskProfile>().notNull(),
    rulesJson: jsonb('rules_json').$type<SnapshotRule[]>().notNull().default(sql`'[]'::jsonb`),
    toolsJson: jsonb('tools_json').$type<SnapshotTool[]>().notNull().default(sql`'[]'::jsonb`),
    workflowVersion: text('workflow_version').notNull().default('p11.1-default'),
    outputSchemaVersion: text('output_schema_version').notNull().default('p11.1'),
    rubricVersion: text('rubric_version').notNull().default('unset'),
    promptVersion: text('prompt_version').notNull().default('p11.1'),
    modelName: text('model_name').notNull().default(''),
    modelConfigVersion: text('model_config_version').notNull().default(''),
    generationParams: jsonb('generation_params')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('resolved_profile_snapshots_owner_output_idx').on(t.ownerId, t.outputId),
    index('resolved_profile_snapshots_created_idx').on(t.ownerId, t.createdAt),
  ],
);

/** 渠道族的平台规格档案；owner_id 为空表示系统内置，带来源与核验日期。 */
export const channelProfiles = pgTable(
  'channel_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id'),
    family: text('family').notNull(),
    platformKey: text('platform_key').notNull(),
    version: text('version').notNull(),
    specJson: jsonb('spec_json').$type<Record<string, unknown>>().notNull(),
    source: text('source').notNull().default(''),
    sourceUrl: text('source_url').notNull().default(''),
    effectiveDate: timestamp('effective_date', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('channel_profiles_owner_family_idx').on(t.ownerId, t.family, t.platformKey),
    uniqueIndex('channel_profiles_owner_version_unique')
      .on(t.ownerId, t.family, t.platformKey, t.version)
      .where(sql`${t.ownerId} is not null`),
  ],
);

/* ------------------------------------------------------------------ *
 * P11.2 规则适用范围 / 工具注册表。规则与工具定义是作者或系统级资产，
 * tool_selections 才是项目作用域（随项目删除）；种子按 owner 惰性写入。
 * ------------------------------------------------------------------ */

/** 每条规则的适用范围与强度；旧规则无此行时按全范围、soft、可启停处理。 */
export const ruleApplicabilities = pgTable(
  'rule_applicabilities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id'),
    /** 规则主键：预置规则用稳定 key，自定义规则用 rules.id（uuid）。 */
    ruleId: text('rule_id').notNull(),
    formScope: text('form_scope').array().notNull().default(sql`'{}'::text[]`),
    purposeScope: text('purpose_scope').array().notNull().default(sql`'{}'::text[]`),
    channelScope: text('channel_scope').array().notNull().default(sql`'{}'::text[]`),
    stageScope: text('stage_scope').array().notNull().default(sql`'{}'::text[]`),
    strength: text('strength').notNull().default('soft'),
    sourceType: text('source_type').notNull().default('author'),
    contentHash: text('content_hash').notNull().default(''),
    version: text('version').notNull().default('1'),
    canDisable: boolean('can_disable').notNull().default(true),
    conflictNote: text('conflict_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('rule_applicabilities_owner_rule_unique')
      .on(t.ownerId, t.ruleId)
      .where(sql`${t.ownerId} is not null`),
    uniqueIndex('rule_applicabilities_system_rule_unique')
      .on(t.ruleId)
      .where(sql`${t.ownerId} is null`),
    check('rule_applicabilities_strength_check', sql`${t.strength} in ('hard', 'soft')`),
    check(
      'rule_applicabilities_source_check',
      sql`${t.sourceType} in ('system', 'book', 'author', 'channel')`,
    ),
  ],
);

/** 工具定义（只做元数据，不执行）；owner 为空表示系统内置。 */
export const toolDefinitions = pgTable(
  'tool_definitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id'),
    toolKey: text('tool_key').notNull(),
    version: text('version').notNull().default('1'),
    displayName: text('display_name').notNull().default(''),
    formScope: text('form_scope').array().notNull().default(sql`'{}'::text[]`),
    purposeScope: text('purpose_scope').array().notNull().default(sql`'{}'::text[]`),
    channelScope: text('channel_scope').array().notNull().default(sql`'{}'::text[]`),
    stageScope: text('stage_scope').array().notNull().default(sql`'{}'::text[]`),
    minDriveLevel: integer('min_drive_level').notNull().default(0),
    costLevel: text('cost_level').notNull().default('none'),
    usesLlm: boolean('uses_llm').notNull().default(false),
    hasSideEffect: boolean('has_side_effect').notNull().default(false),
    inputSchema: jsonb('input_schema').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    outputSchema: jsonb('output_schema').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    failureFallback: text('failure_fallback').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('tool_definitions_owner_key_version_unique')
      .on(t.ownerId, t.toolKey, t.version)
      .where(sql`${t.ownerId} is not null`),
    uniqueIndex('tool_definitions_system_key_version_unique')
      .on(t.toolKey, t.version)
      .where(sql`${t.ownerId} is null`),
    check('tool_definitions_cost_check', sql`${t.costLevel} in ('none', 'low', 'medium', 'high')`),
    check('tool_definitions_drive_check', sql`${t.minDriveLevel} between 0 and 4`),
  ],
);

/** 一次快照实际选用的工具记录；随项目删除，与工具定义分离。 */
export const toolSelections = pgTable(
  'tool_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    snapshotId: uuid('snapshot_id').notNull(),
    toolKey: text('tool_key').notNull(),
    version: text('version').notNull(),
    reason: text('reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('tool_selections_snapshot_tool_unique').on(t.snapshotId, t.toolKey),
    index('tool_selections_owner_project_idx').on(t.ownerId, t.projectId),
  ],
);

/** 形态到工作流/输出 Schema 的版本映射；owner 为空表示系统内置。 */
export const workflowDefinitions = pgTable(
  'workflow_definitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id'),
    workflowKey: text('workflow_key').notNull(),
    version: text('version').notNull().default('1'),
    formScope: text('form_scope').array().notNull().default(sql`'{}'::text[]`),
    stageSequence: jsonb('stage_sequence').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    outputSchemaVersion: text('output_schema_version').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('workflow_definitions_owner_key_version_unique')
      .on(t.ownerId, t.workflowKey, t.version)
      .where(sql`${t.ownerId} is not null`),
    uniqueIndex('workflow_definitions_system_key_version_unique')
      .on(t.workflowKey, t.version)
      .where(sql`${t.ownerId} is null`),
  ],
);

export type RuleApplicabilityRow = typeof ruleApplicabilities.$inferSelect;
export type ToolDefinitionRow = typeof toolDefinitions.$inferSelect;
export type ToolSelectionRow = typeof toolSelections.$inferSelect;
export type WorkflowDefinitionRow = typeof workflowDefinitions.$inferSelect;

export type WritingOutputRow = typeof writingOutputs.$inferSelect;
export type OutputBlockRow = typeof outputBlocks.$inferSelect;
export type WritingTaskProfileRow = typeof writingTaskProfiles.$inferSelect;
export type ResolvedProfileSnapshotRow = typeof resolvedProfileSnapshots.$inferSelect;
export type ChannelProfileRow = typeof channelProfiles.$inferSelect;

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
export type RelationEndpointRow = typeof relationEndpoints.$inferSelect;
export type ConfirmationEventRow = typeof confirmationEvents.$inferSelect;
export type AssetExtractionSuggestionRow = typeof assetExtractionSuggestions.$inferSelect;
export type StylePreferenceRow = typeof stylePreferences.$inferSelect;
export type StyleFeedbackRow = typeof styleFeedback.$inferSelect;

/* ------------------------------------------------------------------ *
 * P11.5 任务评价体系与多维消融：四层 Rubric、逐项评价结果、配对盲评。
 * 评价只逐项写 verdict + 证据，不产生总分；旧 ablation_evaluations 保持原样。
 * ------------------------------------------------------------------ */

/** 四层准则库：owner_id 为空表示系统内置；唯一键按 (owner, level, key, version)。 */
export const evaluationRubrics = pgTable(
  'evaluation_rubrics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 空 = 系统内置，所有作者共享 */
    ownerId: uuid('owner_id'),
    /** universal | form | purpose | channel */
    level: text('level').notNull(),
    rubricKey: text('rubric_key').notNull(),
    criteriaJson: jsonb('criteria_json')
      .$type<Array<{ key: string; label: string; description: string; evidenceRequired: boolean }>>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('evaluation_rubrics_scope_unique').on(
      sql`coalesce(${t.ownerId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.level,
      t.rubricKey,
      t.version,
    ),
    index('evaluation_rubrics_owner_level_idx').on(t.ownerId, t.level),
  ],
);

/** 逐项评价结果：一行一个准则 + verdict；source 区分 ai / author / reader / platform。 */
export const evaluationResults = pgTable(
  'evaluation_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    outputId: uuid('output_id').notNull(),
    blockId: uuid('block_id'),
    snapshotId: uuid('snapshot_id'),
    rubricId: uuid('rubric_id').notNull(),
    criterionKey: text('criterion_key').notNull(),
    /** ai | author | reader | platform */
    source: text('source').notNull(),
    resultText: text('result_text').notNull().default(''),
    /** pass | fail | warn | not_applicable */
    verdict: text('verdict').notNull(),
    evidenceRefs: jsonb('evidence_refs').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('evaluation_results_owner_output_idx').on(t.ownerId, t.outputId),
    index('evaluation_results_owner_snapshot_idx').on(t.ownerId, t.snapshotId),
    index('evaluation_results_owner_project_idx').on(t.ownerId, t.projectId),
  ],
);

/** 配对盲评记录：只记别名与作者录入的分数，不做自动评分。 */
export const blindReviews = pgTable(
  'blind_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    pairedGroupId: uuid('paired_group_id').notNull(),
    outputId: uuid('output_id').notNull(),
    reviewerAlias: text('reviewer_alias').notNull(),
    /** author | reader | platform */
    source: text('source').notNull(),
    scoresJson: jsonb('scores_json').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('blind_reviews_owner_group_idx').on(t.ownerId, t.pairedGroupId),
    index('blind_reviews_owner_output_idx').on(t.ownerId, t.outputId),
  ],
);

export type EvaluationRubricRow = typeof evaluationRubrics.$inferSelect;
export type EvaluationResultRow = typeof evaluationResults.$inferSelect;
export type BlindReviewRow = typeof blindReviews.$inferSelect;

// ---- P12 选题发现与创作引导（0018_p12_topics.sql）----

/** 选题：owner 级，raw_input 原文不可被 AI 覆盖；archived_at 为软删除态。 */
export const topics = pgTable(
  'topics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    rawInput: text('raw_input').notNull(),
    title: text('title').notNull().default(''),
    summary: text('summary').notNull().default(''),
    coreQuestion: text('core_question').notNull().default(''),
    coreAngle: text('core_angle').notNull().default(''),
    intendedAudience: text('intended_audience').notNull().default(''),
    valueProposition: text('value_proposition').notNull().default(''),
    /** P16：首次主题采访绑定到的项目；NULL=历史选题尚未绑定，不推断跨项目归属 */
    scopeProjectId: uuid('scope_project_id'),
    /** inbox | developing | selected | in_progress | paused | archived */
    status: text('status').notNull().default('inbox'),
    primaryPurpose: text('primary_purpose'),
    suggestedContentForms: text('suggested_content_forms').array().notNull().default(sql`'{}'::text[]`),
    suggestedChannels: text('suggested_channels').array().notNull().default(sql`'{}'::text[]`),
    /** manual_capture | personal_knowledge | knowledge_gap | work_derivative | user_prompted | external_research */
    sourceType: text('source_type').notNull().default('manual_capture'),
    sourceRefs: jsonb('source_refs').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceGaps: text('evidence_gaps').array().notNull().default(sql`'{}'::text[]`),
    ownerConfirmedFields: text('owner_confirmed_fields').array().notNull().default(sql`'{}'::text[]`),
    dedupeHash: text('dedupe_hash').notNull().default(''),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('topics_owner_status_idx').on(t.ownerId, t.status),
    index('topics_owner_scope_project_idx').on(t.ownerId, t.scopeProjectId),
    index('topics_owner_updated_idx').on(t.ownerId, t.updatedAt),
    check(
      'topics_status_check',
      sql`${t.status} in ('inbox','developing','selected','in_progress','paused','archived')`,
    ),
  ],
);

/** 选题 ↔ 写作任务：一个选题多个任务、一个任务一个主选题（is_primary 唯一）。 */
export const topicTaskLinks = pgTable(
  'topic_task_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    topicId: uuid('topic_id').notNull(),
    outputId: uuid('output_id').notNull(),
    isPrimary: boolean('is_primary').notNull().default(false),
    sourceSnapshot: jsonb('source_snapshot').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('topic_task_links_topic_output_unique').on(t.topicId, t.outputId),
    uniqueIndex('topic_task_links_one_primary').on(t.topicId).where(sql`${t.isPrimary}`),
    index('topic_task_links_owner_idx').on(t.ownerId, t.outputId),
  ],
);

export type TopicRow = typeof topics.$inferSelect;
export type TopicTaskLinkRow = typeof topicTaskLinks.$inferSelect;

/** P12.2 选题分析运行：每次冻结规则版本与提案，不覆盖作者原文。 */
export const topicAnalysisRuns = pgTable(
  'topic_analysis_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    topicId: uuid('topic_id').notNull(),
    /** topic_discovery | topic_evaluation | topic_development | research */
    stage: text('stage').notNull(),
    proposalJson: jsonb('proposal_json').$type<Record<string, unknown>>().notNull(),
    appliedRules: jsonb('applied_rules').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    promptVersion: text('prompt_version').notNull().default('p12.2-default'),
    modelName: text('model_name').notNull().default(''),
    turns: integer('turns').notNull().default(1),
    /** pending | running | done | failed | cancelled */
    status: text('status').notNull().default('done'),
    errorKind: text('error_kind').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('topic_analysis_runs_owner_topic_idx').on(t.ownerId, t.topicId),
    index('topic_analysis_runs_owner_created_idx').on(t.ownerId, t.createdAt),
  ],
);

export type TopicAnalysisRunRow = typeof topicAnalysisRuns.$inferSelect;

/** P12.3 选题发现运行：request_key 幂等，状态明确，不无限停在 running。 */
export const topicDiscoveryRuns = pgTable(
  'topic_discovery_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    requestKey: text('request_key').notNull(),
    focus: text('focus').notNull().default(''),
    audience: text('audience').notNull().default(''),
    /** pending | running | done | failed | cancelled */
    status: text('status').notNull().default('pending'),
    errorKind: text('error_kind').notNull().default(''),
    promptVersion: text('prompt_version').notNull().default('p12.3-deterministic-v1'),
    modelName: text('model_name').notNull().default(''),
    resultCount: integer('result_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('topic_discovery_runs_owner_key_unique').on(t.ownerId, t.requestKey),
    index('topic_discovery_runs_owner_created_idx').on(t.ownerId, t.createdAt),
  ],
);

/** P12.3 临时推荐：保存前不进选题库；只有 saved 才创建 Topic。 */
export const topicRecommendations = pgTable(
  'topic_recommendations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    runId: uuid('run_id').notNull(),
    title: text('title').notNull(),
    why: text('why').notNull().default(''),
    angle: text('angle').notNull().default(''),
    sourcesJson: jsonb('sources_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceBaseJson: jsonb('evidence_base_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceGapsJson: jsonb('evidence_gaps_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    claimsJson: jsonb('claims_json').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    suggestedProfilesJson: jsonb('suggested_profiles_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    /** suggested | saved | ignored | duplicate */
    status: text('status').notNull().default('suggested'),
    feedback: text('feedback').notNull().default(''),
    duplicateOf: uuid('duplicate_of'),
    savedTopicId: uuid('saved_topic_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('topic_recommendations_owner_run_idx').on(t.ownerId, t.runId),
    index('topic_recommendations_owner_status_idx').on(t.ownerId, t.status),
  ],
);

export type TopicDiscoveryRunRow = typeof topicDiscoveryRuns.$inferSelect;
export type TopicRecommendationRow = typeof topicRecommendations.$inferSelect;

// ---- P13 持续记录与写作习惯系统（0023_p13_daily.sql）----

/** owner 级设置：时区与低压力提醒（默认关闭）。 */
export const userSettings = pgTable('user_settings', {
  ownerId: uuid('owner_id').primaryKey(),
  timezone: text('timezone').notNull().default('Asia/Shanghai'),
  reminderEnabled: boolean('reminder_enabled').notNull().default(false),
  reminderTime: text('reminder_time').notNull().default('20:00'),
  reminderPausedUntil: timestamp('reminder_paused_until', { withTimezone: true }),
  /** P13.6 显式授权的应用内轻提示渠道；'' 表示未授权，绝不为 '' 之外的渠道发送内容。 */
  reminderChannel: text('reminder_channel').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** P13.6 每个 owner 每个本地自然日最多展示一次轻提示。 */
export const dailyReminderShows = pgTable('daily_reminder_shows', {
  ownerId: uuid('owner_id').notNull(),
  localDate: date('local_date').notNull(),
  /** P13.8.9 展示状态：eligible | shown | dismissed | expired */
  state: text('state').notNull().default('shown'),
  shownAt: timestamp('shown_at', { withTimezone: true }),
  dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.ownerId, t.localDate] }),
  index('daily_reminder_shows_owner_date_idx').on(t.ownerId, t.localDate),
]);

/** 每日一笔：rawInput 原文权威不可覆盖；local_date 为创建时本地日期，不随设置变化。 */
export const dailyEntries = pgTable(
  'daily_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    requestKey: text('request_key').notNull(),
    rawInput: text('raw_input').notNull(),
    currentText: text('current_text').notNull(),
    /** P13.8.2 该 requestKey 首次提交时规范化内容的 SHA-256；同键不同 hash 判冲突。 */
    payloadHash: text('payload_hash').notNull().default(''),
    /** P13.8.2 内容版本号：编辑时做乐观并发检查。 */
    entryVersion: integer('entry_version').notNull().default(1),
    timezoneLabel: text('timezone_label').notNull(),
    localDate: date('local_date').notNull(),
    backfilled: boolean('backfilled').notNull().default(false),
    entryType: text('entry_type').notNull().default(''),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('daily_entries_owner_request_unique').on(t.ownerId, t.requestKey),
    index('daily_entries_owner_date_idx').on(t.ownerId, t.localDate),
    index('daily_entries_owner_created_idx').on(t.ownerId, t.createdAt),
    check('daily_entries_type_check', sql`${t.entryType} in ('','idea','question','experience','observation','learning','writing_progress','other')`),
  ],
);

/** 编辑历史：每次改动留快照，不覆盖原文。 */
export const dailyEntryEdits = pgTable(
  'daily_entry_edits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    entryId: uuid('entry_id').notNull().references(() => dailyEntries.id, { onDelete: 'cascade' }),
    textSnapshot: text('text_snapshot').notNull(),
    editedAt: timestamp('edited_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('daily_entry_edits_owner_entry_idx').on(t.ownerId, t.entryId, t.editedAt)],
);

/** 显式关联：解除只删关联行，不删两端对象。 */
export const dailyEntryRelations = pgTable(
  'daily_entry_relations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    entryId: uuid('entry_id').notNull().references(() => dailyEntries.id, { onDelete: 'cascade' }),
    targetKind: text('target_kind').notNull(),
    targetId: uuid('target_id').notNull(),
    relationNote: text('relation_note').notNull().default(''),
    /** P13.8.6 关系语义：source_of | developed_into | cited_by | related */
    semantic: text('semantic').notNull().default('related'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('daily_entry_relations_unique').on(t.ownerId, t.entryId, t.targetKind, t.targetId),
    index('daily_entry_relations_owner_target_idx').on(t.ownerId, t.targetKind, t.targetId),
    check('daily_entry_relations_kind_check', sql`${t.targetKind} in ('topic','idea_card','writing_task','knowledge_source','daily_entry')`),
    check('daily_entry_relations_semantic_check', sql`${t.semantic} in ('source_of','developed_into','cited_by','related')`),
  ],
);

/** 独立活动事件；entry_created 每条 Entry 唯一（部分唯一索引见迁移）。 */
export const habitActivities = pgTable(
  'habit_activities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    activityType: text('activity_type').notNull(),
    entryId: uuid('entry_id'),
    targetKind: text('target_kind').notNull().default(''),
    targetId: uuid('target_id'),
    localDate: date('local_date').notNull(),
    timezoneLabel: text('timezone_label').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('habit_activities_owner_date_idx').on(t.ownerId, t.localDate),
    check('habit_activities_type_check', sql`${t.activityType} in ('entry_created','writing_progress','weekly_review_completed')`),
  ],
);

/** P13.3 AI 整理运行：原文与派生分离，状态明确。 */
export const dailyEntryAiRuns = pgTable(
  'daily_entry_ai_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    entryId: uuid('entry_id').notNull().references(() => dailyEntries.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('done'),
    summary: text('summary').notNull().default(''),
    inferredType: text('inferred_type').notNull().default(''),
    suggestions: jsonb('suggestions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    sourceKind: text('source_kind').notNull().default('deterministic'),
    promptVersion: text('prompt_version').notNull().default(''),
    modelName: text('model_name').notNull().default(''),
    errorKind: text('error_kind').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('daily_entry_ai_runs_owner_entry_idx').on(t.ownerId, t.entryId, t.createdAt)],
);

/** P13.4 每周回顾：requestKey 幂等，highlights 每条带来源可展开。 */
export const weeklyReviews = pgTable(
  'weekly_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    weekStart: date('week_start').notNull(),
    weekEnd: date('week_end').notNull(),
    version: integer('version').notNull().default(1),
    requestKey: text('request_key').notNull(),
    highlights: jsonb('highlights').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    sourceEntryIds: jsonb('source_entry_ids').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    insufficient: boolean('insufficient').notNull().default(false),
    sourceKind: text('source_kind').notNull().default('deterministic'),
    promptVersion: text('prompt_version').notNull().default(''),
    modelName: text('model_name').notNull().default(''),
    /** P13.8.4 来源指纹：来源集合 + 内容 Hash 的摘要；不变则复用，变化才产新版本。 */
    sourceFingerprint: text('source_fingerprint').notNull().default(''),
    /** P13.8.4 每条来源的版本快照 [{ entryId, textHash, localDate }]，用于说明旧版基于哪个原始版本。 */
    sourceVersions: jsonb('source_versions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    /** P13.8.4 生成配置版本（确定性/模型+Prompt）。 */
    configVersion: text('config_version').notNull().default('p13.4-deterministic-v1'),
    /** P13.8.4 作者反馈 [{ highlightKey, verdict, note, at }]，不改原始记录。 */
    feedback: jsonb('feedback').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('weekly_reviews_owner_key_unique').on(t.ownerId, t.requestKey),
    // P13.8.4：同一周同一版本号唯一，防并发产生同版本两行。
    uniqueIndex('weekly_reviews_owner_week_version_unique').on(t.ownerId, t.weekStart, t.version),
    index('weekly_reviews_owner_week_version_idx').on(t.ownerId, t.weekStart, t.version),
  ],
);

/** P13.8.5 回顾要点 → 选题：一条 highlight 只能关联一个有效 Topic。 */
export const weeklyReviewTopics = pgTable(
  'weekly_review_topics',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    reviewId: uuid('review_id').notNull().references(() => weeklyReviews.id, { onDelete: 'cascade' }),
    highlightKey: text('highlight_key').notNull(),
    topicId: uuid('topic_id').notNull(),
    /** created = 新建选题；merged = 合并到作者已有选题 */
    action: text('action').notNull().default('created'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('weekly_review_topics_unique').on(t.ownerId, t.reviewId, t.highlightKey),
    index('weekly_review_topics_owner_topic_idx').on(t.ownerId, t.topicId),
    check('weekly_review_topics_action_check', sql`${t.action} in ('created','merged')`),
  ],
);

/** P14.1 消息意图审计：原始消息之外的派生分类，可丢弃、可重建。 */
export const messageIntents = pgTable(
  'message_intents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    messageId: uuid('message_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    primaryIntent: text('primary_intent').notNull(),
    intents: jsonb('intents').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    controlAction: text('control_action'),
    shouldExtract: boolean('should_extract').notNull().default(false),
    shouldCreateCandidate: boolean('should_create_candidate').notNull().default(false),
    contentText: text('content_text').notNull().default(''),
    classifier: text('classifier').notNull().default('deterministic-p14.1-v1'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('message_intents_message_unique').on(t.messageId),
    index('message_intents_owner_project_idx').on(t.ownerId, t.projectId, t.createdAt),
    check('message_intents_primary_check', sql`${t.primaryIntent} in (
      'content_contribution','task_instruction','conversation_control','interview_answer',
      'correction','clarification_request','creation_request','feedback')`),
    check('message_intents_control_check', sql`${t.controlAction} is null or ${t.controlAction} in (
      'start_interview','continue_interview','next_question','skip_question',
      'pause_interview','resume_interview','end_interview','summarize_interview')`),
  ],
);

/** P14.2 采访 session：状态持久化，不依赖浏览器 React state。 */
export const interviewSessions = pgTable(
  'interview_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    /** project | topic | writing_task */
    scopeType: text('scope_type').notNull().default('project'),
    scopeId: uuid('scope_id'),
    goal: text('goal').notNull().default(''),
    /** idle | active | paused | completed | cancelled */
    status: text('status').notNull().default('idle'),
    version: integer('version').notNull().default(1),
    currentQuestionId: uuid('current_question_id'),
    contextHash: text('context_hash').notNull().default(''),
    contextVersion: integer('context_version').notNull().default(1),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    resumedAt: timestamp('resumed_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('interview_sessions_active_unique')
      .on(t.ownerId, t.projectId, t.scopeType, sql`coalesce(${t.scopeId}, '00000000-0000-0000-0000-000000000000'::uuid)`)
      .where(sql`${t.status} = 'active'`),
    index('interview_sessions_owner_project_idx').on(t.ownerId, t.projectId, t.updatedAt),
    check('interview_sessions_status_check', sql`${t.status} in ('idle','active','paused','completed','cancelled')`),
    check('interview_sessions_scope_check', sql`${t.scopeType} in ('project','topic','writing_task')`),
  ],
);

/** P14.2 采访问题状态：asked/answered/skipped，可回到原始消息与来源引用。 */
export const interviewQuestions = pgTable(
  'interview_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id').notNull().references(() => interviewSessions.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    questionKey: text('question_key').notNull(),
    text: text('text').notNull(),
    gapType: text('gap_type').notNull().default(''),
    direction: text('direction').notNull().default(''),
    evidenceRefs: jsonb('evidence_refs').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    rationale: text('rationale').notNull().default(''),
    /** pending | asked | answered | skipped */
    status: text('status').notNull().default('pending'),
    sourceMessageId: uuid('source_message_id'),
    sourceKind: text('source_kind').notNull().default('rule'),
    promptVersion: text('prompt_version').notNull().default(''),
    contextHash: text('context_hash').notNull().default(''),
    askedAt: timestamp('asked_at', { withTimezone: true }),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    skippedAt: timestamp('skipped_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('interview_questions_session_key_unique').on(t.sessionId, t.questionKey),
    index('interview_questions_session_idx').on(t.sessionId, t.createdAt),
    index('interview_questions_owner_project_idx').on(t.ownerId, t.projectId, t.createdAt),
    check('interview_questions_status_check', sql`${t.status} in ('pending','asked','answered','skipped')`),
    check('interview_questions_source_check', sql`${t.sourceKind} in ('rule','ai')`),
  ],
);

/** P14.5 采访回答的素材候选：确认前不是思想资产，保留精确来源链。 */
export const interviewMaterialCandidates = pgTable(
  'interview_material_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    sessionId: uuid('session_id'),
    questionId: uuid('question_id'),
    sourceMessageId: uuid('source_message_id').notNull(),
    quote: text('quote').notNull(),
    sourceOffset: integer('source_offset').notNull().default(0),
    content: text('content').notNull(),
    objectType: text('object_type').notNull().default('claim'),
    /** pending | confirmed | rejected */
    status: text('status').notNull().default('pending'),
    extractionVersion: text('extraction_version').notNull().default('p14.5-deterministic-v1'),
    modelName: text('model_name').notNull().default(''),
    promptVersion: text('prompt_version').notNull().default(''),
    ideaCardId: uuid('idea_card_id'),
    supersedesCardId: uuid('supersedes_card_id'),
    /** P16: 回链 Topic + 12 类素材语义 + 证据属性 */
    topicId: uuid('topic_id'),
    materialKind: text('material_kind').notNull().default('claim'),
    evidenceKind: text('evidence_kind').notNull().default('direct'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('interview_material_candidates_dedupe_unique').on(t.ownerId, t.sourceMessageId, t.quote),
    index('interview_material_candidates_session_idx').on(t.ownerId, t.sessionId, t.createdAt),
    index('interview_material_candidates_owner_status_idx').on(t.ownerId, t.projectId, t.status, t.createdAt),
    index('interview_material_candidates_topic_idx').on(t.ownerId, t.topicId, t.status, t.createdAt),
    check('interview_material_candidates_status_check', sql`${t.status} in ('pending','confirmed','rejected')`),
    check('interview_material_candidates_object_check', sql`${t.objectType} in ('claim','experience','evidence','counter','fact','preference')`),
    check('interview_material_candidates_material_kind_check', sql`${t.materialKind} in ('experience','decision','action','result','claim','reasoning','example','counterexample','evidence','limitation','open_question','quote','fact','preference')`),
  ],
);

export type InterviewMaterialCandidateRow = typeof interviewMaterialCandidates.$inferSelect;
/** P14.6 采访轮次幂等结果：同一 turn id 重试复用，不重复扣费。 */
export const interviewTurnResults = pgTable(
  'interview_turn_results',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    turnId: uuid('turn_id').notNull(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    sessionId: uuid('session_id'),
    action: text('action').notNull(),
    result: jsonb('result').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('interview_turn_results_turn_unique').on(t.turnId),
    index('interview_turn_results_owner_idx').on(t.ownerId, t.projectId, t.createdAt),
  ],
);

export type InterviewTurnResultRow = typeof interviewTurnResults.$inferSelect;
export type InterviewSessionRow = typeof interviewSessions.$inferSelect;
export type InterviewQuestionRow = typeof interviewQuestions.$inferSelect;
export type MessageIntentRow = typeof messageIntents.$inferSelect;
export type DailyEntryRow = typeof dailyEntries.$inferSelect;
export type WeeklyReviewRow = typeof weeklyReviews.$inferSelect;
export type WeeklyReviewTopicRow = typeof weeklyReviewTopics.$inferSelect;

/* ============================ P15 思想复盘与成长 ============================ */

/** P15 来源引用：type ∈ daily_entry/idea_card/topic/writing_output/knowledge_source；id 为真实对象 id。 */
export type P15EvidenceRef = {
  type: 'daily_entry' | 'idea_card' | 'topic' | 'writing_output' | 'knowledge_source';
  id: string;
  excerpt?: string | undefined;
};

/** P15.1 回顾运行与版本：同一 periodKey 指纹未变复用、变化产新版本，旧版保留。 */
export const thoughtReviews = pgTable(
  'thought_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    periodKey: text('period_key').notNull(),
    version: integer('version').notNull().default(1),
    scopeJson: jsonb('scope_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    sourceIds: text('source_ids').array().notNull().default(sql`'{}'::text[]`),
    sourceFingerprint: text('source_fingerprint').notNull().default(''),
    sourceVersions: jsonb('source_versions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    configVersion: text('config_version').notNull().default(''),
    modelName: text('model_name').notNull().default(''),
    promptVersion: text('prompt_version').notNull().default(''),
    /** pending | running | done | partial | degraded | failed | cancelled */
    status: text('status').notNull().default('done'),
    errorKind: text('error_kind').notNull().default(''),
    jobId: uuid('job_id'),
    sourceCount: integer('source_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('thought_reviews_owner_period_version_unique').on(t.ownerId, t.periodKey, t.version),
    index('thought_reviews_owner_period_idx').on(t.ownerId, t.periodKey, t.createdAt),
    check('thought_reviews_status_check', sql`${t.status} in ('pending','running','done','partial','degraded','failed','cancelled')`),
  ],
);

/** P15.1 结构化洞察：事实字段与 AI 解释分离，作者状态默认 unseen。 */
export const thoughtInsights = pgTable(
  'thought_insights',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    reviewId: uuid('review_id').notNull(),
    /** focus | new_idea | relation | conflict | open_question | opportunity */
    insightType: text('insight_type').notNull(),
    title: text('title').notNull().default(''),
    summary: text('summary').notNull().default(''),
    /** AI 对来源的解释，与事实字段分开存储 */
    interpretation: text('interpretation').notNull().default(''),
    evidenceRefs: jsonb('evidence_refs').$type<P15EvidenceRef[]>().notNull().default(sql`'[]'::jsonb`),
    evidenceExcerpts: jsonb('evidence_excerpts').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** low | medium | high：质量等级，非统计概率 */
    confidence: text('confidence').notNull().default('low'),
    isHypothesis: boolean('is_hypothesis').notNull().default(false),
    /** observation（可验证基础观察）| interpretation（AI 深度解释） */
    layer: text('layer').notNull().default('observation'),
    /** direct | context | hypothesis：证据与结论的关系 */
    evidenceKind: text('evidence_kind').notNull().default('direct'),
    /** AI 解释相较基础观察增加了什么；基础观察可为空 */
    addedValue: text('added_value').notNull().default(''),
    /** unseen | accepted | partial | corrected | rejected */
    authorStatus: text('author_status').notNull().default('unseen'),
    authorNote: text('author_note').notNull().default(''),
    dedupeKey: text('dedupe_key').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('thought_insights_review_type_dedupe_unique').on(t.reviewId, t.insightType, t.dedupeKey),
    index('thought_insights_owner_type_idx').on(t.ownerId, t.insightType, t.authorStatus),
    index('thought_insights_review_idx').on(t.reviewId),
    check('thought_insights_type_check', sql`${t.insightType} in ('focus','new_idea','relation','conflict','open_question','opportunity')`),
    check('thought_insights_layer_check', sql`${t.layer} in ('observation','interpretation')`),
    check('thought_insights_evidence_kind_check', sql`${t.evidenceKind} in ('direct','context','hypothesis')`),
    check('thought_insights_confidence_check', sql`${t.confidence} in ('low','medium','high')`),
    check('thought_insights_author_status_check', sql`${t.authorStatus} in ('unseen','accepted','partial','corrected','rejected')`),
  ],
);

/** 作者对洞察的反馈事件：append-only，不改写原始记录也不覆盖旧反馈。 */
export const insightFeedbackEvents = pgTable(
  'insight_feedback_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    insightId: uuid('insight_id').notNull(),
    fromStatus: text('from_status').notNull().default('unseen'),
    toStatus: text('to_status').notNull(),
    note: text('note').notNull().default(''),
    requestKey: text('request_key').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('insight_feedback_owner_insight_idx').on(t.ownerId, t.insightId, t.createdAt),
    uniqueIndex('insight_feedback_owner_request_unique').on(t.ownerId, t.requestKey),
  ],
);

/** P15.2 观点演变时间线：旧观点不覆盖，保留前后原文与来源。 */
export const thoughtEvolutionEvents = pgTable(
  'thought_evolution_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    ideaCardId: uuid('idea_card_id').notNull(),
    /** earliest | supplement | evidence | counterexample | correction | current */
    phase: text('phase').notNull(),
    beforeText: text('before_text').notNull().default(''),
    afterText: text('after_text').notNull().default(''),
    sourceRefs: jsonb('source_refs').$type<P15EvidenceRef[]>().notNull().default(sql`'[]'::jsonb`),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('thought_evolution_owner_idea_idx').on(t.ownerId, t.ideaCardId, t.at),
    check('thought_evolution_phase_check', sql`${t.phase} in ('earliest','supplement','evidence','counterexample','correction','current')`),
  ],
);

/** P15.3 记录→选题候选：确认前不建 Topic，确认后回填 topicId，重复确认幂等。 */
export const p15TopicCandidates = pgTable(
  'p15_topic_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    reviewId: uuid('review_id'),
    sourceRefs: jsonb('source_refs').$type<P15EvidenceRef[]>().notNull().default(sql`'[]'::jsonb`),
    title: text('title').notNull().default(''),
    why: text('why').notNull().default(''),
    coreAngle: text('core_angle').notNull().default(''),
    audience: text('audience').notNull().default(''),
    suggestedForms: text('suggested_forms').array().notNull().default(sql`'{}'::text[]`),
    suggestedPurposes: text('suggested_purposes').array().notNull().default(sql`'{}'::text[]`),
    suggestedChannels: text('suggested_channels').array().notNull().default(sql`'{}'::text[]`),
    evidenceGaps: text('evidence_gaps').array().notNull().default(sql`'{}'::text[]`),
    /** pending/confirmed/rejected 为旧值；新状态见 P15.7 候选卡 */
    status: text('status').notNull().default('pending'),
    topicId: uuid('topic_id'),
    dedupeKey: text('dedupe_key').notNull(),
    opportunityTypes: jsonb('opportunity_types').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    coreQuestion: text('core_question').notNull().default(''),
    angle: text('angle').notNull().default(''),
    discoveryReason: text('discovery_reason').notNull().default(''),
    sourceRelation: text('source_relation').notNull().default('可能关联'),
    materialSufficiency: text('material_sufficiency').notNull().default('unknown'),
    gapsJson: jsonb('gaps_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    authorNote: text('author_note').notNull().default(''),
    mergedInto: uuid('merged_into'),
    runId: uuid('run_id'),
    jobId: uuid('job_id'),
    promptVersion: text('prompt_version').notNull().default(''),
    version: integer('version').notNull().default(1),
    /** P16: 主题身份键（与证据集分离）、来源层、模型状态与完整解释 */
    origin: text('origin').notNull().default('rule'),
    themeKey: text('theme_key').notNull().default(''),
    modelStatus: text('model_status').notNull().default('rule'),
    degradedReason: text('degraded_reason').notNull().default(''),
    qualityJson: jsonb('quality_json').$type<Array<{ dimension: string; reason: string; evidenceIds?: string[] }>>().notNull().default(sql`'[]'::jsonb`),
    addedValue: text('added_value').notNull().default(''),
    lineageJson: jsonb('lineage_json').$type<Array<{ type: string; id: string; relation?: string }>>().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('p15_topic_candidates_owner_dedupe_unique').on(t.ownerId, t.dedupeKey),
    index('p15_topic_candidates_owner_status_idx').on(t.ownerId, t.status, t.createdAt),
    index('p15_topic_candidates_theme_idx').on(t.ownerId, t.themeKey),
    check('p15_topic_candidates_status_check', sql`${t.status} in ('pending','confirmed','rejected','new','pending_review','accepted','snoozed','merged','in_progress','completed')`),
    check('p15_topic_candidates_origin_check', sql`${t.origin} in ('rule','ai','author','mixed')`),
    check('p15_topic_candidates_model_status_check', sql`${t.modelStatus} in ('rule','model','fallback','unconfigured')`),
  ],
);

/** P15.4 成长反馈：来源分离、不给总分，维度可隐藏。 */
export const growthReports = pgTable(
  'growth_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    periodFrom: date('period_from').notNull(),
    periodTo: date('period_to').notNull(),
    /** system | ai | owner_confirmed | reader | platform */
    sourceKind: text('source_kind').notNull(),
    dimensions: jsonb('dimensions').$type<unknown[]>().notNull().default(sql`'[]'::jsonb`),
    hiddenDimensions: text('hidden_dimensions').array().notNull().default(sql`'{}'::text[]`),
    sourceFingerprint: text('source_fingerprint').notNull().default(''),
    configVersion: text('config_version').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('growth_reports_owner_period_idx').on(t.ownerId, t.periodFrom, t.periodTo, t.createdAt),
    check('growth_reports_source_kind_check', sql`${t.sourceKind} in ('system','ai','owner_confirmed','reader','platform')`),
  ],
);

/** P15 异步任务：状态机 + 幂等键 + 取消标志 + 租约超时回收。 */
export const p15Jobs = pgTable(
  'p15_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    /** review | growth | topic_candidate | topic_discovery */
    jobType: text('job_type').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    /** pending | running | done | failed | cancelled */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error').notNull().default(''),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    /** 失败退避：到达此时间后才可被重新领取 */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).defaultNow().notNull(),
    resultRef: uuid('result_ref'),
    inputJson: jsonb('input_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('p15_jobs_owner_idem_unique').on(t.ownerId, t.idempotencyKey),
    index('p15_jobs_owner_type_idx').on(t.ownerId, t.jobType, t.status),
    index('p15_jobs_owner_due_idx').on(t.ownerId, t.status, t.nextAttemptAt),
    check('p15_jobs_status_check', sql`${t.status} in ('pending','running','done','failed','cancelled')`),
  ],
);

/** P15.7 选题候选来源关联：稳定来源 id + 关系语义，作者确认前即可追溯。 */
export const p157CandidateSources = pgTable(
  'p157_candidate_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    candidateId: uuid('candidate_id').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    excerpt: text('excerpt').notNull().default(''),
    /** 共同主题 | 互补 | 冲突 | 演变 | 因果假设 | 可能关联 */
    relation: text('relation').notNull().default('共同主题'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('p157_candidate_sources_unique').on(t.ownerId, t.candidateId, t.sourceType, t.sourceId),
    index('p157_candidate_sources_candidate_idx').on(t.ownerId, t.candidateId, t.sourceType),
    check('p157_candidate_sources_type_check', sql`${t.sourceType} in ('daily_entry','knowledge_source','idea_card','writing_output','topic','thought_insight','message','idea')`),
  ],
);

/** P15.7 候选事件历史：采用/修改/暂缓/拒绝/合并与 AI 更新均可追溯。 */
export const p157CandidateEvents = pgTable(
  'p157_candidate_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    candidateId: uuid('candidate_id').notNull(),
    action: text('action').notNull(),
    actor: text('actor').notNull().default('author'),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    requestKey: text('request_key').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('p157_candidate_events_request_unique').on(t.ownerId, t.requestKey),
    index('p157_candidate_events_candidate_idx').on(t.ownerId, t.candidateId, t.createdAt),
  ],
);

/** P15.7 新内容增量标记：写入入口只打标，Worker 合并窗口批处理。 */
export const p157SourceEvents = pgTable(
  'p157_source_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    fingerprint: text('fingerprint').notNull().default(''),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    /** P16: 事件状态机 + lease + 重试 + checkpoint，避免旧事件卡队列 */
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    checkpointCursor: text('checkpoint_cursor').notNull().default(''),
  },
  (t) => [
    uniqueIndex('p157_source_events_unique').on(t.ownerId, t.sourceType, t.sourceId, t.fingerprint),
    index('p157_source_events_due_idx').on(t.ownerId, t.processedAt, t.createdAt),
    index('p157_source_events_status_idx').on(t.status, t.createdAt),
    check('p157_source_events_status_check', sql`${t.status} in ('pending','processing','processed','failed','dead_letter','skipped')`),
  ],
);

/** P16 采访小结版本：结构化分层、作者可修改确认，不覆盖问答与候选历史。 */
export const topicInterviewSummaries = pgTable(
  'topic_interview_summaries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    projectId: uuid('project_id').notNull(),
    topicId: uuid('topic_id').notNull(),
    sessionId: uuid('session_id'),
    version: integer('version').notNull().default(1),
    status: text('status').notNull().default('pending'),
    /** 分层小结：作者原话/已确认素材/AI提炼待确认/外部待核验/AI假设 */
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    authorNote: text('author_note').notNull().default(''),
    modelStatus: text('model_status').notNull().default('rule'),
    promptVersion: text('prompt_version').notNull().default(''),
    requestKey: text('request_key').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('topic_interview_summaries_unique').on(t.ownerId, t.topicId, t.version),
    uniqueIndex('topic_interview_summaries_request_unique').on(t.ownerId, t.requestKey),
    index('topic_interview_summaries_topic_idx').on(t.ownerId, t.topicId, t.createdAt),
    check('topic_interview_summaries_status_check', sql`${t.status} in ('pending','confirmed','draft')`),
    check('topic_interview_summaries_model_check', sql`${t.modelStatus} in ('rule','model','fallback','unconfigured')`),
  ],
);

/** P16 发现扫描报告：真实扫描数、截断范围、游标、失败来源与模型状态，供 UI 如实展示。 */
export const p157ScanReports = pgTable(
  'p157_scan_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id').notNull(),
    runId: uuid('run_id'),
    jobId: uuid('job_id'),
    mode: text('mode').notNull().default('rule'),
    scopeJson: jsonb('scope_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    scanCount: integer('scan_count').notNull().default(0),
    truncatedTypes: jsonb('truncated_types').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    cursorJson: jsonb('cursor_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    failedSources: jsonb('failed_sources').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    modelStatus: text('model_status').notNull().default('rule'),
    degradedReason: text('degraded_reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('p157_scan_reports_run_idx').on(t.ownerId, t.runId),
    check('p157_scan_reports_mode_check', sql`${t.mode} in ('rule','ai')`),
  ],
);

/**
 * P16 Worker 数据库租约：跨实例单主，不依赖 session advisory lock。
 * 租约行是系统级状态，不承载任何用户内容；owner 数据仍全部留在业务表的 owner 隔离之下。
 */
export const p157WorkerLeases = pgTable('p157_worker_leases', {
  leaseKey: text('lease_key').primaryKey(),
  holderId: uuid('holder_id').notNull(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }).defaultNow().notNull(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Worker 心跳留痕：健康状态、最近成功轮询与失败原因，供运行状态真实展示。 */
export const p157WorkerHeartbeats = pgTable(
  'p157_worker_heartbeats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    holderId: uuid('holder_id').notNull(),
    lastTickAt: timestamp('last_tick_at', { withTimezone: true }).defaultNow().notNull(),
    processedCount: integer('processed_count').notNull().default(0),
    lastError: text('last_error').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('p157_worker_heartbeats_recent_idx').on(t.lastTickAt)],
);

export type ThoughtReviewRow = typeof thoughtReviews.$inferSelect;
export type ThoughtInsightRow = typeof thoughtInsights.$inferSelect;
export type InsightFeedbackEventRow = typeof insightFeedbackEvents.$inferSelect;
export type ThoughtEvolutionEventRow = typeof thoughtEvolutionEvents.$inferSelect;
export type P15TopicCandidateRow = typeof p15TopicCandidates.$inferSelect;
export type GrowthReportRow = typeof growthReports.$inferSelect;
export type P15JobRow = typeof p15Jobs.$inferSelect;
export type P157CandidateSourceRow = typeof p157CandidateSources.$inferSelect;
export type P157CandidateEventRow = typeof p157CandidateEvents.$inferSelect;
export type P157SourceEventRow = typeof p157SourceEvents.$inferSelect;
export type TopicInterviewSummaryRow = typeof topicInterviewSummaries.$inferSelect;
export type HabitActivityRow = typeof habitActivities.$inferSelect;
