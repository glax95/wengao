-- P11.2 规则动态解析与 Tool Registry：纯追加，不改 0001–0014，不改历史 checksum。
-- 四张表只定义结构；种子由 lib/p11 的 ensureP11Catalog(ownerId) 按作者惰性写入，
-- 因此从未配置过的旧作者解析结果为空，保持 P11.1 的既有行为（不突然生效新规则）。

CREATE TABLE IF NOT EXISTS rule_applicabilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  rule_id text NOT NULL,
  form_scope text[] NOT NULL DEFAULT '{}',
  purpose_scope text[] NOT NULL DEFAULT '{}',
  channel_scope text[] NOT NULL DEFAULT '{}',
  stage_scope text[] NOT NULL DEFAULT '{}',
  strength text NOT NULL DEFAULT 'soft',
  source_type text NOT NULL DEFAULT 'author',
  content_hash text NOT NULL DEFAULT '',
  version text NOT NULL DEFAULT '1',
  can_disable boolean NOT NULL DEFAULT true,
  conflict_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rule_applicabilities_strength_check CHECK (strength IN ('hard', 'soft')),
  CONSTRAINT rule_applicabilities_source_check CHECK (source_type IN ('system', 'book', 'author', 'channel'))
);
CREATE UNIQUE INDEX IF NOT EXISTS rule_applicabilities_owner_rule_unique
  ON rule_applicabilities (owner_id, rule_id) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS rule_applicabilities_system_rule_unique
  ON rule_applicabilities (rule_id) WHERE owner_id IS NULL;
CREATE INDEX IF NOT EXISTS rule_applicabilities_owner_idx ON rule_applicabilities (owner_id);

CREATE TABLE IF NOT EXISTS tool_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  tool_key text NOT NULL,
  version text NOT NULL DEFAULT '1',
  display_name text NOT NULL DEFAULT '',
  form_scope text[] NOT NULL DEFAULT '{}',
  purpose_scope text[] NOT NULL DEFAULT '{}',
  channel_scope text[] NOT NULL DEFAULT '{}',
  stage_scope text[] NOT NULL DEFAULT '{}',
  min_drive_level integer NOT NULL DEFAULT 0,
  cost_level text NOT NULL DEFAULT 'none',
  uses_llm boolean NOT NULL DEFAULT false,
  has_side_effect boolean NOT NULL DEFAULT false,
  input_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_schema jsonb NOT NULL DEFAULT '{}'::jsonb,
  failure_fallback text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tool_definitions_cost_check CHECK (cost_level IN ('none', 'low', 'medium', 'high')),
  CONSTRAINT tool_definitions_drive_check CHECK (min_drive_level BETWEEN 0 AND 4)
);
CREATE UNIQUE INDEX IF NOT EXISTS tool_definitions_owner_key_version_unique
  ON tool_definitions (owner_id, tool_key, version) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tool_definitions_system_key_version_unique
  ON tool_definitions (tool_key, version) WHERE owner_id IS NULL;
CREATE INDEX IF NOT EXISTS tool_definitions_owner_idx ON tool_definitions (owner_id);

-- 选择记录随项目删除；与 tool_definitions（作者/系统级定义）严格分离。
CREATE TABLE IF NOT EXISTS tool_selections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  tool_key text NOT NULL,
  version text NOT NULL,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS tool_selections_snapshot_tool_unique
  ON tool_selections (snapshot_id, tool_key);
CREATE INDEX IF NOT EXISTS tool_selections_owner_project_idx
  ON tool_selections (owner_id, project_id);

CREATE TABLE IF NOT EXISTS workflow_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  workflow_key text NOT NULL,
  version text NOT NULL DEFAULT '1',
  form_scope text[] NOT NULL DEFAULT '{}',
  stage_sequence jsonb NOT NULL DEFAULT '[]'::jsonb,
  output_schema_version text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_definitions_owner_key_version_unique
  ON workflow_definitions (owner_id, workflow_key, version) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS workflow_definitions_system_key_version_unique
  ON workflow_definitions (workflow_key, version) WHERE owner_id IS NULL;
CREATE INDEX IF NOT EXISTS workflow_definitions_owner_idx ON workflow_definitions (owner_id);
