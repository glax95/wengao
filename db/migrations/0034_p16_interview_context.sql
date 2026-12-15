-- P16 阶段 1-6：P15.7 发现质量闭环 + P14 Topic 采访与写作上下文贯通。
-- 纪律：纯追加 + 既有表加列，全部带默认值向后兼容；不改已锁定迁移；原始记录不改写。
-- 所有新增表均为派生数据或状态记录，可安全重建；回滚脚本见文件末尾注释。

-- A. 选题候选：把「主题身份」与「本轮证据集」分离，持久化完整解释与模型状态。
ALTER TABLE p15_topic_candidates
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'rule',
  ADD COLUMN IF NOT EXISTS theme_key text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS model_status text NOT NULL DEFAULT 'rule',
  ADD COLUMN IF NOT EXISTS degraded_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS quality_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS added_value text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS lineage_json jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE p15_topic_candidates DROP CONSTRAINT IF EXISTS p15_topic_candidates_origin_check;
ALTER TABLE p15_topic_candidates ADD CONSTRAINT p15_topic_candidates_origin_check
  CHECK (origin in ('rule','ai','author','mixed'));
ALTER TABLE p15_topic_candidates DROP CONSTRAINT IF EXISTS p15_topic_candidates_model_status_check;
ALTER TABLE p15_topic_candidates ADD CONSTRAINT p15_topic_candidates_model_status_check
  CHECK (model_status in ('rule','model','fallback','unconfigured'));
CREATE INDEX IF NOT EXISTS p15_topic_candidates_theme_idx
  ON p15_topic_candidates (owner_id, theme_key);

-- B. 候选来源关联：补 source type 约束，统一六类来源契约（含 thought_insight）。
ALTER TABLE p157_candidate_sources DROP CONSTRAINT IF EXISTS p157_candidate_sources_type_check;
ALTER TABLE p157_candidate_sources ADD CONSTRAINT p157_candidate_sources_type_check
  CHECK (source_type in ('daily_entry','knowledge_source','idea_card','writing_output','topic','thought_insight','message','idea'));

-- C. 来源增量事件：lease / 重试 / dead-letter / checkpoint，避免旧事件卡队列。
ALTER TABLE p157_source_events
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS checkpoint_cursor text NOT NULL DEFAULT '';
UPDATE p157_source_events SET status = 'processed' WHERE processed_at IS NOT NULL AND status = 'pending';
ALTER TABLE p157_source_events DROP CONSTRAINT IF EXISTS p157_source_events_status_check;
ALTER TABLE p157_source_events ADD CONSTRAINT p157_source_events_status_check
  CHECK (status in ('pending','processing','processed','failed','dead_letter','skipped'));
CREATE INDEX IF NOT EXISTS p157_source_events_status_idx
  ON p157_source_events (status, created_at);

-- D. 采访素材候选：回链 Topic + 12 类素材语义（保留旧 objectType 兼容）。
ALTER TABLE interview_material_candidates
  ADD COLUMN IF NOT EXISTS topic_id uuid,
  ADD COLUMN IF NOT EXISTS material_kind text NOT NULL DEFAULT 'claim',
  ADD COLUMN IF NOT EXISTS evidence_kind text NOT NULL DEFAULT 'direct';
ALTER TABLE interview_material_candidates DROP CONSTRAINT IF EXISTS interview_material_candidates_material_kind_check;
ALTER TABLE interview_material_candidates ADD CONSTRAINT interview_material_candidates_material_kind_check
  CHECK (material_kind in ('experience','decision','action','result','claim','reasoning','example',
    'counterexample','evidence','limitation','open_question','quote','fact','preference'));
CREATE INDEX IF NOT EXISTS interview_material_candidates_topic_idx
  ON interview_material_candidates (owner_id, topic_id, status, created_at);

-- E. 采访小结版本：结构化、分层标记、作者可修改确认，不覆盖问题/回答/候选历史。
CREATE TABLE IF NOT EXISTS topic_interview_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  session_id uuid,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'pending',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  author_note text NOT NULL DEFAULT '',
  model_status text NOT NULL DEFAULT 'rule',
  prompt_version text NOT NULL DEFAULT '',
  request_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topic_interview_summaries_unique UNIQUE (owner_id, topic_id, version),
  CONSTRAINT topic_interview_summaries_request_unique UNIQUE (owner_id, request_key),
  CONSTRAINT topic_interview_summaries_status_check
    CHECK (status in ('pending','confirmed','draft')),
  CONSTRAINT topic_interview_summaries_model_check
    CHECK (model_status in ('rule','model','fallback','unconfigured'))
);
CREATE INDEX IF NOT EXISTS topic_interview_summaries_topic_idx
  ON topic_interview_summaries (owner_id, topic_id, created_at DESC);

-- F. 发现扫描记录：真实扫描数、截断范围、分页游标、失败来源，供 UI 如实展示。
CREATE TABLE IF NOT EXISTS p157_scan_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  run_id uuid,
  job_id uuid,
  mode text NOT NULL DEFAULT 'rule',
  scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  scan_count integer NOT NULL DEFAULT 0,
  truncated_types jsonb NOT NULL DEFAULT '[]'::jsonb,
  cursor_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  failed_sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  model_status text NOT NULL DEFAULT 'rule',
  degraded_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p157_scan_reports_mode_check CHECK (mode in ('rule','ai'))
);
CREATE INDEX IF NOT EXISTS p157_scan_reports_run_idx ON p157_scan_reports (owner_id, run_id);

-- 回滚（全部为派生数据与新增列；旧列保留默认值）：
--   DROP TABLE IF EXISTS p157_scan_reports, topic_interview_summaries;
--   ALTER TABLE interview_material_candidates DROP COLUMN IF EXISTS topic_id, material_kind, evidence_kind;
--   ALTER TABLE p157_source_events DROP COLUMN IF EXISTS status, attempts, lease_until, last_error, checkpoint_cursor;
--   ALTER TABLE p157_candidate_sources DROP CONSTRAINT IF EXISTS p157_candidate_sources_type_check;
--   ALTER TABLE p15_topic_candidates DROP COLUMN IF EXISTS origin, theme_key, model_status, degraded_reason, quality_json, added_value, lineage_json;
