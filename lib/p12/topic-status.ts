/**
 * P12.1 选题状态机与去重指纹：纯函数，不读库、不调模型。
 * 需求 §2.1 状态流转应允许合理回退；archived 是独立软删除态，恢复走显式动作。
 */

export const TOPIC_STATUSES = [
  'inbox',
  'developing',
  'selected',
  'in_progress',
  'paused',
  'archived',
] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export const TOPIC_SOURCE_TYPES = [
  'manual_capture',
  'personal_knowledge',
  'knowledge_gap',
  'work_derivative',
  'user_prompted',
  'external_research',
] as const;
export type TopicSourceType = (typeof TOPIC_SOURCE_TYPES)[number];

const STATUS_LABELS: Record<TopicStatus, string> = {
  inbox: '待整理',
  developing: '打磨中',
  selected: '已入选',
  in_progress: '创作中',
  paused: '暂缓',
  archived: '已归档',
};

/** 默认分组顺序：归档默认不进主列表。 */
export const MAIN_LIST_STATUSES: readonly TopicStatus[] = [
  'inbox', 'developing', 'selected', 'in_progress', 'paused',
];

/** 合法后继：允许回退（selected→developing、in_progress→selected/paused），但 archived 只能从任意态进入并显式恢复。 */
const ALLOWED: Record<TopicStatus, readonly TopicStatus[]> = {
  inbox: ['developing', 'selected', 'paused', 'archived'],
  developing: ['inbox', 'selected', 'paused', 'archived'],
  selected: ['developing', 'in_progress', 'paused', 'archived'],
  in_progress: ['selected', 'paused', 'archived'],
  paused: ['inbox', 'developing', 'selected', 'archived'],
  archived: ['inbox', 'developing', 'selected'],
};

/** 判定是否为合法选题状态。 */
export function isTopicStatus(value: string): value is TopicStatus {
  return (TOPIC_STATUSES as readonly string[]).includes(value);
}

/** 判定是否为合法选题来源类型。 */
export function isTopicSourceType(value: string): value is TopicSourceType {
  return (TOPIC_SOURCE_TYPES as readonly string[]).includes(value);
}

/** 取状态中文名，未知值原样返回便于审计。 */
export function topicStatusLabel(status: string): string {
  return isTopicStatus(status) ? STATUS_LABELS[status] : status;
}

/** 判定状态流转是否合法：允许回退与归档恢复，禁止跳级进创作中。 */
export function canTransitionTopic(from: string, to: string): boolean {
  if (!isTopicStatus(from) || !isTopicStatus(to)) return false;
  if (from === to) return true;
  return ALLOWED[from].includes(to);
}

/**
 * 轻量去重指纹：小写、去标点与空白后取前 120 字，用于「可能重复」提示。
 * 不做语义判断、不自动删除；真正的重复确认永远交给作者。
 */
export function topicDedupeHash(rawInput: string): string {
  const normalized = rawInput
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .slice(0, 120);
  // FNV-1a 32 位，纯确定性、无依赖；仅作候选提示，不用于安全用途。
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return normalized.length === 0 ? '' : hash.toString(16).padStart(8, '0');
}

/** 仅作者显式确认过的字段才能进入确认列表；重复确认不产生重复项。 */
export function confirmedFields(next: string[], field: string): string[] {
  return next.includes(field) ? next : [...next, field];
}
