-- P12.4 修正：一个写作任务只能有一个主选题；一个选题可派生多个任务。
-- 0018 初版把唯一约束建在 topic_id 上，导致一题多作第二个任务冲突；本迁移替换索引。
-- 纯追加，不改 0018 文件与历史 checksum。

DROP INDEX IF EXISTS topic_task_links_one_primary;
CREATE UNIQUE INDEX IF NOT EXISTS topic_task_links_one_primary
  ON topic_task_links (output_id) WHERE is_primary;
