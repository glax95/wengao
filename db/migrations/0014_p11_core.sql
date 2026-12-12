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
