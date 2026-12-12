import type { DraftTaskSpec } from '@/lib/agent/draft-spec';
import type { SnapshotRule, SnapshotTool } from '@/lib/p11/profile';

/**
 * P11.2 兼容层：把快照的 rules_json/tools_json 转成向后兼容的附加字段。
 * 纯函数，不改 lib/agent/draft-spec.ts，不改 DraftTaskSpec 原有 14 个字段；
 * 旧起草器仍能只读原字段，新消费者可读 p11Rules/p11Tools/p11Conflicts。
 */

export type CompatRule = {
  id: string;
  version: string;
  strength: 'hard' | 'soft';
  reason: string;
};

export type CompatTool = { id: string; version: string; reason: string };

export type DraftSpecCompat = {
  /** 本次加载的真实规则条数（来自快照，不写死） */
  p11Rules: CompatRule[];
  /** 本次选用的工具 id + version + 选择原因 */
  p11Tools: CompatTool[];
  /** 无法自动消解的冲突说明 */
  p11Conflicts: string[];
  /** 本次冻结的工作流与输出 Schema 版本 */
  p11WorkflowVersion: string;
  p11OutputSchemaVersion: string;
};

/** 从快照字段构造兼容附加结构；输入缺失时一律空，保持旧行为。 */
export function buildDraftSpecCompat(input: {
  rules?: SnapshotRule[];
  tools?: SnapshotTool[];
  conflicts?: string[];
  workflowVersion?: string;
  outputSchemaVersion?: string;
}): DraftSpecCompat {
  return {
    p11Rules: (input.rules ?? []).map((r) => ({
      id: r.id,
      version: r.version,
      strength: r.strength,
      reason: r.reason ?? '',
    })),
    p11Tools: (input.tools ?? []).map((t) => ({
      id: t.id,
      version: t.version,
      reason: t.reason ?? '',
    })),
    p11Conflicts: [...(input.conflicts ?? [])],
    p11WorkflowVersion: input.workflowVersion ?? '',
    p11OutputSchemaVersion: input.outputSchemaVersion ?? '',
  };
}

/** 把兼容字段附加到原 DraftTaskSpec 的副本上；原对象不被改写。 */
export function withDraftSpecCompat(
  spec: DraftTaskSpec,
  compat: DraftSpecCompat,
): DraftTaskSpec & DraftSpecCompat {
  return { ...spec, ...compat };
}
