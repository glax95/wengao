-- P8.2 任务终态/心跳 + P8.3 服务端幂等记录 + P8.10 turnId 链路。
-- 全部为可空新增列或新表；旧行保持 NULL，现有查询与写入不变。
ALTER TABLE agent_tasks
  ADD COLUMN IF NOT EXISTS turn_id uuid,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS finished_at timestamptz,
  ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz,
  ADD COLUMN IF NOT EXISTS error_kind text;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE writing_context_snapshots ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE agent_handoffs ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE llm_calls ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE idea_cards ADD COLUMN IF NOT EXISTS turn_id uuid;

CREATE TABLE IF NOT EXISTS idempotency_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  /** chat / ablation-start / retrospective 等逻辑操作名 */
  operation text NOT NULL,
  /** 客户端生成的逻辑操作键；与 owner+operation 组成唯一约束 */
  op_key text NOT NULL,
  /** 请求内容摘要；同 key 不同摘要必须冲突，不复用旧结果 */
  request_hash text NOT NULL,
  /** in_progress | done | failed | cancelled */
  status text NOT NULL DEFAULT 'in_progress',
  task_id uuid,
  /** 原结果摘要（消息 id / task id 引用），不存明文正文或密钥 */
  result_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT idempotency_operations_unique UNIQUE (owner_id, operation, op_key)
);

CREATE INDEX IF NOT EXISTS idempotency_operations_owner_created_idx
  ON idempotency_operations (owner_id, created_at);
CREATE INDEX IF NOT EXISTS agent_tasks_stale_idx
  ON agent_tasks (status, heartbeat_at);
CREATE INDEX IF NOT EXISTS agent_tasks_turn_idx
  ON agent_tasks (turn_id);
