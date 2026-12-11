-- UX-7.1 首轮启动持久化：纯追加迁移，不 UPDATE/DELETE 任何历史行。
-- 老项目没有首次启动行时视为无需自动首轮；历史消息的新列保持 NULL，不回填。

CREATE TABLE IF NOT EXISTS project_first_runs (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  -- 首句在建项目时先存进这里：即使 messages 落库失败，作者原话也不丢。
  opening_text text NOT NULL CHECK (btrim(opening_text) <> ''),
  -- 同一项目的首轮与显式重试共用这个键；状态行只有一条，不靠它重复建行。
  idempotency_key text NOT NULL,
  task_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 0,
  lease_until timestamptz,
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_first_runs_owner_idx ON project_first_runs (owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS project_first_runs_idempotency_unique
  ON project_first_runs (project_id, idempotency_key);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS target_chapter_id uuid REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS dedupe_key text;
-- 部分唯一索引：NULL 不参与唯一性，旧行无需回填；同一项目同一幂等键最多一行。
CREATE UNIQUE INDEX IF NOT EXISTS messages_project_dedupe_unique
  ON messages (project_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- UX-7.3 采纳状态预留表：本期只建表，不接采纳流程。
CREATE TABLE IF NOT EXISTS draft_adoptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  message_id uuid NOT NULL,
  dedupe_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS draft_adoptions_project_chapter_message_unique
  ON draft_adoptions (project_id, chapter_id, message_id);
CREATE INDEX IF NOT EXISTS draft_adoptions_owner_project_idx ON draft_adoptions (owner_id, project_id);
