-- P14.1 消息意图审计表（纯追加）。
-- 原始 messages 永远保留；本表只存派生的分类结果，可丢弃、可重建。
-- 0001–0026 已被 schema_migrations checksum 锁定，本阶段不改写任何旧迁移。

CREATE TABLE IF NOT EXISTS message_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  primary_intent text NOT NULL,
  intents jsonb NOT NULL DEFAULT '[]'::jsonb,
  control_action text,
  should_extract boolean NOT NULL DEFAULT false,
  should_create_candidate boolean NOT NULL DEFAULT false,
  content_text text NOT NULL DEFAULT '',
  classifier text NOT NULL DEFAULT 'deterministic-p14.1-v1',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT message_intents_message_unique UNIQUE (message_id),
  CONSTRAINT message_intents_primary_check CHECK (primary_intent IN (
    'content_contribution','task_instruction','conversation_control','interview_answer',
    'correction','clarification_request','creation_request','feedback'
  )),
  CONSTRAINT message_intents_control_check CHECK (control_action IS NULL OR control_action IN (
    'start_interview','continue_interview','next_question','skip_question',
    'pause_interview','resume_interview','end_interview','summarize_interview'
  ))
);

CREATE INDEX IF NOT EXISTS message_intents_owner_project_idx
  ON message_intents (owner_id, project_id, created_at DESC);

-- 回滚（派生数据，可安全丢弃，原始消息/素材不受影响）：
--   DROP TABLE IF EXISTS message_intents;
