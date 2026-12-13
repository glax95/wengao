-- P13.8.6 追加修正：关系语义列。
-- 0025 已经应用并被 checksum 锁定，按迁移纪律不改写旧文件，用本迁移补充。

-- 不再对所有关系都用泛化的 related；区分来源、发展为选题、被作品引用。
ALTER TABLE daily_entry_relations
  ADD COLUMN IF NOT EXISTS semantic text NOT NULL DEFAULT 'related';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_entry_relations_semantic_check'
  ) THEN
    ALTER TABLE daily_entry_relations
      ADD CONSTRAINT daily_entry_relations_semantic_check
      CHECK (semantic IN ('source_of','developed_into','cited_by','related'));
  END IF;
END $$;

-- 回滚：
--   ALTER TABLE daily_entry_relations DROP CONSTRAINT IF EXISTS daily_entry_relations_semantic_check;
--   ALTER TABLE daily_entry_relations DROP COLUMN IF EXISTS semantic;
