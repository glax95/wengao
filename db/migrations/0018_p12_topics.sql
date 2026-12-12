-- P12.1 选题实体：纯追加，不改 0001–0017，不改历史 checksum。
-- 设计真源 docs/P12-0-DOMAIN-REVIEW.md §4/§8；DEC-01 owner 级、DEC-02 主选题列、DEC-03 软删除。
-- 不回填 chapters/works/projects，不把旧项目自动变成 Topic。

CREATE TABLE IF NOT EXISTS topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  /** 用户最初原文：AI 只能读，不许改写覆盖。 */
  raw_input text NOT NULL,
  title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  core_question text NOT NULL DEFAULT '',
  core_angle text NOT NULL DEFAULT '',
  intended_audience text NOT NULL DEFAULT '',
  value_proposition text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'inbox',
  /** P11 目的枚举，仅作建议；空表示尚未判断。 */
  primary_purpose text,
  suggested_content_forms text[] NOT NULL DEFAULT '{}',
  suggested_channels text[] NOT NULL DEFAULT '{}',
  source_type text NOT NULL DEFAULT 'manual_capture',
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_gaps text[] NOT NULL DEFAULT '{}',
  /** 作者确认过的字段名列表；AI 建议不进此列。 */
  owner_confirmed_fields text[] NOT NULL DEFAULT '{}',
  /** 轻量去重指纹，仅用于相近候选提示，不自动删除任何选题。 */
  dedupe_hash text NOT NULL DEFAULT '',
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topics_status_check CHECK (status IN ('inbox','developing','selected','in_progress','paused','archived')),
  CONSTRAINT topics_purpose_check CHECK (primary_purpose IS NULL OR primary_purpose IN ('share','explain','persuade','teach','convert','research')),
  CONSTRAINT topics_source_check CHECK (source_type IN ('manual_capture','personal_knowledge','knowledge_gap','work_derivative','user_prompted','external_research')),
  CONSTRAINT topics_raw_input_check CHECK (length(btrim(raw_input)) > 0 AND length(raw_input) <= 20000)
);
CREATE INDEX IF NOT EXISTS topics_owner_status_idx ON topics (owner_id, status);
CREATE INDEX IF NOT EXISTS topics_owner_updated_idx ON topics (owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS topics_owner_dedupe_idx ON topics (owner_id, dedupe_hash) WHERE dedupe_hash <> '';

/** 选题 ↔ 写作任务多对多：一个选题多个任务，一个任务一个主选题（primary=true 唯一）。DEC-02。 */
CREATE TABLE IF NOT EXISTS topic_task_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  output_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  /** 创建任务时冻结的选题上下文，任务创建后 Topic 变化不自动改写。 */
  source_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topic_task_links_topic_output_unique UNIQUE (topic_id, output_id)
);
/** 一个选题只能有一个主任务：部分唯一索引（Postgres 的 UNIQUE 约束不支持 WHERE）。 */
CREATE UNIQUE INDEX IF NOT EXISTS topic_task_links_one_primary
  ON topic_task_links (topic_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS topic_task_links_owner_idx ON topic_task_links (owner_id, output_id);
