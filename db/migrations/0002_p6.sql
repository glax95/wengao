-- P6-3 版本化迁移：消融实验溯源与结论状态。
-- 全部 CREATE TABLE IF NOT EXISTS，不动任何旧表列；可重复执行。
-- 结论表独立于 P5 偏好表，不写 decidedVariant / rule_preferences。

CREATE TABLE IF NOT EXISTS ablation_provenance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id uuid NOT NULL,
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  model text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT '',
  prompt_hash text NOT NULL DEFAULT '',
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  rule_before jsonb NOT NULL DEFAULT '{}'::jsonb,
  rule_after jsonb NOT NULL DEFAULT '{}'::jsonb,
  conditions jsonb NOT NULL DEFAULT '{}'::jsonb,
  generation_status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ablation_provenance_experiment_unique ON ablation_provenance (experiment_id, owner_id);
CREATE INDEX IF NOT EXISTS ablation_provenance_owner_project_idx ON ablation_provenance (owner_id, project_id);

CREATE TABLE IF NOT EXISTS ablation_conclusions (
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  evidence_count integer NOT NULL DEFAULT 0,
  summary text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, project_id, rule_id)
);
