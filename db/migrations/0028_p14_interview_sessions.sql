-- P14.2 采访状态机（纯追加，不改任何旧表/旧迁移）。
-- 采访状态不依赖浏览器 React state：session 与逐题状态全部持久化。
-- 原始 messages / interviews / idea_cards 不改；本阶段只新增会话与问题状态。

CREATE TABLE IF NOT EXISTS interview_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  /** project | topic | writing_task */
  scope_type text NOT NULL DEFAULT 'project',
  /** 主题/作品 id；project scope 为 NULL */
  scope_id uuid,
  goal text NOT NULL DEFAULT '',
  /** idle | active | paused | completed | cancelled */
  status text NOT NULL DEFAULT 'idle',
  /** 同一 scope 同时只允许一个 active session */
  version integer NOT NULL DEFAULT 1,
  current_question_id uuid,
  context_hash text NOT NULL DEFAULT '',
  context_version integer NOT NULL DEFAULT 1,
  paused_at timestamptz,
  resumed_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interview_sessions_status_check CHECK (status IN ('idle','active','paused','completed','cancelled')),
  CONSTRAINT interview_sessions_scope_check CHECK (scope_type IN ('project','topic','writing_task'))
);

-- COALESCE 让 project scope 的 NULL 也参与唯一约束（空 uuid 作固定占位）。
CREATE UNIQUE INDEX IF NOT EXISTS interview_sessions_active_unique
  ON interview_sessions (owner_id, project_id, scope_type, COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS interview_sessions_owner_project_idx
  ON interview_sessions (owner_id, project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS interview_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  /** session 内稳定的业务键，保证重复「换个问题」不生成同一题 */
  question_key text NOT NULL,
  text text NOT NULL,
  /** personal_experience/concrete_case/mechanism/evidence/counterexample/boundary/... */
  gap_type text NOT NULL DEFAULT '',
  direction text NOT NULL DEFAULT '',
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  rationale text NOT NULL DEFAULT '',
  /** pending | asked | answered | skipped */
  status text NOT NULL DEFAULT 'pending',
  source_message_id uuid,
  source_kind text NOT NULL DEFAULT 'rule',
  prompt_version text NOT NULL DEFAULT '',
  context_hash text NOT NULL DEFAULT '',
  asked_at timestamptz,
  answered_at timestamptz,
  skipped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interview_questions_session_key_unique UNIQUE (session_id, question_key),
  CONSTRAINT interview_questions_status_check CHECK (status IN ('pending','asked','answered','skipped')),
  CONSTRAINT interview_questions_source_check CHECK (source_kind IN ('rule','ai'))
);

CREATE INDEX IF NOT EXISTS interview_questions_session_idx
  ON interview_questions (session_id, created_at);
CREATE INDEX IF NOT EXISTS interview_questions_owner_project_idx
  ON interview_questions (owner_id, project_id, created_at DESC);

-- 回滚（派生会话数据，原始消息/素材不受影响）：
--   DROP TABLE IF EXISTS interview_questions;
--   DROP TABLE IF EXISTS interview_sessions;
