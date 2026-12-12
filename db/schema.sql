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
-- P11.1 写作输出领域模型：纯追加，不改 0001–0013，不回填 chapters / works。
-- 分类约束与 docs/P11-DOMAIN-MODEL.md §3.1–3.3 一一对应。

CREATE TABLE IF NOT EXISTS writing_outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL,
  content_form text NOT NULL DEFAULT 'long_form',
  primary_purpose text NOT NULL DEFAULT 'share',
  secondary_purpose text,
  channel_family text NOT NULL DEFAULT 'general',
  channel_profile_id uuid,
  channel_profile_version text,
  audience jsonb NOT NULL,
  task_constraints jsonb NOT NULL,
  workflow_status text NOT NULL DEFAULT 'draft',
  archived_at timestamptz,
  latest_resolved_profile_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT writing_outputs_form_check
    CHECK (content_form IN ('long_form', 'spoken_script', 'course', 'research_document')),
  CONSTRAINT writing_outputs_purpose_check
    CHECK (primary_purpose IN ('share', 'explain', 'persuade', 'teach', 'convert', 'research')),
  CONSTRAINT writing_outputs_secondary_purpose_check
    CHECK (secondary_purpose IS NULL OR secondary_purpose IN ('share', 'explain', 'persuade', 'teach', 'convert', 'research')),
  CONSTRAINT writing_outputs_channel_check
    CHECK (channel_family IN ('article_platform', 'short_video', 'long_video_audio', 'book_publishing', 'course_delivery', 'academic_publishing', 'general')),
  CONSTRAINT writing_outputs_purpose_pair_check
    CHECK (secondary_purpose IS NULL OR secondary_purpose <> primary_purpose),
  CONSTRAINT writing_outputs_research_check
    CHECK ((primary_purpose <> 'research' AND coalesce(secondary_purpose, '') <> 'research') OR content_form = 'research_document')
);
CREATE INDEX IF NOT EXISTS writing_outputs_owner_project_idx ON writing_outputs (owner_id, project_id);
CREATE INDEX IF NOT EXISTS writing_outputs_owner_form_idx ON writing_outputs (owner_id, content_form);
CREATE INDEX IF NOT EXISTS writing_outputs_owner_status_idx ON writing_outputs (owner_id, workflow_status);

CREATE TABLE IF NOT EXISTS output_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  output_id uuid NOT NULL,
  project_id uuid NOT NULL,
  ordinal integer NOT NULL,
  block_type text NOT NULL,
  title text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  plain_text text NOT NULL DEFAULT '',
  structured jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_version integer NOT NULL DEFAULT 1,
  resolved_profile_snapshot_id uuid,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL DEFAULT 'user',
  confirmed_by text,
  turn_id uuid,
  content_hash text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS output_blocks_version_unique ON output_blocks (output_id, content_version, ordinal);
CREATE INDEX IF NOT EXISTS output_blocks_owner_output_ordinal_idx ON output_blocks (owner_id, output_id, ordinal);
CREATE INDEX IF NOT EXISTS output_blocks_snapshot_idx ON output_blocks (output_id, resolved_profile_snapshot_id);

CREATE TABLE IF NOT EXISTS writing_task_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  output_id uuid NOT NULL,
  project_id uuid NOT NULL,
  profile_json jsonb NOT NULL,
  version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS writing_task_profiles_output_version_unique
  ON writing_task_profiles (output_id, version);
CREATE INDEX IF NOT EXISTS writing_task_profiles_owner_output_idx
  ON writing_task_profiles (owner_id, output_id);

CREATE TABLE IF NOT EXISTS resolved_profile_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  output_id uuid,
  profile_json jsonb NOT NULL,
  rules_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  tools_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  workflow_version text NOT NULL DEFAULT 'p11.1-default',
  output_schema_version text NOT NULL DEFAULT 'p11.1',
  rubric_version text NOT NULL DEFAULT 'unset',
  prompt_version text NOT NULL DEFAULT 'p11.1',
  model_name text NOT NULL DEFAULT '',
  model_config_version text NOT NULL DEFAULT '',
  generation_params jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resolved_profile_snapshots_owner_output_idx
  ON resolved_profile_snapshots (owner_id, output_id);
CREATE INDEX IF NOT EXISTS resolved_profile_snapshots_created_idx
  ON resolved_profile_snapshots (owner_id, created_at);

-- 快照只 INSERT：连直接 SQL UPDATE 也拒绝，历史实验条件不被悄悄改写。
CREATE OR REPLACE FUNCTION p11_reject_snapshot_update() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'resolved_profile_snapshots is append-only';
END;
$$;
DROP TRIGGER IF EXISTS resolved_profile_snapshots_no_update ON resolved_profile_snapshots;
CREATE TRIGGER resolved_profile_snapshots_no_update
  BEFORE UPDATE ON resolved_profile_snapshots
  FOR EACH ROW EXECUTE FUNCTION p11_reject_snapshot_update();

CREATE TABLE IF NOT EXISTS channel_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  family text NOT NULL,
  platform_key text NOT NULL,
  version text NOT NULL,
  spec_json jsonb NOT NULL,
  source text NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  effective_date timestamptz,
  verified_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channel_profiles_owner_family_idx
  ON channel_profiles (owner_id, family, platform_key);
CREATE UNIQUE INDEX IF NOT EXISTS channel_profiles_owner_version_unique
  ON channel_profiles (owner_id, family, platform_key, version)
  WHERE owner_id IS NOT NULL;

-- P11.2 规则动态解析与 Tool Registry：纯追加，不改历史版本；四表只定义结构，
-- 种子由 lib/p11 的 ensureP11Catalog(ownerId) 按作者惰性写入。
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

-- P11.4a 思想关系产品闭环：追加端点、确认事件与后续阶段列。
CREATE TABLE IF NOT EXISTS relation_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  relation_id uuid NOT NULL,
  side text NOT NULL,
  target_kind text NOT NULL,
  target_id uuid NOT NULL,
  target_project_id uuid,
  source_ref text NOT NULL DEFAULT '',
  version_id uuid,
  content_hash text NOT NULL DEFAULT '',
  "offset" integer,
  "length" integer,
  snapshot_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT relation_endpoints_side_check CHECK (side IN ('from', 'to')),
  CONSTRAINT relation_endpoints_target_kind_check
    CHECK (target_kind IN ('idea_card', 'knowledge_source', 'knowledge_chunk', 'message', 'output_block'))
);
CREATE UNIQUE INDEX IF NOT EXISTS relation_endpoints_relation_side_unique
  ON relation_endpoints (relation_id, side);
CREATE INDEX IF NOT EXISTS relation_endpoints_owner_target_idx
  ON relation_endpoints (owner_id, target_kind, target_id);
CREATE INDEX IF NOT EXISTS relation_endpoints_owner_relation_idx
  ON relation_endpoints (owner_id, relation_id);
CREATE INDEX IF NOT EXISTS relation_endpoints_target_project_idx
  ON relation_endpoints (owner_id, target_project_id);

CREATE TABLE IF NOT EXISTS confirmation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid,
  event_type text NOT NULL,
  source_ref text NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  payload_hash text NOT NULL DEFAULT '',
  CONSTRAINT confirmation_events_type_check CHECK (event_type IN ('message', 'action', 'import'))
);
CREATE INDEX IF NOT EXISTS confirmation_events_owner_project_idx
  ON confirmation_events (owner_id, project_id);
CREATE INDEX IF NOT EXISTS confirmation_events_source_ref_idx
  ON confirmation_events (owner_id, source_ref);

ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS relation_semantic text NOT NULL DEFAULT 'general';
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS from_endpoint_id uuid;
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS to_endpoint_id uuid;
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS origin_project_id uuid;
CREATE INDEX IF NOT EXISTS idea_relations_semantic_idx ON idea_relations (owner_id, relation_semantic);
CREATE INDEX IF NOT EXISTS idea_relations_origin_project_idx ON idea_relations (owner_id, origin_project_id);

ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS source_version_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS "offset" integer;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS "length" integer;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS dedupe_hash text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS output_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS block_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS generation_source text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS generation_snapshot_id uuid;
CREATE INDEX IF NOT EXISTS asset_extraction_dedupe_hash_idx
  ON asset_extraction_suggestions (owner_id, dedupe_hash);

ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_form text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_purpose text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_channel_family text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_output_id uuid;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'preferred';
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS source_event_id uuid;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS verified_at timestamptz;
DROP INDEX IF EXISTS style_preferences_owner_dimension_scope_unique;
CREATE UNIQUE INDEX IF NOT EXISTS style_preferences_owner_dimension_scope_v2_unique
  ON style_preferences (
    owner_id,
    dimension,
    COALESCE(scope_project_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(scope_form, ''),
    COALESCE(scope_purpose, ''),
    COALESCE(scope_channel_family, ''),
    COALESCE(scope_output_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE OR REPLACE FUNCTION p11_relation_default_endpoints() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  from_card record;
  to_card record;
BEGIN
  SELECT id, project_id, source_ref, content INTO from_card
    FROM idea_cards WHERE id = NEW.from_idea_id;
  SELECT id, project_id, source_ref, content INTO to_card
    FROM idea_cards WHERE id = NEW.to_idea_id;
  INSERT INTO relation_endpoints (
    owner_id, project_id, relation_id, side, target_kind, target_id,
    target_project_id, source_ref, content_hash, "offset", "length", snapshot_text
  ) VALUES
    (NEW.owner_id, NEW.project_id, NEW.id, 'from', 'idea_card', NEW.from_idea_id,
      COALESCE(from_card.project_id, NEW.project_id), COALESCE(from_card.source_ref, ''), '',
      NULL, NULL, LEFT(COALESCE(from_card.content, ''), 280)),
    (NEW.owner_id, NEW.project_id, NEW.id, 'to', 'idea_card', NEW.to_idea_id,
      COALESCE(to_card.project_id, NEW.project_id), COALESCE(to_card.source_ref, ''), '',
      NULL, NULL, LEFT(COALESCE(to_card.content, ''), 280));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS idea_relations_default_endpoints ON idea_relations;
CREATE TRIGGER idea_relations_default_endpoints
  AFTER INSERT ON idea_relations
  FOR EACH ROW EXECUTE FUNCTION p11_relation_default_endpoints();

-- P11.5 任务评价体系与多维消融：四层 Rubric、逐项评价结果、配对盲评。
-- 评价只逐项记 verdict + 证据，不产生总分；旧 ablation_evaluations 原样保留。
CREATE TABLE IF NOT EXISTS evaluation_rubrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid,
  level text NOT NULL,
  rubric_key text NOT NULL,
  criteria_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evaluation_rubrics_level_check CHECK (level IN ('universal', 'form', 'purpose', 'channel'))
);
CREATE UNIQUE INDEX IF NOT EXISTS evaluation_rubrics_scope_unique
  ON evaluation_rubrics (
    COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid),
    level,
    rubric_key,
    version
  );
CREATE INDEX IF NOT EXISTS evaluation_rubrics_owner_level_idx
  ON evaluation_rubrics (owner_id, level);

CREATE TABLE IF NOT EXISTS evaluation_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  output_id uuid NOT NULL,
  block_id uuid,
  snapshot_id uuid,
  rubric_id uuid NOT NULL,
  criterion_key text NOT NULL,
  source text NOT NULL,
  result_text text NOT NULL DEFAULT '',
  verdict text NOT NULL,
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evaluation_results_source_check
    CHECK (source IN ('ai', 'author', 'reader', 'platform')),
  CONSTRAINT evaluation_results_verdict_check
    CHECK (verdict IN ('pass', 'fail', 'warn', 'not_applicable'))
);
CREATE INDEX IF NOT EXISTS evaluation_results_owner_output_idx
  ON evaluation_results (owner_id, output_id);
CREATE INDEX IF NOT EXISTS evaluation_results_owner_snapshot_idx
  ON evaluation_results (owner_id, snapshot_id);
CREATE INDEX IF NOT EXISTS evaluation_results_owner_project_idx
  ON evaluation_results (owner_id, project_id);

ALTER TABLE ablation_experiments
  ADD COLUMN IF NOT EXISTS experiment_type text NOT NULL DEFAULT 'rule';
ALTER TABLE ablation_experiments
  ADD COLUMN IF NOT EXISTS snapshot_id uuid;
ALTER TABLE ablation_experiments
  ADD COLUMN IF NOT EXISTS rubric_version text;
ALTER TABLE ablation_experiments
  ADD COLUMN IF NOT EXISTS condition_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE ablation_experiments
  ADD COLUMN IF NOT EXISTS paired_group_id uuid;
-- 跨形态落 multi_factor 的兜底约束：迁移文件与基线可能同库各跑一次，故按名幂等添加。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ablation_experiments_type_check') THEN
    ALTER TABLE ablation_experiments
      ADD CONSTRAINT ablation_experiments_type_check
      CHECK (experiment_type IN ('rule', 'purpose', 'channel', 'multi_factor'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS ablation_experiments_paired_group_idx
  ON ablation_experiments (owner_id, paired_group_id);
CREATE INDEX IF NOT EXISTS ablation_experiments_type_idx
  ON ablation_experiments (owner_id, experiment_type);

CREATE TABLE IF NOT EXISTS blind_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  paired_group_id uuid NOT NULL,
  output_id uuid NOT NULL,
  reviewer_alias text NOT NULL,
  source text NOT NULL,
  scores_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT blind_reviews_source_check CHECK (source IN ('author', 'reader', 'platform'))
);
CREATE INDEX IF NOT EXISTS blind_reviews_owner_group_idx
  ON blind_reviews (owner_id, paired_group_id);
CREATE INDEX IF NOT EXISTS blind_reviews_owner_output_idx
  ON blind_reviews (owner_id, output_id);
