/**
 * P10.3 作者可控表达偏好（纯函数）。
 *
 * 观察统计（observed）与系统建议（suggested）不进起草 Prompt；只有作者主动确认的
 * preferred 且 enabled 才注入。反馈行为不自动固化成偏好。
 *
 * P11.4b：偏好按 全局/形态/目的/渠道/单一输出 分层生效，同一维度冲突时按具体性优先
 * （单一输出 > 渠道 > 目的 > 形态 > 项目 > 全局），并且只认 status=preferred。
 */

import { scopeLabel, scopeMatches, scopeSpecificity, type PreferenceTarget } from '@/lib/p11/preference-scope';

export const PREFERENCE_DIMENSIONS = [
  'sentence-length', 'tone', 'evidence-style', 'structure', 'opening',
] as const;
export type PreferenceDimension = (typeof PREFERENCE_DIMENSIONS)[number];

export const DIMENSION_LABELS: Record<PreferenceDimension, string> = {
  'sentence-length': '句子长度',
  tone: '叙述口吻',
  'evidence-style': '论据用法',
  structure: '段落结构',
  opening: '开头方式',
};

export type PreferenceMode = 'observed' | 'preferred' | 'suggested';

/** 作者可管理状态：preferred=启用；disabled=停用；archived=归档（都不进 Prompt）。 */
export const PREFERENCE_STATUSES = ['preferred', 'disabled', 'archived'] as const;
export type PreferenceStatus = (typeof PREFERENCE_STATUSES)[number];

export type PreferenceSource = {
  id?: string;
  dimension: string;
  mode: string;
  enabled: boolean;
  value: Record<string, unknown>;
  scopeProjectId: string | null;
  /** P11.4a 多维作用域；旧行全空=全局 */
  scopeForm?: string | null;
  scopePurpose?: string | null;
  scopeChannelFamily?: string | null;
  scopeOutputId?: string | null;
  /** 旧行可能没有 status：缺省按 preferred 处理，保持向后兼容 */
  status?: string | null;
};

export type DraftPreference = {
  dimension: string;
  label: string;
  text: string;
  mode: 'preferred';
  /** 人话作用域，让作者看得出这条偏好适用于哪里 */
  scope: string;
};

function preferenceText(value: Record<string, unknown>): string {
  const raw = value.text ?? value.description ?? value.instruction;
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 300);
}

/** 只有作者启用且状态为 preferred 的偏好才参与注入；停用/归档一律不注入。 */
function isActive(p: PreferenceSource): boolean {
  if (!p.enabled) return false;
  if (p.mode !== 'preferred') return false;
  if (p.status === null || p.status === undefined) return true;
  return p.status === 'preferred';
}

/**
 * 只返回当前写作目标可用的、作者已确认的表达偏好；观察与建议不冒充作者确认。
 * 同一维度出现多条时按具体性优先，只保留最具体的一条，避免 Prompt 里自相矛盾。
 */
export function expressionForDraft(
  prefs: PreferenceSource[],
  projectId: string,
  target?: Omit<PreferenceTarget, 'projectId'>,
): DraftPreference[] {
  const scope: PreferenceTarget = { projectId, ...target };
  const picked = new Map<string, { pref: PreferenceSource; score: number }>();
  for (const p of prefs) {
    if (!isActive(p)) continue;
    if (!(PREFERENCE_DIMENSIONS as readonly string[]).includes(p.dimension)) continue;
    const text = preferenceText(p.value);
    if (text.length === 0) continue;
    const prefScope = {
      projectId: p.scopeProjectId,
      scopeForm: p.scopeForm ?? null,
      scopePurpose: p.scopePurpose ?? null,
      scopeChannelFamily: p.scopeChannelFamily ?? null,
      scopeOutputId: p.scopeOutputId ?? null,
    };
    if (!scopeMatches(prefScope, scope)) continue;
    const score = scopeSpecificity(prefScope);
    const current = picked.get(p.dimension);
    if (!current || score > current.score) picked.set(p.dimension, { pref: p, score });
  }
  return [...picked.values()]
    .sort((a, b) => b.score - a.score)
    .map(({ pref }) => ({
      dimension: pref.dimension,
      label: DIMENSION_LABELS[pref.dimension as PreferenceDimension],
      text: preferenceText(pref.value),
      mode: 'preferred' as const,
      scope: scopeLabel({
        projectId: pref.scopeProjectId,
        scopeForm: pref.scopeForm ?? null,
        scopePurpose: pref.scopePurpose ?? null,
        scopeChannelFamily: pref.scopeChannelFamily ?? null,
        scopeOutputId: pref.scopeOutputId ?? null,
      }),
    }));
}

/** 渲染成起草任务说明中的人话段落，明确这是作者偏好，不是普遍写作规律。 */
export function renderDraftPreferences(prefs: DraftPreference[]): string {
  if (prefs.length === 0) return '';
  return [
    '作者主动确认的表达偏好（仅适用于这位作者，不代表普遍写作规律）：',
    ...prefs.map((p, i) => `  ${i + 1}. ${p.label}［${p.scope}］：${p.text}`),
  ].join('\n');
}

/** 反馈只记录行为，不自动转成偏好；作者必须显式确认才会写入 style_preferences。 */
export function feedbackCanBecomePreference(): false {
  return false;
}
