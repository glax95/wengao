-- P13.8 记录可靠性补强：全部追加式，不改 0001–0024。
-- 回滚见文件末尾注释。

-- ============================================================
-- P13.8.2 保存幂等：requestKey 绑定内容 Hash
-- ============================================================
-- payload_hash 记录该 requestKey 首次提交时规范化内容的 SHA-256。
-- 同 owner + 同 requestKey + 同 hash → 幂等返回原记录；
-- 同 owner + 同 requestKey + 不同 hash → 明确 409 冲突，绝不返回旧记录。
ALTER TABLE daily_entries
  ADD COLUMN IF NOT EXISTS payload_hash text NOT NULL DEFAULT '';

-- 内容版本号：编辑时做乐观并发检查（旧页面不得静默覆盖新页面）。
ALTER TABLE daily_entries
  ADD COLUMN IF NOT EXISTS entry_version integer NOT NULL DEFAULT 1;

ALTER TABLE daily_entries
  ADD CONSTRAINT daily_entries_version_positive CHECK (entry_version >= 1);

-- 历史行没有 payload_hash，回填为当前原文的 SHA-256，
-- 保证与本次改动之后的规范化算法一致（原始输入即当前正文的同源记录）。
UPDATE daily_entries
SET payload_hash = encode(sha256(convert_to(btrim(raw_input), 'UTF8')), 'hex')
WHERE payload_hash = '';

-- ============================================================
-- P13.8.3 写作进展唯一性
-- ============================================================
-- 同一 owner + 同一活动类型 + 同一目标 + 同一业务日期只允许一条。
-- 用部分唯一索引，只约束有 target_id 的活动（entry_created 的 target 为空，不受限）。
-- 建索引前先去重历史重复行：保留最早一条（按 created_at, id），其余删除。
DELETE FROM habit_activities a
USING habit_activities b
WHERE a.owner_id = b.owner_id
  AND a.activity_type = b.activity_type
  AND a.activity_type = 'writing_progress'
  AND a.target_id IS NOT NULL
  AND b.target_id IS NOT NULL
  AND a.target_id = b.target_id
  AND a.local_date = b.local_date
  AND (a.created_at, a.id) > (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS habit_activities_writing_progress_unique
  ON habit_activities (owner_id, activity_type, target_id, local_date)
  WHERE activity_type = 'writing_progress' AND target_id IS NOT NULL;

-- ============================================================
-- P13.8.4 每周回顾版本与来源追溯
-- ============================================================
-- 来源指纹：来源记录集合 + 内容 Hash 的摘要。指纹不变可复用，变化后才生成新版本。
ALTER TABLE weekly_reviews
  ADD COLUMN IF NOT EXISTS source_fingerprint text NOT NULL DEFAULT '';

-- 每条来源的版本快照：[{ entryId, textHash, localDate }]，用于说明旧版本基于哪个原始版本。
ALTER TABLE weekly_reviews
  ADD COLUMN IF NOT EXISTS source_versions jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 回顾生成配置版本（确定性实现为 p13.4-deterministic-v1，接模型后改为模型+Prompt 版本）。
-- 已存在 prompt_version 列，此处补一个可空的组合标识以避免与旧数据冲突。
ALTER TABLE weekly_reviews
  ADD COLUMN IF NOT EXISTS config_version text NOT NULL DEFAULT 'p13.4-deterministic-v1';

-- 作者反馈：[{ highlightKey, verdict: helpful|inaccurate, note, at }]，不改原始记录。
ALTER TABLE weekly_reviews
  ADD COLUMN IF NOT EXISTS feedback jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 同一周 + 同一版本号唯一，防并发产生同版本两行。
-- 建索引前去重：同 (owner, week_start, version) 只保留最早一行。
DELETE FROM weekly_reviews a
USING weekly_reviews b
WHERE a.owner_id = b.owner_id
  AND a.week_start = b.week_start
  AND a.version = b.version
  AND (a.created_at, a.id) > (b.created_at, b.id);

CREATE UNIQUE INDEX IF NOT EXISTS weekly_reviews_owner_week_version_unique
  ON weekly_reviews (owner_id, week_start, version);

-- 历史回顾列表按周倒序 + 版本倒序取，补索引。
CREATE INDEX IF NOT EXISTS weekly_reviews_owner_week_version_idx
  ON weekly_reviews (owner_id, week_start DESC, version DESC);

-- ============================================================
-- P13.8.5 回顾选题保存幂等
-- ============================================================
-- 每条回顾要点有稳定 highlightKey；保存为选题后写入本表，唯一约束防重复创建。
CREATE TABLE IF NOT EXISTS weekly_review_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  review_id uuid NOT NULL REFERENCES weekly_reviews(id) ON DELETE CASCADE,
  highlight_key text NOT NULL,
  topic_id uuid NOT NULL,
  /** created = 新建选题；merged = 合并到作者已有选题 */
  action text NOT NULL DEFAULT 'created',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT weekly_review_topics_action_check CHECK (action IN ('created','merged')),
  CONSTRAINT weekly_review_topics_unique UNIQUE (owner_id, review_id, highlight_key)
);

CREATE INDEX IF NOT EXISTS weekly_review_topics_owner_topic_idx
  ON weekly_review_topics (owner_id, topic_id);

-- ============================================================
-- P13.8.7 历史浏览与分页
-- ============================================================
-- 列表默认按 (local_date DESC, created_at DESC) 做游标分页，补组合索引减少排序成本。
CREATE INDEX IF NOT EXISTS daily_entries_owner_date_created_idx
  ON daily_entries (owner_id, local_date DESC, created_at DESC);

-- ============================================================
-- P13.8.9 提醒展示确认
-- ============================================================
-- 状态区分：eligible（符合条件，尚未确认渲染）/ shown（前端确认渲染）/ dismissed（用户关闭）/ expired
ALTER TABLE daily_reminder_shows
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'shown';

ALTER TABLE daily_reminder_shows
  ADD COLUMN IF NOT EXISTS shown_at timestamptz;

ALTER TABLE daily_reminder_shows
  ADD COLUMN IF NOT EXISTS dismissed_at timestamptz;

ALTER TABLE daily_reminder_shows
  ADD CONSTRAINT daily_reminder_shows_state_check
  CHECK (state IN ('eligible','shown','dismissed','expired'));

-- 回滚说明（需人工执行，且会丢失本轮新增列数据）：
--   DROP INDEX IF EXISTS habit_activities_writing_progress_unique;
--   DROP INDEX IF EXISTS weekly_reviews_owner_week_version_unique;
--   DROP INDEX IF EXISTS weekly_reviews_owner_week_version_idx;
--   DROP INDEX IF EXISTS daily_entries_owner_date_created_idx;
--   DROP TABLE IF EXISTS weekly_review_topics;
--   ALTER TABLE daily_reminder_shows DROP CONSTRAINT IF EXISTS daily_reminder_shows_state_check;
--   ALTER TABLE daily_reminder_shows DROP COLUMN IF EXISTS state, DROP COLUMN IF EXISTS shown_at, DROP COLUMN IF EXISTS dismissed_at;
--   ALTER TABLE weekly_reviews DROP COLUMN IF EXISTS source_fingerprint, DROP COLUMN IF EXISTS source_versions,
--     DROP COLUMN IF EXISTS config_version, DROP COLUMN IF EXISTS feedback;
--   ALTER TABLE daily_entries DROP CONSTRAINT IF EXISTS daily_entries_version_positive;
--   ALTER TABLE daily_entries DROP COLUMN IF EXISTS payload_hash, DROP COLUMN IF EXISTS entry_version;
