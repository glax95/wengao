-- P12.3 AI 选题发现：临时推荐与任务状态。纯追加，不改 0001–0019 checksum。
-- 推荐在用户保存前只是建议，不写 topics；保存动作由 API 显式创建 Topic。

CREATE TABLE IF NOT EXISTS topic_discovery_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  /** 幂等键：相同请求重试不重复消耗额度、不产生第二批推荐。 */
  request_key text NOT NULL,
  focus text NOT NULL DEFAULT '',
  audience text NOT NULL DEFAULT '',
  /** pending | running | done | failed | cancelled */
  status text NOT NULL DEFAULT 'pending',
  error_kind text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT 'p12.3-deterministic-v1',
  model_name text NOT NULL DEFAULT '',
  result_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topic_discovery_runs_status_check CHECK (status IN ('pending','running','done','failed','cancelled')),
  CONSTRAINT topic_discovery_runs_owner_key_unique UNIQUE (owner_id, request_key)
);
CREATE INDEX IF NOT EXISTS topic_discovery_runs_owner_created_idx ON topic_discovery_runs (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS topic_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  run_id uuid NOT NULL,
  title text NOT NULL,
  why text NOT NULL DEFAULT '',
  angle text NOT NULL DEFAULT '',
  sources_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_base_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_gaps_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  claims_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  suggested_profiles_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  /** suggested | saved | ignored | duplicate；只有 saved 才会创建 Topic。 */
  status text NOT NULL DEFAULT 'suggested',
  feedback text NOT NULL DEFAULT '',
  duplicate_of uuid,
  saved_topic_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topic_recommendations_status_check CHECK (status IN ('suggested','saved','ignored','duplicate'))
);
CREATE INDEX IF NOT EXISTS topic_recommendations_owner_run_idx ON topic_recommendations (owner_id, run_id);
CREATE INDEX IF NOT EXISTS topic_recommendations_owner_status_idx ON topic_recommendations (owner_id, status);
