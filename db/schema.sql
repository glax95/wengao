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

-- ==================================================================
-- P0 新工作台数据底座（纯追加，不改上面任何旧表）
-- ==================================================================

-- 群聊消息流
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  role text NOT NULL,
  source text NOT NULL DEFAULT 'user',
  agent_role text,
  content text NOT NULL,
  task_id uuid,
  trace jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_project_idx ON messages (project_id);
CREATE INDEX IF NOT EXISTS messages_owner_idx ON messages (owner_id);

-- Agent 长任务状态机
CREATE TABLE IF NOT EXISTS agent_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  agent_role text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  input jsonb NOT NULL DEFAULT '{}'::jsonb,
  output jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_tasks_project_idx ON agent_tasks (project_id);
CREATE INDEX IF NOT EXISTS agent_tasks_owner_idx ON agent_tasks (owner_id);

-- 思想素材卡
CREATE TABLE IF NOT EXISTS idea_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  tag text NOT NULL,
  content text NOT NULL,
  source text NOT NULL DEFAULT 'user',
  source_ref text NOT NULL DEFAULT '',
  supports text NOT NULL DEFAULT '',
  counter text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idea_cards_project_idx ON idea_cards (project_id);
CREATE INDEX IF NOT EXISTS idea_cards_owner_idx ON idea_cards (owner_id);

-- 知识源：凭证密文只存服务端
CREATE TABLE IF NOT EXISTS knowledge_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid,
  name text NOT NULL,
  kind text NOT NULL,
  credential text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS knowledge_sources_owner_idx ON knowledge_sources (owner_id);
CREATE INDEX IF NOT EXISTS knowledge_sources_project_idx ON knowledge_sources (project_id);

-- 写作 DNA 画像
CREATE TABLE IF NOT EXISTS style_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS style_profiles_owner_idx ON style_profiles (owner_id);

-- 作品档案
CREATE TABLE IF NOT EXISTS works (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  title text NOT NULL,
  summary text NOT NULL DEFAULT '',
  retrospective text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS works_project_idx ON works (project_id);
CREATE INDEX IF NOT EXISTS works_owner_idx ON works (owner_id);

-- 作品指标（手动补录/文件导入，禁编造）
CREATE TABLE IF NOT EXISTS work_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  platform text NOT NULL,
  metric text NOT NULL,
  value text NOT NULL,
  source text NOT NULL DEFAULT 'manual',
  captured_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_metrics_work_idx ON work_metrics (work_id);

-- 增长实验（单变量）
CREATE TABLE IF NOT EXISTS growth_experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  hypothesis text NOT NULL,
  variable text NOT NULL,
  result text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'planned',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS growth_experiments_work_idx ON growth_experiments (work_id);

-- LLM 配额
CREATE TABLE IF NOT EXISTS llm_quotas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  day text NOT NULL,
  used integer NOT NULL DEFAULT 0,
  daily_limit integer NOT NULL DEFAULT 50,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS llm_quotas_owner_day_unique ON llm_quotas (owner_id, day);

-- 项目版本与驾驶等级（Q7 默认 L3）
CREATE TABLE IF NOT EXISTS project_revisions (
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 0,
  drive_level text NOT NULL DEFAULT 'L3',
  stage text NOT NULL DEFAULT 'conversation',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id)
);

-- 自备 LLM Key（Q2 / DEBT-005）：密钥只以 AES-256-GCM 密文入库
CREATE TABLE IF NOT EXISTS llm_settings (
  owner_id uuid PRIMARY KEY,
  base_url text NOT NULL DEFAULT '',
  api_key_encrypted text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
