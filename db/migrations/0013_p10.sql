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
