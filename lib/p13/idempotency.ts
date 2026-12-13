/**
 * P13.8.2 保存请求的内容指纹（纯函数，无 IO）。
 *
 * 为什么需要它：requestKey 只标识「一次逻辑保存操作」，不能说明这次提交的内容是什么。
 * 网络重试会复用同一个 key（正确），但用户改了正文后复用旧 key（也常见）必须被识别出来，
 * 否则服务端会返回旧记录、客户端误判保存成功，新内容被静默丢弃。
 */
import { createHash } from 'node:crypto';

/** 正文规范化：只裁首尾空白，不动中间字符、不折叠换行——原文必须原样保存。 */
export function normalizeEntryText(text: string): string {
  return text.trim();
}

export type EntryPayload = {
  rawInput: string;
  entryType: string;
  localDate: string;
};

/**
 * 计算内容 Hash。参与计算的字段必须与实际落库语义一致：
 * 正文（规范化后）+ 记录类型 + 目标日期。
 * 刻意不含 requestKey、timezone——它们不是内容，改变它们不应视为内容冲突。
 */
export function payloadHashOf(payload: EntryPayload): string {
  const canonical = [
    normalizeEntryText(payload.rawInput),
    payload.entryType,
    payload.localDate,
  ].join('\u0000');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** 单条来源记录的内容 Hash，供周回顾来源指纹与旧版本溯源使用。 */
export function entryTextHashOf(text: string): string {
  return createHash('sha256').update(normalizeEntryText(text), 'utf8').digest('hex');
}

/**
 * 周回顾来源指纹：来源 ID + 内容 Hash 排序后取摘要。
 * 同一批来源、同样的内容 → 指纹相同（可复用）；
 * 有任何来源新增/删除/正文变化 → 指纹不同（生成新版本）。
 */
export function sourceFingerprintOf(items: Array<{ id: string; textHash: string }>): string {
  const canonical = [...items]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((i) => `${i.id}:${i.textHash}`)
    .join('|');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
