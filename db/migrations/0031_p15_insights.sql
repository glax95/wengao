-- P15.1 智能思想回顾（纯追加）。
-- 分层：原始记录不可被 AI 覆盖；洞察为派生数据，可纠正/失效/重新生成；
-- 作者反馈 append-only；同一来源指纹 + 配置版本命中即复用，变化才产新版本，旧版保留。

CREATE TABLE IF NOT EXISTS thought_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  period_key text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  scope_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_ids text[] NOT NULL DEFAULT '{}',
  source_fingerprint text NOT NULL DEFAULT '',
  source_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
  config_version text NOT NULL DEFAULT '',
  model_name text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'done',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thought_reviews_owner_period_version_unique UNIQUE (owner_id, period_key, version),
  CONSTRAINT thought_reviews_status_check CHECK (status in ('done', 'degraded'))
);
CREATE INDEX IF NOT EXISTS thought_reviews_owner_period_idx
  ON thought_reviews (owner_id, period_key, created_at DESC);

CREATE TABLE IF NOT EXISTS thought_insights (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  review_id uuid NOT NULL,
  insight_type text NOT NULL,
  title text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  interpretation text NOT NULL DEFAULT '',
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_excerpts jsonb NOT NULL DEFAULT '[]'::jsonb,
  confidence text NOT NULL DEFAULT 'low',
  is_hypothesis boolean NOT NULL DEFAULT false,
  author_status text NOT NULL DEFAULT 'unseen',
  author_note text NOT NULL DEFAULT '',
  dedupe_key text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thought_insights_review_type_dedupe_unique UNIQUE (review_id, insight_type, dedupe_key),
  CONSTRAINT thought_insights_type_check CHECK (insight_type in ('focus','new_idea','relation','conflict','open_question','opportunity')),
  CONSTRAINT thought_insights_confidence_check CHECK (confidence in ('low','medium','high')),
  CONSTRAINT thought_insights_author_status_check CHECK (author_status in ('unseen','accepted','partial','corrected','rejected'))
);
CREATE INDEX IF NOT EXISTS thought_insights_owner_type_idx
  ON thought_insights (owner_id, insight_type, author_status);
CREATE INDEX IF NOT EXISTS thought_insights_review_idx ON thought_insights (review_id);

CREATE TABLE IF NOT EXISTS insight_feedback_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  insight_id uuid NOT NULL,
  from_status text NOT NULL DEFAULT 'unseen',
  to_status text NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS insight_feedback_owner_insight_idx
  ON insight_feedback_events (owner_id, insight_id, created_at DESC);

-- 回滚（派生洞察与反馈，可安全丢弃；不影响原始记录与已确认思想资产）：
--   DROP TABLE IF EXISTS insight_feedback_events;
--   DROP TABLE IF EXISTS thought_insights;
--   DROP TABLE IF EXISTS thought_reviews;
