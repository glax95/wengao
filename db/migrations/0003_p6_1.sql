-- P6.1：消融实验可选关联一件作品，传播维度只读该作品的真实指标。
-- 纯追加一个可空列：旧实验保持可用，旧数据不回填；不新增表、不改旧列。
ALTER TABLE ablation_experiments ADD COLUMN IF NOT EXISTS work_id uuid;
