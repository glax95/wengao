-- P14.6 采访轮次幂等结果（纯追加）。
-- 同一 turn id 的重试直接复用已生成问题，不重复调用模型、不重复扣费。

CREATE TABLE IF NOT EXISTS interview_turn_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  turn_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  session_id uuid,
  action text NOT NULL,
  result jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interview_turn_results_turn_unique UNIQUE (turn_id)
);
CREATE INDEX IF NOT EXISTS interview_turn_results_owner_idx
  ON interview_turn_results (owner_id, project_id, created_at DESC);

-- 回滚（派生缓存，可安全丢弃）：
--   DROP TABLE IF EXISTS interview_turn_results;
