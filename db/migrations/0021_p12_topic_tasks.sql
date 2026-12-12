-- P12.4 选题派生写作任务：只加可空主选题指针，任务配置仍完全复用 P11。
-- 纯追加，不改 0001–0020 checksum；旧 writing_outputs 行该列保持 NULL。

ALTER TABLE writing_outputs ADD COLUMN IF NOT EXISTS primary_topic_id uuid;
CREATE INDEX IF NOT EXISTS writing_outputs_owner_topic_idx
  ON writing_outputs (owner_id, primary_topic_id) WHERE primary_topic_id IS NOT NULL;
