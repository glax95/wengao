/**
 * P10.3 作者可控表达偏好（纯函数）。
 *
 * 观察统计（observed）与系统建议（suggested）不进起草 Prompt；只有作者主动确认的
 * preferred 且 enabled 才注入。项目级偏好只在对应项目生效。反馈行为不自动固化成偏好。
 */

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

export type PreferenceSource = {
  id?: string;
  dimension: string;
  mode: string;
  enabled: boolean;
  value: Record<string, unknown>;
  scopeProjectId: string | null;
};

export type DraftPreference = {
  dimension: string;
  label: string;
  text: string;
  mode: 'preferred';
};

function preferenceText(value: Record<string, unknown>): string {
  const raw = value.text ?? value.description ?? value.instruction;
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, 300);
}

/** 只返回当前项目可用的、作者已确认的表达偏好；观察与建议不冒充作者确认。 */
export function expressionForDraft(prefs: PreferenceSource[], projectId: string): DraftPreference[] {
  return prefs
    .filter((p) => p.enabled && p.mode === 'preferred')
    .filter((p) => p.scopeProjectId === null || p.scopeProjectId === projectId)
    .filter((p) => (PREFERENCE_DIMENSIONS as readonly string[]).includes(p.dimension))
    .map((p) => ({
      dimension: p.dimension,
      label: DIMENSION_LABELS[p.dimension as PreferenceDimension],
      text: preferenceText(p.value),
      mode: 'preferred' as const,
    }))
    .filter((p) => p.text.length > 0);
}

/** 渲染成起草任务说明中的人话段落，明确这是作者偏好，不是普遍写作规律。 */
export function renderDraftPreferences(prefs: DraftPreference[]): string {
  if (prefs.length === 0) return '';
  return [
    '作者主动确认的表达偏好（仅适用于这位作者，不代表普遍写作规律）：',
    ...prefs.map((p, i) => `  ${i + 1}. ${p.label}：${p.text}`),
  ].join('\n');
}

/** 反馈只记录行为，不自动转成偏好；作者必须显式确认才会写入 style_preferences。 */
export function feedbackCanBecomePreference(): false {
  return false;
}
