-- P13.6 应用内轻提示：纯追加，不改 0023 及更早迁移。
-- 渠道授权显式留痕；默认 reminder_enabled=false，不因首次引导默认订阅。
ALTER TABLE user_settings
  ADD COLUMN IF NOT EXISTS reminder_channel text NOT NULL DEFAULT '';

-- 每个 owner 每个本地自然日最多展示一次轻提示，避免高频催促。
CREATE TABLE IF NOT EXISTS daily_reminder_shows (
  owner_id uuid NOT NULL,
  local_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, local_date)
);

CREATE INDEX IF NOT EXISTS daily_reminder_shows_owner_date_idx
  ON daily_reminder_shows (owner_id, local_date);
