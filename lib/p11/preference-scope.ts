/**
 * P11.4b 作者偏好的作用域解析（纯函数）。
 *
 * 偏好可挂在六个层级上：单一输出 > 渠道族 > 写作目的 > 内容形态 > 项目 > 全局。
 * 越具体的层级优先级越高；同一层级内按更新时间取新。纯函数，不读库、不调模型。
 */

import {
  CHANNEL_FAMILIES,
  CONTENT_FORMS,
  PURPOSES,
  isChannelFamily,
  isContentForm,
  isWritingPurpose,
} from '@/lib/p11/taxonomy';

export const PREFERENCE_SCOPE_LEVELS = ['output', 'channel', 'purpose', 'form', 'project', 'global'] as const;
export type PreferenceScopeLevel = (typeof PREFERENCE_SCOPE_LEVELS)[number];

export const SCOPE_LEVEL_LABELS: Record<PreferenceScopeLevel, string> = {
  output: '单一输出',
  channel: '渠道族',
  purpose: '写作目的',
  form: '内容形态',
  project: '这个项目',
  global: '全局',
};

/** 权重决定具体性：单一输出最具体，全局最泛。 */
const SCOPE_WEIGHTS: Record<PreferenceScopeLevel, number> = {
  output: 32,
  channel: 16,
  purpose: 8,
  form: 4,
  project: 2,
  global: 0,
};

export type PreferenceScope = {
  projectId?: string | null | undefined;
  scopeForm?: string | null | undefined;
  scopePurpose?: string | null | undefined;
  scopeChannelFamily?: string | null | undefined;
  scopeOutputId?: string | null | undefined;
};

/** 当前写作目标：用来判定一条偏好是否适用。 */
export type PreferenceTarget = {
  projectId?: string | null | undefined;
  outputId?: string | null | undefined;
  form?: string | null | undefined;
  purpose?: string | null | undefined;
  channelFamily?: string | null | undefined;
};

/** 该偏好实际命中的最具体层级；scopeOutputId 优先于其他维度。 */
export function scopeLevel(scope: PreferenceScope): PreferenceScopeLevel {
  if (scope.scopeOutputId) return 'output';
  if (scope.scopeChannelFamily) return 'channel';
  if (scope.scopePurpose) return 'purpose';
  if (scope.scopeForm) return 'form';
  if (scope.projectId) return 'project';
  return 'global';
}

/** 具体性分数：多维度叠加时取加权和，冲突时分数高者优先。 */
export function scopeSpecificity(scope: PreferenceScope): number {
  return (
    (scope.scopeOutputId ? SCOPE_WEIGHTS.output : 0)
    + (scope.scopeChannelFamily ? SCOPE_WEIGHTS.channel : 0)
    + (scope.scopePurpose ? SCOPE_WEIGHTS.purpose : 0)
    + (scope.scopeForm ? SCOPE_WEIGHTS.form : 0)
    + (scope.projectId ? SCOPE_WEIGHTS.project : 0)
  );
}

/** 人话描述作用域，写进 Prompt 时必须让作者看出适用范围。 */
export function scopeLabel(scope: PreferenceScope): string {
  const parts: string[] = [];
  if (scope.scopeOutputId) parts.push(`此输出（${scope.scopeOutputId.slice(0, 8)}）`);
  if (scope.scopeChannelFamily) {
    const label = CHANNEL_FAMILIES.find((c) => c.id === scope.scopeChannelFamily)?.label;
    parts.push(`渠道：${label ?? scope.scopeChannelFamily}`);
  }
  if (scope.scopePurpose) {
    const label = PURPOSES.find((p) => p.id === scope.scopePurpose)?.label;
    parts.push(`目的：${label ?? scope.scopePurpose}`);
  }
  if (scope.scopeForm) {
    const label = CONTENT_FORMS.find((f) => f.id === scope.scopeForm)?.label;
    parts.push(`形态：${label ?? scope.scopeForm}`);
  }
  if (scope.projectId) parts.push('仅这个项目');
  if (parts.length === 0) parts.push('全局');
  return parts.join('｜');
}

/**
 * 作用域是否适用于当前目标：所有已声明的维度都必须对上；
 * 某个维度声明了但目标没有（例如偏好限定单一输出、当前还在项目级）就不适用，绝不降级套用。
 */
export function scopeMatches(scope: PreferenceScope, target: PreferenceTarget): boolean {
  if (scope.scopeOutputId) {
    if (!target.outputId || target.outputId !== scope.scopeOutputId) return false;
  }
  if (scope.scopeChannelFamily) {
    if (!target.channelFamily || target.channelFamily !== scope.scopeChannelFamily) return false;
  }
  if (scope.scopePurpose) {
    if (!target.purpose || target.purpose !== scope.scopePurpose) return false;
  }
  if (scope.scopeForm) {
    if (!target.form || target.form !== scope.scopeForm) return false;
  }
  if (scope.projectId) {
    if (!target.projectId || target.projectId !== scope.projectId) return false;
  }
  return true;
}

/** 适用范围校验：未知的形态/目的/渠道族一律拒绝落库，避免脏 scope 静默失效。 */
export function scopeValidationError(scope: PreferenceScope): string | null {
  if (scope.scopeForm && !isContentForm(scope.scopeForm)) return '内容形态不在可选范围';
  if (scope.scopePurpose && !isWritingPurpose(scope.scopePurpose)) return '写作目的不在可选范围';
  if (scope.scopeChannelFamily && !isChannelFamily(scope.scopeChannelFamily)) return '渠道族不在可选范围';
  return null;
}

/** 按具体性降序排序（同分保持原顺序），供「冲突按具体性优先」使用。 */
export function orderBySpecificity<T extends { scope: PreferenceScope }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index, score: scopeSpecificity(item.scope) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}
