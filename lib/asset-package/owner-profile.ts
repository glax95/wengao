import 'server-only';
import { createHash } from 'node:crypto';
import { encodeZip, decodeZip, type ZipEntry } from './zip';

/**
 * P11.6 作者个人资料包（owner 级资产，独立入口，不夹带任何项目）。
 *
 * 只包含四类数据：
 * - 全局表达偏好（style_preferences 中 scope_project_id / scope_output_id 均为空的行）；
 * - 作者级思想关系（idea_relations，project_id 只是创建场景，不因而变成项目资产）；
 * - 关系端点（relation_endpoints，含两端类型/摘要/确认态）；
 * - 确认事件引用（confirmation_events 的审计引用，仅作凭据线索，不重建事件）。
 *
 * 明确不夹带：LLM Key / 任何 credential / cookie / session / 备份密钥。
 * 解析时对疑似密钥明文一律拒绝，且不会把任何字段拼进错误信息。
 */

export const OWNER_PROFILE_FORMAT = 'wengao-owner-profile-v1';
export const OWNER_PROFILE_VERSION = 1;
const MANIFEST = 'manifest.json';

export const OWNER_PROFILE_SECTIONS = [
  'profile_meta',
  'style_preferences',
  'idea_relations',
  'relation_endpoints',
  'confirmation_event_refs',
] as const;

type Row = Record<string, unknown>;

export type OwnerProfilePayload = {
  preferences: Row[];
  relations: Row[];
  endpoints: Row[];
  confirmationRefs: Row[];
  /** 导出时的作者标识指纹（不写 id 明文，便于跨账号比对来源） */
  ownerFingerprint: string;
};

export type OwnerProfileProtection = {
  credentialFree: true;
  projectScopedExcluded: true;
  confirmationEventsAreReferencesOnly: true;
};

export type OwnerProfileBuildResult = {
  archive: Buffer;
  summary: OwnerProfileSummary;
  protection: OwnerProfileProtection;
};

export type OwnerProfileSummary = {
  format: string;
  version: number;
  exportedAt: string;
  preferenceCount: number;
  relationCount: number;
  endpointCount: number;
  confirmationRefCount: number;
  dimensions: string[];
  relationTypes: string[];
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function stripOwner<T extends { ownerId?: unknown }>(row: T): Omit<T, 'ownerId'> {
  const { ownerId: _ignored, ...rest } = row;
  void _ignored;
  return rest;
}

/** 指纹只用于比对来源，不可逆推作者 id。 */
export function ownerFingerprint(ownerId: string): string {
  return sha256(`wengao-owner:${ownerId}`).slice(0, 16);
}

/** 疑似密钥/凭证的硬拦截；命中即拒绝，错误信息不回显内容。 */
const CREDENTIAL_PATTERN =
  /sk-[A-Za-z0-9]{12,}|BEGIN [A-Z ]*PRIVATE KEY|SESSION_SECRET|APP_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY|"api_?key"\s*:|"credential"\s*:|"cookie"\s*:|"authorization"\s*:/i;

export function containsCredential(text: string): boolean {
  return CREDENTIAL_PATTERN.test(text);
}

/**
 * 组装个人资料包：把已按 owner 过滤好的行打包成 ZIP。
 * 调用方必须保证传入的偏好都是全局作用域——这里再做一次兜底，带项目作用域的行直接剔除。
 */
export function buildOwnerProfilePackage(payload: OwnerProfilePayload): OwnerProfileBuildResult {
  const preferences = payload.preferences
    .filter((row) => !row.scopeProjectId && !row.scopeOutputId)
    .map((row) => ({
      dimension: row.dimension,
      mode: row.mode,
      enabled: row.enabled,
      value: row.value,
      scopeForm: row.scopeForm ?? null,
      scopePurpose: row.scopePurpose ?? null,
      scopeChannelFamily: row.scopeChannelFamily ?? null,
      status: row.status,
      verifiedAt: row.verifiedAt ?? null,
      updatedAt: row.updatedAt ?? null,
    }));

  const relations = payload.relations.map((row) => ({
    ...stripOwner(row),
    // 创建场景项目在别的账号里没有意义，只留指纹位，导入端不会凭空造项目。
    projectId: null,
    originProjectId: null,
    turnId: null,
  }) as Record<string, unknown>);

  const endpoints = payload.endpoints.map((row) => ({
    ...stripOwner(row),
    projectId: null,
    targetProjectId: null,
  }) as Record<string, unknown>);

  const confirmationRefs = payload.confirmationRefs.map((row) => ({
    eventType: row.eventType,
    sourceRef: row.sourceRef,
    actor: row.actor,
    payloadHash: row.payloadHash,
    createdAt: row.createdAt,
    projectId: row.projectId ?? null,
  }));

  const sections: { name: string; rows: unknown[] }[] = [
    {
      name: 'profile_meta',
      rows: [{
        ownerFingerprint: payload.ownerFingerprint,
        exportedAt: new Date().toISOString(),
        credentialFree: true,
        projectScopedExcluded: true,
      }],
    },
    { name: 'style_preferences', rows: preferences },
    { name: 'idea_relations', rows: relations },
    { name: 'relation_endpoints', rows: endpoints },
    { name: 'confirmation_event_refs', rows: confirmationRefs },
  ];

  const exportedAt = new Date().toISOString();
  const manifest = {
    format: OWNER_PROFILE_FORMAT,
    version: OWNER_PROFILE_VERSION,
    kind: 'owner-profile',
    exportedAt,
    ownerFingerprint: payload.ownerFingerprint,
    sections: sections.map((section) => {
      const text = JSON.stringify(section.rows);
      return { name: section.name, count: section.rows.length, sha256: sha256(text) };
    }),
  };

  const entries: ZipEntry[] = [{ name: MANIFEST, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }];
  for (const section of sections) {
    entries.push({ name: `${section.name}.json`, data: Buffer.from(JSON.stringify(section.rows), 'utf8') });
  }

  const summary: OwnerProfileSummary = {
    format: OWNER_PROFILE_FORMAT,
    version: OWNER_PROFILE_VERSION,
    exportedAt,
    preferenceCount: preferences.length,
    relationCount: relations.length,
    endpointCount: endpoints.length,
    confirmationRefCount: confirmationRefs.length,
    dimensions: [...new Set(preferences.map((row) => String(row.dimension)))].sort(),
    relationTypes: [...new Set(relations.map((row) => String(row.relationType)))].sort(),
  };

  return {
    archive: encodeZip(entries),
    summary,
    protection: {
      credentialFree: true,
      projectScopedExcluded: true,
      confirmationEventsAreReferencesOnly: true,
    },
  };
}

export type OwnerProfileParseResult =
  | { ok: true; version: number; sections: Record<string, Row[]>; manifestFormat: string }
  | { ok: false; reason: string };

/** 解析并校验个人资料包：格式/版本/逐节哈希/密钥明文。 */
export function parseOwnerProfilePackage(archive: Buffer): OwnerProfileParseResult {
  let entries: ZipEntry[];
  try {
    entries = decodeZip(archive);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : '作者资料包损坏' };
  }
  const byName = new Map(entries.map((entry) => [entry.name, entry.data]));
  const manifestBuf = byName.get(MANIFEST);
  if (!manifestBuf) return { ok: false, reason: '缺少 manifest' };
  let manifest: { format?: string; version?: number; sections?: { name: string; count: number; sha256: string }[] };
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    return { ok: false, reason: 'manifest 不是合法 JSON' };
  }
  if (manifest.format !== OWNER_PROFILE_FORMAT) {
    return { ok: false, reason: '这不是作者个人资料包（项目资产包请走项目导入入口）' };
  }
  if (typeof manifest.version !== 'number' || manifest.version < 1 || manifest.version > OWNER_PROFILE_VERSION) {
    return { ok: false, reason: '作者资料包版本过高，拒绝静默丢字段' };
  }
  const sections: Record<string, Row[]> = {};
  for (const meta of manifest.sections ?? []) {
    if (!(OWNER_PROFILE_SECTIONS as readonly string[]).includes(meta.name)) {
      return { ok: false, reason: `作者资料包含未知节 ${meta.name}` };
    }
    const data = byName.get(`${meta.name}.json`);
    if (!data) return { ok: false, reason: `缺少数据节 ${meta.name}` };
    const text = data.toString('utf8');
    if (sha256(text) !== meta.sha256) return { ok: false, reason: `数据节校验失败 ${meta.name}` };
    let rows: unknown;
    try {
      rows = JSON.parse(text);
    } catch {
      return { ok: false, reason: `数据节不是 JSON ${meta.name}` };
    }
    if (!Array.isArray(rows) || rows.length !== meta.count) {
      return { ok: false, reason: `数据节计数不符 ${meta.name}` };
    }
    sections[meta.name] = rows as Row[];
  }
  if (containsCredential(JSON.stringify(sections))) {
    return { ok: false, reason: '作者资料包疑似含密钥/凭证明文，拒绝导入' };
  }
  return { ok: true, version: manifest.version, sections, manifestFormat: manifest.format };
}

/** 个人资料包摘要：供 API / 页面展示「包里有什么、没什么」。 */
export function summarizeOwnerProfilePayload(sections: Record<string, Row[]>): OwnerProfileSummary {
  const preferences = sections.style_preferences ?? [];
  const relations = sections.idea_relations ?? [];
  const endpoints = sections.relation_endpoints ?? [];
  const confirmationRefs = sections.confirmation_event_refs ?? [];
  return {
    format: OWNER_PROFILE_FORMAT,
    version: OWNER_PROFILE_VERSION,
    exportedAt: new Date().toISOString(),
    preferenceCount: preferences.length,
    relationCount: relations.length,
    endpointCount: endpoints.length,
    confirmationRefCount: confirmationRefs.length,
    dimensions: [...new Set(preferences.map((row) => String(row.dimension)))].sort(),
    relationTypes: [...new Set(relations.map((row) => String(row.relationType)))].sort(),
  };
}
