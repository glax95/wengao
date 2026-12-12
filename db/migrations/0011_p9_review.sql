-- P9.5 批判编辑：审查意见（句段定位 + 分类 + 作者处置），与确定性门禁结果分开存。
-- 纯追加迁移；旧库无此表。回滚：DROP TABLE review_comments。
CREATE TABLE IF NOT EXISTS review_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  project_id uuid NOT NULL,
  chapter_id uuid,
  /** 意见定位：字符 offset + length + 原文摘句；至少 quote 非空 */
  segment_offset integer,
  segment_length integer,
  quote text NOT NULL DEFAULT '',
  /** fact=事实错误 / evidence=证据不足 / logic=逻辑 / expression=表达 / preference=作者风格偏好 */
  category text NOT NULL,
  /** rule=确定性门禁 / ai=模型审查（两者分开保存，不混为一谈） */
  source text NOT NULL,
  /** 意见正文，不给总分、不替作者签字 */
  text text NOT NULL,
  /** pending | accepted | rejected | deferred */
  decision text NOT NULL DEFAULT 'pending',
  /** 作者拒绝原因（保留，避免无意义重复） */
  reject_reason text NOT NULL DEFAULT '',
  turn_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS review_comments_owner_project_idx ON review_comments (owner_id, project_id);
CREATE INDEX IF NOT EXISTS review_comments_chapter_idx ON review_comments (project_id, chapter_id);
CREATE INDEX IF NOT EXISTS review_comments_decision_idx ON review_comments (project_id, decision);
