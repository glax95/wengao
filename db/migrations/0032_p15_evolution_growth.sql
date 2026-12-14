-- P15.2/P15.3/P15.4 观点演变、记录→选题候选、成长反馈、异步任务（纯追加）。
-- 不新建关系表（复用 idea_relations 七类），不新建选题实体（复用 topics），
-- 不新建写作任务（复用 deriveTaskFromTopic）。本迁移只承载派生对象。

-- 观点演变时间线：同一思想对象的阶段表达，旧观点不覆盖。
CREATE TABLE IF NOT EXISTS thought_evolution_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  idea_card_id uuid NOT NULL,
  phase text NOT NULL,
  before_text text NOT NULL DEFAULT '',
  after_text text NOT NULL DEFAULT '',
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT thought_evolution_phase_check CHECK (phase in ('earliest','supplement','evidence','counterexample','correction','current'))
);
CREATE INDEX IF NOT EXISTS thought_evolution_owner_idea_idx
  ON thought_evolution_events (owner_id, idea_card_id, at);

-- 记录→选题候选：作者确认前不创建 Topic；确认后回填 topic_id，重复确认幂等。
CREATE TABLE IF NOT EXISTS p15_topic_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  review_id uuid,
  source_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  title text NOT NULL DEFAULT '',
  why text NOT NULL DEFAULT '',
  core_angle text NOT NULL DEFAULT '',
  audience text NOT NULL DEFAULT '',
  suggested_forms text[] NOT NULL DEFAULT '{}',
  suggested_purposes text[] NOT NULL DEFAULT '{}',
  suggested_channels text[] NOT NULL DEFAULT '{}',
  evidence_gaps text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending',
  topic_id uuid,
  dedupe_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p15_topic_candidates_owner_dedupe_unique UNIQUE (owner_id, dedupe_key),
  CONSTRAINT p15_topic_candidates_status_check CHECK (status in ('pending','confirmed','rejected'))
);
CREATE INDEX IF NOT EXISTS p15_topic_candidates_owner_status_idx
  ON p15_topic_candidates (owner_id, status, created_at DESC);

-- 成长反馈：来源分离，不给总分；维度可隐藏。
CREATE TABLE IF NOT EXISTS growth_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  period_from date NOT NULL,
  period_to date NOT NULL,
  source_kind text NOT NULL,
  dimensions jsonb NOT NULL DEFAULT '[]'::jsonb,
  hidden_dimensions text[] NOT NULL DEFAULT '{}',
  source_fingerprint text NOT NULL DEFAULT '',
  config_version text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT growth_reports_source_kind_check CHECK (source_kind in ('system','ai','owner_confirmed','reader','platform'))
);
CREATE INDEX IF NOT EXISTS growth_reports_owner_period_idx
  ON growth_reports (owner_id, period_from, period_to, created_at DESC);

-- 异步任务：状态机 + 幂等键 + 取消标志 + 租约超时回收。
CREATE TABLE IF NOT EXISTS p15_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  job_type text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  cancel_requested boolean NOT NULL DEFAULT false,
  lease_until timestamptz,
  result_ref uuid,
  input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT p15_jobs_owner_idem_unique UNIQUE (owner_id, idempotency_key),
  CONSTRAINT p15_jobs_status_check CHECK (status in ('pending','running','done','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS p15_jobs_owner_type_idx ON p15_jobs (owner_id, job_type, status);

-- 回滚（全部为派生数据，可安全丢弃）：
--   DROP TABLE IF EXISTS p15_jobs;
--   DROP TABLE IF EXISTS growth_reports;
--   DROP TABLE IF EXISTS p15_topic_candidates;
--   DROP TABLE IF EXISTS thought_evolution_events;
