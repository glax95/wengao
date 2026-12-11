-- P8.4 项目归档/删除与 P8.5 章节版本历史。
-- 全部为可空新增列或新表；旧行保持 NULL / content_version=1，不回填不重建。
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

ALTER TABLE chapters
  ADD COLUMN IF NOT EXISTS content_version integer NOT NULL DEFAULT 1;

-- 章节正文版本历史：append-only，每次内容变更写一行，删除项目时随项目清理。
CREATE TABLE IF NOT EXISTS chapter_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  chapter_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  content_version integer NOT NULL,
  title text NOT NULL DEFAULT '',
  claim text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  gap text NOT NULL DEFAULT '',
  /** save | draft-adopt | restore | outline-apply */
  change_kind text NOT NULL DEFAULT 'save',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chapter_versions_chapter_idx
  ON chapter_versions (chapter_id, content_version);
CREATE INDEX IF NOT EXISTS chapter_versions_project_idx
  ON chapter_versions (project_id);
CREATE UNIQUE INDEX IF NOT EXISTS chapter_versions_chapter_version_unique
  ON chapter_versions (chapter_id, content_version);

-- 删除审计：只保留最小元数据，不含正文/密钥/Prompt。
CREATE TABLE IF NOT EXISTS project_deletion_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  action text NOT NULL,
  reason text NOT NULL DEFAULT '',
  /** 各表删除行数摘要，不含任何业务正文 */
  table_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS project_deletion_events_owner_idx
  ON project_deletion_events (owner_id, created_at);
