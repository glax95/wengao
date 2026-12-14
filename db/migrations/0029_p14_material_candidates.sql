-- P14.5 采访回答的素材候选（纯追加）。
-- 候选不是思想资产；作者确认后才转成 idea_cards 的 confirmed 卡。
-- 每条候选保留来源 message / question / session / offset / 提取版本，原始回答不改。

CREATE TABLE IF NOT EXISTS interview_material_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  session_id uuid,
  question_id uuid,
  source_message_id uuid NOT NULL,
  quote text NOT NULL,
  source_offset integer NOT NULL DEFAULT 0,
  content text NOT NULL,
  object_type text NOT NULL DEFAULT 'claim',
  /** pending | confirmed | rejected */
  status text NOT NULL DEFAULT 'pending',
  extraction_version text NOT NULL DEFAULT 'p14.5-deterministic-v1',
  model_name text NOT NULL DEFAULT '',
  prompt_version text NOT NULL DEFAULT '',
  idea_card_id uuid,
  /** 用户纠正时指向被修正的思想卡，旧卡保留 */
  supersedes_card_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT interview_material_candidates_status_check CHECK (status IN ('pending','confirmed','rejected')),
  CONSTRAINT interview_material_candidates_object_check CHECK (object_type IN ('claim','experience','evidence','counter','fact','preference')),
  CONSTRAINT interview_material_candidates_dedupe_unique UNIQUE (owner_id, source_message_id, quote)
);

CREATE INDEX IF NOT EXISTS interview_material_candidates_session_idx
  ON interview_material_candidates (owner_id, session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS interview_material_candidates_owner_status_idx
  ON interview_material_candidates (owner_id, project_id, status, created_at DESC);

-- 回滚（派生候选，原始消息/已确认资产不受影响）：
--   DROP TABLE IF EXISTS interview_material_candidates;
