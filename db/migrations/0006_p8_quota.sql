-- P8.1 配额原子占额与数据库级退款幂等。
-- 只增表/增列，不改历史行；旧 llm_quotas.used 语义不变（reserved 即计入 used）。
CREATE TABLE IF NOT EXISTS llm_quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  /** 占额当日 YYYY-MM-DD，退款必须退这一天，不按退款时当前 UTC 日期重算 */
  day text NOT NULL,
  /** 占额类别：keyless / custom（custom 不产生 reservation，仅留字段兼容） */
  kind text NOT NULL DEFAULT 'keyless',
  /** 可选业务幂等键；同一逻辑调用重复占额时避免产生第二条预留 */
  reservation_key text,
  /** reserved | committed | refunded | expired */
  status text NOT NULL DEFAULT 'reserved',
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  refunded_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 minutes')
);

CREATE INDEX IF NOT EXISTS llm_quota_reservations_owner_day_idx
  ON llm_quota_reservations (owner_id, day);
CREATE INDEX IF NOT EXISTS llm_quota_reservations_status_expires_idx
  ON llm_quota_reservations (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS llm_quota_reservations_key_unique
  ON llm_quota_reservations (owner_id, reservation_key)
  WHERE reservation_key IS NOT NULL;

-- 模型调用审计关联到一次逻辑预留，供 turnId / reservation 联查。旧行为 NULL。
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS reservation_id uuid;
