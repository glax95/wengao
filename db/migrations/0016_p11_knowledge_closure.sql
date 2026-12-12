-- P11.4a 思想关系产品闭环：纯追加迁移，不改 0001–0015，不改历史 checksum。
-- 0016 一次建齐后续阶段列；旧行只靠默认值兼容，不回填、不删数据。

-- 关系端点：一条边两端都可落到思想卡/知识源/知识块/消息/输出块，并保留定位。
CREATE TABLE IF NOT EXISTS relation_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  relation_id uuid NOT NULL,
  side text NOT NULL,
  target_kind text NOT NULL,
  target_id uuid NOT NULL,
  target_project_id uuid,
  source_ref text NOT NULL DEFAULT '',
  version_id uuid,
  content_hash text NOT NULL DEFAULT '',
  "offset" integer,
  "length" integer,
  snapshot_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT relation_endpoints_side_check CHECK (side IN ('from', 'to')),
  CONSTRAINT relation_endpoints_target_kind_check
    CHECK (target_kind IN ('idea_card', 'knowledge_source', 'knowledge_chunk', 'message', 'output_block'))
);
CREATE UNIQUE INDEX IF NOT EXISTS relation_endpoints_relation_side_unique
  ON relation_endpoints (relation_id, side);
CREATE INDEX IF NOT EXISTS relation_endpoints_owner_target_idx
  ON relation_endpoints (owner_id, target_kind, target_id);
CREATE INDEX IF NOT EXISTS relation_endpoints_owner_relation_idx
  ON relation_endpoints (owner_id, relation_id);
CREATE INDEX IF NOT EXISTS relation_endpoints_target_project_idx
  ON relation_endpoints (owner_id, target_project_id);

-- 确认凭据事件：只认真实消息/作者操作/导入记录，伪造 id 与跨归属一律不可用。
CREATE TABLE IF NOT EXISTS confirmation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid,
  event_type text NOT NULL,
  source_ref text NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  payload_hash text NOT NULL DEFAULT '',
  CONSTRAINT confirmation_events_type_check CHECK (event_type IN ('message', 'action', 'import'))
);
CREATE INDEX IF NOT EXISTS confirmation_events_owner_project_idx
  ON confirmation_events (owner_id, project_id);
CREATE INDEX IF NOT EXISTS confirmation_events_source_ref_idx
  ON confirmation_events (owner_id, source_ref);

-- 语义/端点/来源项目：旧行 relation_semantic 落 general，保持 P10 行为。
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS relation_semantic text NOT NULL DEFAULT 'general';
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS from_endpoint_id uuid;
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS to_endpoint_id uuid;
ALTER TABLE idea_relations ADD COLUMN IF NOT EXISTS origin_project_id uuid;
CREATE INDEX IF NOT EXISTS idea_relations_semantic_idx ON idea_relations (owner_id, relation_semantic);
CREATE INDEX IF NOT EXISTS idea_relations_origin_project_idx ON idea_relations (owner_id, origin_project_id);

-- 提取建议的来源定位：全部 nullable，旧行表示来源待核验。
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS source_version_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS "offset" integer;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS "length" integer;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS dedupe_hash text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS output_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS block_id uuid;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS source_kind text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS generation_source text;
ALTER TABLE asset_extraction_suggestions ADD COLUMN IF NOT EXISTS generation_snapshot_id uuid;
CREATE INDEX IF NOT EXISTS asset_extraction_dedupe_hash_idx
  ON asset_extraction_suggestions (owner_id, dedupe_hash);

-- 偏好扩展作用域与来源：旧 unique 索引不支持多作用域，替换为 COALESCE 版本；旧行不动。
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_form text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_purpose text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_channel_family text;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS scope_output_id uuid;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'preferred';
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS source_event_id uuid;
ALTER TABLE style_preferences ADD COLUMN IF NOT EXISTS verified_at timestamptz;
DROP INDEX IF EXISTS style_preferences_owner_dimension_scope_unique;
CREATE UNIQUE INDEX IF NOT EXISTS style_preferences_owner_dimension_scope_v2_unique
  ON style_preferences (
    owner_id,
    dimension,
    COALESCE(scope_project_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(scope_form, ''),
    COALESCE(scope_purpose, ''),
    COALESCE(scope_channel_family, ''),
    COALESCE(scope_output_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- 任何新关系都必须有两端端点：资产包导入等直接 SQL 写入也自动补齐默认思想卡端点。
CREATE OR REPLACE FUNCTION p11_relation_default_endpoints() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  from_card record;
  to_card record;
BEGIN
  SELECT id, project_id, source_ref, content INTO from_card
    FROM idea_cards WHERE id = NEW.from_idea_id;
  SELECT id, project_id, source_ref, content INTO to_card
    FROM idea_cards WHERE id = NEW.to_idea_id;
  INSERT INTO relation_endpoints (
    owner_id, project_id, relation_id, side, target_kind, target_id,
    target_project_id, source_ref, content_hash, "offset", "length", snapshot_text
  ) VALUES
    (NEW.owner_id, NEW.project_id, NEW.id, 'from', 'idea_card', NEW.from_idea_id,
      COALESCE(from_card.project_id, NEW.project_id), COALESCE(from_card.source_ref, ''), '',
      NULL, NULL, LEFT(COALESCE(from_card.content, ''), 280)),
    (NEW.owner_id, NEW.project_id, NEW.id, 'to', 'idea_card', NEW.to_idea_id,
      COALESCE(to_card.project_id, NEW.project_id), COALESCE(to_card.source_ref, ''), '',
      NULL, NULL, LEFT(COALESCE(to_card.content, ''), 280));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS idea_relations_default_endpoints ON idea_relations;
CREATE TRIGGER idea_relations_default_endpoints
  AFTER INSERT ON idea_relations
  FOR EACH ROW EXECUTE FUNCTION p11_relation_default_endpoints();
