-- P16 §2.6：Worker 跨实例单主租约。纯追加，可回滚，不改已锁定迁移。
-- 用数据库行做租约而非 session advisory lock，兼容 Neon（WebSocket）与本地 pg 两种驱动。
CREATE TABLE IF NOT EXISTS p157_worker_leases (
  lease_key text PRIMARY KEY,
  holder_id uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  acquired_at timestamptz NOT NULL DEFAULT now()
);
-- 单例工作节点租约；主节点失效后 lease_until 过期，其他节点可原子抢占。
INSERT INTO p157_worker_leases (lease_key, holder_id, lease_until)
VALUES ('p157-worker', '00000000-0000-0000-0000-000000000000', now() - interval '1 second')
ON CONFLICT (lease_key) DO NOTHING;

-- 健康状态与最近轮询留痕（供 UI 显示真实的后台运行状态）。
CREATE TABLE IF NOT EXISTS p157_worker_heartbeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  holder_id uuid NOT NULL,
  last_tick_at timestamptz NOT NULL DEFAULT now(),
  processed_count integer NOT NULL DEFAULT 0,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS p157_worker_heartbeats_recent_idx
  ON p157_worker_heartbeats (last_tick_at DESC);

-- 回滚：
--   DROP TABLE IF EXISTS p157_worker_heartbeats, p157_worker_leases;
