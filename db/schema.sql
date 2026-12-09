-- 问稿 · 数据库结构
-- 与 lib/db/schema.ts 逐列对应；改一处必须同时改另一处。
-- 执行：npm run db:migrate（可重复执行，全部 IF NOT EXISTS）

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  name text NOT NULL DEFAULT '作者',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  title text NOT NULL,
  premise text NOT NULL DEFAULT '',
  reader text NOT NULL DEFAULT '',
  promise text NOT NULL DEFAULT '',
  model_type text NOT NULL DEFAULT '',
  framework_name text NOT NULL DEFAULT '',
  framework_parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  boundary text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'setup',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_owner_idx ON projects (owner_id);

CREATE TABLE IF NOT EXISTS chapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  idx integer NOT NULL,
  title text NOT NULL DEFAULT '',
  claim text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  gap text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chapters_project_idx ON chapters (project_id);
CREATE UNIQUE INDEX IF NOT EXISTS chapters_project_slot_unique ON chapters (project_id, idx);

CREATE TABLE IF NOT EXISTS interviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  chapter_id uuid,
  tag text NOT NULL,
  question text NOT NULL,
  answer text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS interviews_project_idx ON interviews (project_id);

CREATE TABLE IF NOT EXISTS audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  items jsonb NOT NULL,
  summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audits_project_idx ON audits (project_id);

-- 作者规则库：预置规则首次使用时写入，自定义规则同表存放
CREATE TABLE IF NOT EXISTS rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  key text NOT NULL,
  name text NOT NULL,
  rule_text text NOT NULL,
  plain text NOT NULL DEFAULT '',
  check_text text NOT NULL DEFAULT '',
  origin text NOT NULL DEFAULT '',
  stage text NOT NULL DEFAULT 'draft',
  ask jsonb NOT NULL DEFAULT '[]'::jsonb,
  built_in boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rules_owner_idx ON rules (owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS rules_owner_key_unique ON rules (owner_id, key);

-- 每本书独立选择启用哪些规则
CREATE TABLE IF NOT EXISTS project_rules (
  project_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, rule_id)
);
CREATE INDEX IF NOT EXISTS project_rules_project_idx ON project_rules (project_id);

-- 自定义规则的人工判定：工具不代判，只记录作者写下的证据
CREATE TABLE IF NOT EXISTS rule_judgments (
  project_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  pass boolean NOT NULL DEFAULT false,
  evidence text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, rule_id)
);
CREATE INDEX IF NOT EXISTS rule_judgments_project_idx ON rule_judgments (project_id);
