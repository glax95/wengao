-- P15.7 思想复盘闭环与 AI 主动选题发现（纯追加 + 既有表加列）。
-- 纪律：原始记录不可改写；所有新增表均为派生数据，可安全重建；不改已锁定迁移。

-- A. 回顾运行态与来源计数（供页面展示任务状态，不替换原 status 语义）
ALTER TABLE thought_reviews ADD COLUMN IF NOT EXISTS error_kind text NOT NULL DEFAULT '';
ALTER TABLE thought_reviews ADD COLUMN IF NOT EXISTS job_id uuid;
ALTER TABLE thought_reviews ADD COLUMN IF NOT EXISTS source_count integer NOT NULL DEFAULT 0;
ALTER TABLE thought_reviews DROP CONSTRAINT IF EXISTS thought_reviews_status_check;
ALTER TABLE thought_reviews ADD CONSTRAINT thought_reviews_status_check
  CHECK (status in ('pending','running','done','partial','degraded','failed','cancelled'));

-- B. 洞察分层与证据语义：观察/解释/假设均须有触发来源，added_value 说明新增解释价值
ALTER TABLE thought_insights ADD COLUMN IF NOT EXISTS layer text NOT NULL DEFAULT 'observation';
ALTER TABLE thought_insights ADD COLUMN IF NOT EXISTS evidence_kind text NOT NULL DEFAULT 'direct';
ALTER TABLE thought_insights ADD COLUMN IF NOT EXISTS added_value text NOT NULL DEFAULT '';
ALTER TABLE thought_insights DROP CONSTRAINT IF EXISTS thought_insights_layer_check;
ALTER TABLE thought_insights ADD CONSTRAINT thought_insights_layer_check
  CHECK (layer in ('observation','interpretation'));
ALTER TABLE thought_insights ADD CONSTRAINT thought_insights_evidence_kind_check
  CHECK (evidence_kind in ('direct','context','hypothesis'));

-- C. 作者反馈幂等：同一 request_key 只产生一条事件；历史数据回填唯一 key
ALTER TABLE insight_feedback_events ADD COLUMN IF NOT EXISTS request_key text NOT NULL DEFAULT '';
UPDATE insight_feedback_events SET request_key = id::text WHERE request_key = '';
CREATE UNIQUE INDEX IF NOT EXISTS insight_feedback_owner_request_unique
  ON insight_feedback_events (owner_id, request_key);

-- D. 任务退避：失败后按 next_attempt_at 重新可领取
ALTER TABLE p15_jobs ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS p15_jobs_owner_due_idx ON p15_jobs (owner_id, status, next_attempt_at);

-- E. 扩展 P15 选题候选（保留旧字段与旧数据）
ALTER TABLE p15_topic_candidates
  ADD COLUMN IF NOT EXISTS opportunity_types jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS core_question text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS angle text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS discovery_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS source_relation text NOT NULL DEFAULT '可能关联',
  ADD COLUMN IF NOT EXISTS material_sufficiency text NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS gaps_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS author_note text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS merged_into uuid,
  ADD COLUMN IF NOT EXISTS run_id uuid,
  ADD COLUMN IF NOT EXISTS job_id uuid,
  ADD COLUMN IF NOT EXISTS prompt_version text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE p15_topic_candidates DROP CONSTRAINT IF EXISTS p15_topic_candidates_status_check;
ALTER TABLE p15_topic_candidates ADD CONSTRAINT p15_topic_candidates_status_check
  CHECK (status in ('pending','confirmed','rejected','new','pending_review','accepted','snoozed','merged','rejected','in_progress','completed'));

-- F. 候选来源关联：稳定唯一键，禁止重复关联同一来源
CREATE TABLE IF NOT EXISTS p157_candidate_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  excerpt text NOT NULL DEFAULT '',
  relation text NOT NULL DEFAULT '共同主题',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p157_candidate_sources_unique UNIQUE (owner_id, candidate_id, source_type, source_id)
);
CREATE INDEX IF NOT EXISTS p157_candidate_sources_candidate_idx
  ON p157_candidate_sources (owner_id, candidate_id, source_type);

-- G. 候选事件历史：作者操作与 AI 更新均可追溯，request_key 幂等
CREATE TABLE IF NOT EXISTS p157_candidate_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  action text NOT NULL,
  actor text NOT NULL DEFAULT 'author',
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p157_candidate_events_request_unique UNIQUE (owner_id, request_key)
);
CREATE INDEX IF NOT EXISTS p157_candidate_events_candidate_idx
  ON p157_candidate_events (owner_id, candidate_id, created_at DESC);

-- H. 新内容增量标记：写入入口只打标，不逐条调用模型；Worker 合并窗口批处理
CREATE TABLE IF NOT EXISTS p157_source_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  fingerprint text NOT NULL DEFAULT '',
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p157_source_events_unique UNIQUE (owner_id, source_type, source_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS p157_source_events_due_idx
  ON p157_source_events (owner_id, processed_at, created_at);

-- 回滚（全部为派生数据与新增列；旧列保留默认值）：
--   DROP TABLE IF EXISTS p157_source_events, p157_candidate_events, p157_candidate_sources;
--   ALTER TABLE p15_topic_candidates DROP COLUMN IF EXISTS opportunity_types, ...;
--   ALTER TABLE thought_reviews DROP COLUMN IF EXISTS error_kind, job_id, source_count;
