-- P7 连续思想写作：思想对象三列 + 大纲提议表。
-- 纯追加，全部 IF NOT EXISTS；旧卡无需回填，object_type 为 NULL 即「未标类别」，读取时不按 tag 猜测。
-- 不新增 origin 列——来源身份直接扩展 source 取值为第五种 confirmed。

ALTER TABLE idea_cards ADD COLUMN IF NOT EXISTS object_type text;
ALTER TABLE idea_cards ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending';
ALTER TABLE idea_cards ADD COLUMN IF NOT EXISTS confirmed_ref text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS outline_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapters jsonb NOT NULL DEFAULT '[]'::jsonb,
  framework_name text NOT NULL DEFAULT '',
  framework_parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outline_proposals_project_idx ON outline_proposals (project_id);
CREATE INDEX IF NOT EXISTS outline_proposals_owner_idx ON outline_proposals (owner_id);
