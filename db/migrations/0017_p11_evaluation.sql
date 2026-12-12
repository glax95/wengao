-- P11.5 任务评价体系与多维消融：纯追加迁移，不改 0001–0016，不改历史 checksum。
-- 评价只逐项写 verdict + 证据，不产生总分或完成度；旧 ablation_evaluations 原样保留。

-- 四层 Rubric：通用 / 形态 / 目的 / 渠道。owner_id 为空表示系统内置。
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

-- 逐项评价结果：一行一个准则 + 一个 verdict，来源必须区分 ai / author / reader / platform。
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

-- 多维消融扩列：旧行 experiment_type 保持 rule，condition_json 为空的旧实验不改写。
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
-- 跨形态落 multi_factor 的兜底约束：schema.sql 与迁移可能同库各跑一次，故按名幂等添加。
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

-- 配对盲评记录：只存别名与作者录入的分数，不做自动评分、不冒充显著结论。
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
