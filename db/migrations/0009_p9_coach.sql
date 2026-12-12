-- P9.1 思想教练：上下文驱动的候选问题（模型候选与作者确认分离）。
-- 纯追加迁移；旧库无此表，不影响既有数据。回滚：DROP TABLE coach_questions。
CREATE TABLE IF NOT EXISTS coach_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  /** 候选问题正文（模型生成或规则降级，按 source 区分） */
  text text NOT NULL,
  /** 本问题引用的具体上下文片段（作者原话/思想卡 id/未决问题），不得臆造 */
  context_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  /** 为什么会问这个问题（供追溯与避免重复），不写"AI 说" */
  reason text NOT NULL DEFAULT '',
  /** 问题来源：ai=模型候选 / rule=确定性降级题库 */
  source text NOT NULL DEFAULT 'rule',
  /** pending | confirmed | rejected | expired */
  status text NOT NULL DEFAULT 'pending',
  /** 作者确认后落成的思想卡 id（confirmed 时填） */
  confirmed_card_id uuid,
  /** 去重键：kind+引用片段摘要，近期同键不重复提问 */
  dedupe_key text NOT NULL DEFAULT '',
  /** 本问题归属的逻辑轮次，与 P8.10 turnId 链对齐 */
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS coach_questions_owner_project_idx
  ON coach_questions (owner_id, project_id);
CREATE INDEX IF NOT EXISTS coach_questions_status_idx
  ON coach_questions (project_id, status);
CREATE INDEX IF NOT EXISTS coach_questions_dedupe_idx
  ON coach_questions (owner_id, project_id, dedupe_key);
