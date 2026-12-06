import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  jsonb,
  pgTable,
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
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('projects_owner_idx').on(t.ownerId)],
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
    /** 8 条逐条判定，pass 必带 evidence */
    items: jsonb('items').$type<StandardAuditItem[]>().notNull(),
    /** 审校的一句话结论，未过项照写 */
    summary: text('summary').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('audits_project_idx').on(t.projectId)],
);

export type ProjectRow = typeof projects.$inferSelect;
export type ChapterRow = typeof chapters.$inferSelect;
export type InterviewRow = typeof interviews.$inferSelect;
export type AuditRow = typeof audits.$inferSelect;
