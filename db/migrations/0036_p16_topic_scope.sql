-- P16 §5.2#3：Topic 是 owner 级实体，原本没有项目归属。
-- 本迁移只加可空派生归属：NULL=历史 Topic 尚未归属到采访项目；非空后跨项目一律拒绝。
-- 纯追加，不改已锁定迁移；旧数据保持可用，回滚只需删除本列。
ALTER TABLE topics
  ADD COLUMN IF NOT EXISTS scope_project_id uuid;
CREATE INDEX IF NOT EXISTS topics_owner_scope_project_idx
  ON topics (owner_id, scope_project_id);
-- 回滚：
--   DROP INDEX IF EXISTS topics_owner_scope_project_idx;
--   ALTER TABLE topics DROP COLUMN IF EXISTS scope_project_id;
