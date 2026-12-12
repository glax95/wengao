import 'server-only';
import { db } from '@/lib/db/client';
import { sql } from 'drizzle-orm';
import { assertOwnsProject } from '@/lib/repo/writing';
import type { CandidateQuestion } from '@/lib/coach/context-questions';

/**
 * P9.1 候选问题仓储（coach_questions 表定义见 lib/db/schema.ts）。
 * 用原始 SQL 是为了在单事务内 FOR UPDATE 锁定候选行做幂等确认，避免确认竞态。
 * 全部按 owner/project 隔离；候选不自动成为作者观点，作者确认后才落 idea_cards。
 */

export type CoachQuestionRow = {
  id: string;
  text: string;
  contextRefs: unknown;
  reason: string;
  source: string;
  status: string;
  dedupeKey: string;
  turnId: string | null;
};

type RawRow = {
  id: string;
  text: string;
  context_refs: unknown;
  reason: string;
  source: string;
  status: string;
  dedupe_key: string;
  turn_id: string | null;
};

function toRow(r: RawRow): CoachQuestionRow {
  return {
    id: r.id, text: r.text, contextRefs: r.context_refs, reason: r.reason,
    source: r.source, status: r.status, dedupeKey: r.dedupe_key, turnId: r.turn_id,
  };
}

/** 近期已问过的去重键（避免连续重复问同一问题）。 */
export async function recentQuestionKeys(ownerId: string, projectId: string): Promise<Set<string>> {
  const { rows } = await db.execute(sql`
    select dedupe_key from coach_questions
    where owner_id = ${ownerId} and project_id = ${projectId}
      and created_at > now() - interval '3 days'
    order by created_at desc limit 100
  `);
  return new Set(rows.map((r) => String((r as { dedupe_key: unknown }).dedupe_key)));
}

/** 落一条候选问题；dedupeKey 由调用方按 kind+引用片段生成。 */
export async function saveCandidateQuestion(input: {
  ownerId: string;
  projectId: string;
  candidate: CandidateQuestion;
  source: 'ai' | 'rule';
  turnId?: string | undefined;
}): Promise<CoachQuestionRow> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  const { rows } = await db.execute(sql`
    insert into coach_questions (owner_id, project_id, text, context_refs, reason, source, status, dedupe_key, turn_id)
    values (${input.ownerId}, ${input.projectId}, ${input.candidate.text},
      ${JSON.stringify(input.candidate.contextRefs)}::jsonb, ${input.candidate.reason},
      ${input.source}, 'pending', ${input.candidate.dedupeKey}, ${input.turnId ?? null})
    returning id, text, context_refs, reason, source, status, dedupe_key, turn_id
  `);
  const row = rows[0] as RawRow | undefined;
  if (!row) throw new Error('保存候选问题失败');
  return toRow(row);
}

/** 作者确认候选：把它落成 idea_card（source=confirmed），候选标 confirmed。 */
export async function confirmCandidateQuestion(input: {
  ownerId: string;
  projectId: string;
  questionId: string;
  content: string;
}): Promise<{ cardId: string } | null> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      select id, status from coach_questions
      where id = ${input.questionId} and owner_id = ${input.ownerId} and project_id = ${input.projectId}
      for update
    `);
    const q = rows[0] as { id: string; status: string } | undefined;
    if (!q || q.status !== 'pending') return null;
    const cardRows = await tx.execute(sql`
      insert into idea_cards (project_id, owner_id, tag, content, source, source_ref, supports, counter, object_type, status, confirmed_ref)
      values (${input.projectId}, ${input.ownerId}, 'claim', ${input.content}, 'confirmed', ${input.questionId}, '', '', 'claim', 'confirmed', ${input.questionId})
      returning id
    `);
    const cardId = String((cardRows.rows[0] as { id: string }).id);
    await tx.execute(sql`
      update coach_questions set status = 'confirmed', confirmed_card_id = ${cardId}, updated_at = now()
      where id = ${q.id}
    `);
    return { cardId };
  });
}

/** 作者拒绝候选：只改状态，保留原因与引用可追溯。 */
export async function rejectCandidateQuestion(ownerId: string, projectId: string, questionId: string): Promise<boolean> {
  if (!(await assertOwnsProject(ownerId, projectId))) throw new Error('找不到这本稿子');
  const { rows } = await db.execute(sql`
    update coach_questions set status = 'rejected', updated_at = now()
    where id = ${questionId} and owner_id = ${ownerId} and project_id = ${projectId} and status = 'pending'
    returning id
  `);
  return rows.length > 0;
}
