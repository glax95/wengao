-- P9.3 可评估混合检索：知识源分块与同步状态。
-- 纯追加：只建新表/新索引/新增列，全部 IF NOT EXISTS，不回填、不改历史行。
-- 回滚：DROP TABLE IF EXISTS knowledge_chunks;
--       ALTER TABLE knowledge_sources
--         DROP COLUMN IF EXISTS sync_status,
--         DROP COLUMN IF EXISTS sync_error,
--         DROP COLUMN IF EXISTS last_synced_at,
--         DROP COLUMN IF EXISTS source_time;

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  project_id uuid,
  chunk_index integer NOT NULL,
  content text NOT NULL,
  content_hash text NOT NULL,
  token_count integer NOT NULL DEFAULT 0,
  source_time timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS knowledge_chunks_source_chunk_unique
  ON knowledge_chunks (source_id, chunk_index);
CREATE INDEX IF NOT EXISTS knowledge_chunks_owner_idx ON knowledge_chunks (owner_id);
CREATE INDEX IF NOT EXISTS knowledge_chunks_project_idx ON knowledge_chunks (project_id);

-- registered | synced | failed | needs_auth；没有真实抓取就只能停在 registered。
ALTER TABLE knowledge_sources
  ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'registered',
  ADD COLUMN IF NOT EXISTS sync_error text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz,
  ADD COLUMN IF NOT EXISTS source_time timestamptz;
