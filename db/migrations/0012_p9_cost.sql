-- P9.6：角色成本治理。纯追加，兼容旧行（角色为空、估算 token 为 0）。
-- 不记录金额：没有可信价格表时，只记 token 估算与供应商/模型标识，避免编造费用。
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS agent_role text;
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS prompt_version text;
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS token_estimate integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS llm_calls_role_idx ON llm_calls (owner_id, agent_role, created_at);
