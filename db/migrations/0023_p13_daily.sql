-- P13 持续记录与写作习惯系统：全部追加式新建表，不改 0001–0022。
-- 回滚：按逆序 DROP TABLE；这些表不被既有表外键引用，可安全回滚。

-- owner 级时区设置（DEC-TZ：新增 owner 级 user_settings，浏览器时区作默认值）。
CREATE TABLE IF NOT EXISTS user_settings (
  owner_id uuid PRIMARY KEY,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  reminder_enabled boolean NOT NULL DEFAULT false,
  reminder_time text NOT NULL DEFAULT '20:00',
  reminder_paused_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 每日一笔：原文权威；created_at 是服务器 UTC 真时间；local_date/backfilled 记录口径。
CREATE TABLE IF NOT EXISTS daily_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  request_key text NOT NULL,
  raw_input text NOT NULL,
  current_text text NOT NULL,
  timezone_label text NOT NULL,
  local_date date NOT NULL,
  backfilled boolean NOT NULL DEFAULT false,
  entry_type text NOT NULL DEFAULT '',
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_entries_raw_check CHECK (btrim(raw_input) <> '' AND length(raw_input) <= 20000),
  CONSTRAINT daily_entries_type_check CHECK (entry_type IN ('','idea','question','experience','observation','learning','writing_progress','other')),
  CONSTRAINT daily_entries_owner_request_unique UNIQUE (owner_id, request_key)
);
CREATE INDEX IF NOT EXISTS daily_entries_owner_date_idx ON daily_entries (owner_id, local_date DESC);
CREATE INDEX IF NOT EXISTS daily_entries_owner_created_idx ON daily_entries (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS daily_entries_owner_type_idx ON daily_entries (owner_id, entry_type);

-- 编辑历史：原文与每次改动的快照，不覆盖来源。
CREATE TABLE IF NOT EXISTS daily_entry_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  entry_id uuid NOT NULL REFERENCES daily_entries(id) ON DELETE CASCADE,
  text_snapshot text NOT NULL,
  edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS daily_entry_edits_owner_entry_idx ON daily_entry_edits (owner_id, entry_id, edited_at);

-- Daily Entry 与 Topic/Idea/WritingTask/Knowledge/其他 Entry 的显式关联；解除只删本行。
CREATE TABLE IF NOT EXISTS daily_entry_relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  entry_id uuid NOT NULL REFERENCES daily_entries(id) ON DELETE CASCADE,
  target_kind text NOT NULL,
  target_id uuid NOT NULL,
  relation_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_entry_relations_kind_check CHECK (target_kind IN ('topic','idea_card','writing_task','knowledge_source','daily_entry')),
  CONSTRAINT daily_entry_relations_unique UNIQUE (owner_id, entry_id, target_kind, target_id)
);
CREATE INDEX IF NOT EXISTS daily_entry_relations_owner_target_idx ON daily_entry_relations (owner_id, target_kind, target_id);

-- 独立活动事件：不替代内容，统计用。
CREATE TABLE IF NOT EXISTS habit_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  activity_type text NOT NULL,
  entry_id uuid,
  target_kind text NOT NULL DEFAULT '',
  target_id uuid,
  local_date date NOT NULL,
  timezone_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT habit_activities_type_check CHECK (activity_type IN ('entry_created','writing_progress','weekly_review_completed'))
);
CREATE INDEX IF NOT EXISTS habit_activities_owner_date_idx ON habit_activities (owner_id, local_date DESC, activity_type);
-- entry_created 每条 Entry 只记一次（防编辑重复计数）。
CREATE UNIQUE INDEX IF NOT EXISTS habit_activities_entry_created_unique
  ON habit_activities (owner_id, entry_id) WHERE activity_type = 'entry_created';

-- P13.3 AI 整理运行：状态明确、原文不被覆盖、派生结果单列。
CREATE TABLE IF NOT EXISTS daily_entry_ai_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  entry_id uuid NOT NULL REFERENCES daily_entries(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'done',
  summary text NOT NULL DEFAULT '',
  inferred_type text NOT NULL DEFAULT '',
  suggestions jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_kind text NOT NULL DEFAULT 'deterministic',
  prompt_version text NOT NULL DEFAULT '',
  model_name text NOT NULL DEFAULT '',
  error_kind text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_entry_ai_runs_status_check CHECK (status IN ('pending','running','done','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS daily_entry_ai_runs_owner_entry_idx ON daily_entry_ai_runs (owner_id, entry_id, created_at DESC);

-- P13.4 每周回顾：版本化、来源可追溯、保存为可回看记录。
CREATE TABLE IF NOT EXISTS weekly_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  week_start date NOT NULL,
  week_end date NOT NULL,
  version integer NOT NULL DEFAULT 1,
  request_key text NOT NULL,
  highlights jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_entry_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  insufficient boolean NOT NULL DEFAULT false,
  source_kind text NOT NULL DEFAULT 'deterministic',
  prompt_version text NOT NULL DEFAULT '',
  model_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weekly_reviews_owner_request_unique UNIQUE (owner_id, request_key)
);
CREATE INDEX IF NOT EXISTS daily_weekly_reviews_owner_week_idx ON weekly_reviews (owner_id, week_start DESC);
