-- P6-2 版本化迁移：写作上下文快照 / 角色交接 / 模型调用审计。
-- 全部 CREATE TABLE IF NOT EXISTS，不动任何旧表列；可重复执行。
-- 由 scripts/migrate.mjs 在事务 + advisory lock 内执行，版本与 checksum 记入 schema_migrations。

CREATE TABLE IF NOT EXISTS writing_context_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  stage text NOT NULL,
  context_hash text NOT NULL,
  supersedes_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS writing_context_snapshots_owner_project_idx ON writing_context_snapshots (owner_id, project_id);
CREATE INDEX IF NOT EXISTS writing_context_snapshots_supersedes_idx ON writing_context_snapshots (supersedes_id);

CREATE TABLE IF NOT EXISTS agent_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  from_role text NOT NULL,
  to_role text NOT NULL,
  intent text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_handoffs_owner_project_idx ON agent_handoffs (owner_id, project_id);
CREATE INDEX IF NOT EXISTS agent_handoffs_task_idx ON agent_handoffs (task_id);

CREATE TABLE IF NOT EXISTS llm_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  purpose text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_hash text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL,
  error_kind text,
  usage jsonb,
  latency_ms integer NOT NULL DEFAULT 0,
  attempt integer NOT NULL DEFAULT 1,
  task_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS llm_calls_owner_project_idx ON llm_calls (owner_id, project_id);
CREATE INDEX IF NOT EXISTS llm_calls_task_idx ON llm_calls (task_id);
