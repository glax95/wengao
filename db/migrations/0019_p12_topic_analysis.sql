-- P12.2 选题打磨与分析运行记录：纯追加，不改 0001–0018 checksum。
-- 每次 AI 分析冻结当次生效规则版本；提案不覆盖 topics.raw_input。

CREATE TABLE IF NOT EXISTS topic_analysis_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  /** topic_evaluation | topic_development | research */
  stage text NOT NULL,
  /** 提案 JSON：含优势/缺口/关键问题/角度/建议 Profile，不含总分。 */
  proposal_json jsonb NOT NULL,
  /** 当次实际生效规则 [{ruleId,version,contentHash,stage}]，冻结不随规则库变化。 */
  applied_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt_version text NOT NULL DEFAULT 'p12.2-default',
  model_name text NOT NULL DEFAULT '',
  turns integer NOT NULL DEFAULT 1,
  /** pending | done | failed；失败保留输入与已保存选题。 */
  status text NOT NULL DEFAULT 'done',
  error_kind text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT topic_analysis_runs_stage_check CHECK (stage IN ('topic_discovery','topic_evaluation','topic_development','research')),
  CONSTRAINT topic_analysis_runs_status_check CHECK (status IN ('pending','running','done','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS topic_analysis_runs_owner_topic_idx ON topic_analysis_runs (owner_id, topic_id);
CREATE INDEX IF NOT EXISTS topic_analysis_runs_owner_created_idx ON topic_analysis_runs (owner_id, created_at DESC);
