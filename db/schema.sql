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

-- 思想素材卡（P7 追加 object_type/status/confirmed_ref，旧卡 object_type 为 NULL 按 tag 推断）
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
  object_type text,
  status text NOT NULL DEFAULT 'pending',
  confirmed_ref text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idea_cards_project_idx ON idea_cards (project_id);
CREATE INDEX IF NOT EXISTS idea_cards_owner_idx ON idea_cards (owner_id);

-- P7 大纲提议：AI 提议只落这里，确认前不建正式章节
CREATE TABLE IF NOT EXISTS outline_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapters jsonb NOT NULL DEFAULT '[]'::jsonb,
  framework_name text NOT NULL DEFAULT '',
  framework_parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outline_proposals_project_idx ON outline_proposals (project_id);
CREATE INDEX IF NOT EXISTS outline_proposals_owner_idx ON outline_proposals (owner_id);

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
  -- registered | synced | failed | needs_auth；没有真实抓取就只能停在 registered
  sync_status text NOT NULL DEFAULT 'registered',
  sync_error text NOT NULL DEFAULT '',
  last_synced_at timestamptz,
  source_time timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS knowledge_sources_owner_idx ON knowledge_sources (owner_id);
CREATE INDEX IF NOT EXISTS knowledge_sources_project_idx ON knowledge_sources (project_id);

-- 知识源分块：BM25 检索的最小单位，逐块指回知识源 id
CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  project_id uuid,
  chunk_index integer NOT NULL,
  content text NOT NULL,
  content_hash text NOT NULL,
  token_count integer NOT NULL DEFAULT 0,
  source_time timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS knowledge_chunks_source_chunk_unique
  ON knowledge_chunks (source_id, chunk_index);
CREATE INDEX IF NOT EXISTS knowledge_chunks_owner_idx ON knowledge_chunks (owner_id);
CREATE INDEX IF NOT EXISTS knowledge_chunks_project_idx ON knowledge_chunks (project_id);

-- P9.1 思想教练候选问题（模型候选与作者确认分离）
CREATE TABLE IF NOT EXISTS coach_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  text text NOT NULL,
  context_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'rule',
  status text NOT NULL DEFAULT 'pending',
  confirmed_card_id uuid,
  dedupe_key text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS coach_questions_owner_project_idx ON coach_questions (owner_id, project_id);
CREATE INDEX IF NOT EXISTS coach_questions_status_idx ON coach_questions (project_id, status);
CREATE INDEX IF NOT EXISTS coach_questions_dedupe_idx ON coach_questions (owner_id, project_id, dedupe_key);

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

-- P5 规则补充信息（docs/03 第 3.2 条 13 字段），不动 rules 旧列
CREATE TABLE IF NOT EXISTS rule_meta (
  rule_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  article_type text NOT NULL DEFAULT '',
  scene text NOT NULL DEFAULT '',
  expected text NOT NULL DEFAULT '',
  side_effect text NOT NULL DEFAULT '',
  priority integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (rule_id, owner_id)
);
CREATE INDEX IF NOT EXISTS rule_meta_owner_idx ON rule_meta (owner_id);

-- P5 消融实验主表：一次实验只关一条规则
CREATE TABLE IF NOT EXISTS ablation_experiments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'single',
  hypothesis text NOT NULL DEFAULT '',
  multi_variable boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'planned',
  decided_variant text NOT NULL DEFAULT '',
  applied_variant text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 旧库补列：P5 首版实验表没有 applied_variant，重复执行安全。
ALTER TABLE ablation_experiments ADD COLUMN IF NOT EXISTS applied_variant text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS ablation_experiments_owner_path_unique ON ablation_experiments (id, project_id, owner_id);
CREATE INDEX IF NOT EXISTS ablation_experiments_project_idx ON ablation_experiments (project_id);
CREATE INDEX IF NOT EXISTS ablation_experiments_rule_idx ON ablation_experiments (rule_id);

-- P5 对照版本快照：独立存储，绝不写 chapters
CREATE TABLE IF NOT EXISTS ablation_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  variant text NOT NULL,
  title text NOT NULL DEFAULT '',
  claim text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  rule_changes jsonb NOT NULL DEFAULT '[]'::jsonb,
  trace jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ablation_versions_experiment_owner_idx ON ablation_versions (experiment_id, owner_id);
CREATE INDEX IF NOT EXISTS ablation_versions_project_idx ON ablation_versions (project_id);

-- P5 四维评价：每维多行、互不合并；AI 定性结论标 opinion_flag
CREATE TABLE IF NOT EXISTS ablation_evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  dimension text NOT NULL,
  source text NOT NULL,
  summary text NOT NULL DEFAULT '',
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  opinion_flag boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ablation_evaluations_experiment_owner_idx ON ablation_evaluations (experiment_id, owner_id);

-- P5 用户偏好：一作者一书一规则一条当前态，历史从实验表回溯
CREATE TABLE IF NOT EXISTS rule_preferences (
  project_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  preference text NOT NULL DEFAULT 'undecided',
  experiment_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, rule_id, owner_id)
);

-- P9.5 批判编辑审查意见（与确定性门禁分开保存）
CREATE TABLE IF NOT EXISTS review_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapter_id uuid,
  segment_offset integer,
  segment_length integer,
  quote text NOT NULL DEFAULT '',
  category text NOT NULL,
  source text NOT NULL,
  text text NOT NULL,
  decision text NOT NULL DEFAULT 'pending',
  reject_reason text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_comments_owner_project_idx ON review_comments (owner_id, project_id);
CREATE INDEX IF NOT EXISTS review_comments_chapter_idx ON review_comments (project_id, chapter_id);
CREATE INDEX IF NOT EXISTS review_comments_decision_idx ON review_comments (project_id, decision);

-- P9.6：角色成本治理（纯追加，旧行默认值为空/0）
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS agent_role text;
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS prompt_version text;
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS token_estimate integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS llm_calls_role_idx ON llm_calls (owner_id, agent_role, created_at);
-- P10 知识资产与作者个性化：纯追加迁移，旧数据零改动。
-- 所有新表带 owner_id；项目作用域表带 project_id，可随项目删除事务清理。

-- P10.1 思想对象关系网络
CREATE TABLE IF NOT EXISTS idea_relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  from_idea_id uuid NOT NULL,
  to_idea_id uuid NOT NULL,
  relation_type text NOT NULL,
  /** user=作者确认建立 / ai=模型建议（未确认不得当事实） */
  source text NOT NULL DEFAULT 'ai',
  /** pending / confirmed / excluded */
  status text NOT NULL DEFAULT 'pending',
  reason text NOT NULL DEFAULT '',
  confirmed_ref text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idea_relations_unique_edge
  ON idea_relations (owner_id, from_idea_id, to_idea_id, relation_type);
CREATE INDEX IF NOT EXISTS idea_relations_project_idx ON idea_relations (project_id);
CREATE INDEX IF NOT EXISTS idea_relations_from_idx ON idea_relations (owner_id, from_idea_id);
CREATE INDEX IF NOT EXISTS idea_relations_to_idx ON idea_relations (owner_id, to_idea_id);
CREATE INDEX IF NOT EXISTS idea_relations_status_idx ON idea_relations (owner_id, status);

-- P10.2 文章 → 知识资产的提取建议（作者确认前不是长期资产）
CREATE TABLE IF NOT EXISTS asset_extraction_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  quote text NOT NULL DEFAULT '',
  segment_offset integer,
  segment_length integer,
  object_type text NOT NULL,
  content text NOT NULL,
  category text NOT NULL DEFAULT '',
  dedupe_key text NOT NULL DEFAULT '',
  /** pending / confirmed / rejected / modified */
  status text NOT NULL DEFAULT 'pending',
  reason text NOT NULL DEFAULT '',
  source_chapter_title text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asset_extraction_project_idx ON asset_extraction_suggestions (project_id);
CREATE INDEX IF NOT EXISTS asset_extraction_owner_status_idx ON asset_extraction_suggestions (owner_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS asset_extraction_dedupe_unique
  ON asset_extraction_suggestions (owner_id, project_id, dedupe_key) WHERE dedupe_key <> '';

-- P10.3 作者可控表达偏好（作者级；scope_project_id 为空表示全局）
CREATE TABLE IF NOT EXISTS style_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  dimension text NOT NULL,
  /** observed=统计观察 / preferred=作者主动偏好 / suggested=系统建议 */
  mode text NOT NULL DEFAULT 'suggested',
  enabled boolean NOT NULL DEFAULT true,
  value jsonb NOT NULL DEFAULT '{}'::jsonb,
  scope_project_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS style_preferences_owner_dimension_scope_unique
  ON style_preferences (owner_id, dimension, COALESCE(scope_project_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- P10.3 作者对草稿的行为记录（只记录，不自动固化成偏好）
CREATE TABLE IF NOT EXISTS style_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapter_id uuid,
  action text NOT NULL,
  preference_key text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS style_feedback_project_idx ON style_feedback (project_id);
CREATE INDEX IF NOT EXISTS style_feedback_owner_idx ON style_feedback (owner_id);
