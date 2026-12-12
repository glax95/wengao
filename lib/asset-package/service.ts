import 'server-only';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationConclusions,
  ablationEvaluations,
  ablationExperiments,
  ablationProvenance,
  ablationVersions,
  audits,
  chapterVersions,
  chapters,
  ideaCards,
  ideaRelations,
  interviews,
  knowledgeSources,
  messages,
  outlineProposals,
  projectRules,
  projects,
  ruleJudgments,
  rulePreferences,
  works,
  writingContextSnapshots,
} from '@/lib/db/schema';
import { encodeZip, decodeZip, type ZipEntry } from './zip';

/**
 * P8.6 项目资产包导出/导入。
 * - 导出：ZIP 容器 + 版本化 manifest（格式版本/导出时间/项目 ID 映射/每节 SHA-256 与计数）；
 *   凭证字段只导出 hasCredential 布尔，绝不导出密钥明文或SESSION/APP/BACKUP 密钥。
 * - 导入：先预检（版本/字段/引用/数量），再在单事务内创建新项目并重映射内部 ID；
 *   失败整体回滚，不留半成品；高版本格式明确拒绝。
 */

export const ASSET_FORMAT = 'wengao-asset-v1';
export const ASSET_VERSION = 1;
const MANIFEST = 'manifest.json';

type Section = { name: string; rows: unknown[] };

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** 导出一本稿子的全部项目作用域数据为 ZIP Buffer。 */
export async function exportAssetPackage(ownerId: string, projectId: string): Promise<Buffer | null> {
  const [project] = await db.select().from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId))).limit(1);
  if (!project) return null;

  const [
    chapterRows, messageRows, ideaRows, outlineRows, interviewRows, auditRows,
    knowledgeRows, projectRuleRows, judgmentRows, preferenceRows,
    experimentRows, versionRows, evaluationRows, provenanceRows, conclusionRows,
    workRows, chapterVersionRows, contextRows, relationRows,
  ] = await Promise.all([
    db.select().from(chapters).where(eq(chapters.projectId, projectId)),
    db.select().from(messages).where(eq(messages.projectId, projectId)),
    db.select().from(ideaCards).where(eq(ideaCards.projectId, projectId)),
    db.select().from(outlineProposals).where(eq(outlineProposals.projectId, projectId)),
    db.select().from(interviews).where(eq(interviews.projectId, projectId)),
    db.select().from(audits).where(eq(audits.projectId, projectId)),
    db.select().from(knowledgeSources).where(eq(knowledgeSources.projectId, projectId)),
    db.select().from(projectRules).where(eq(projectRules.projectId, projectId)),
    db.select().from(ruleJudgments).where(eq(ruleJudgments.projectId, projectId)),
    db.select().from(rulePreferences).where(eq(rulePreferences.projectId, projectId)),
    db.select().from(ablationExperiments).where(eq(ablationExperiments.projectId, projectId)),
    db.select().from(ablationVersions).where(eq(ablationVersions.projectId, projectId)),
    db.select().from(ablationEvaluations).where(eq(ablationEvaluations.projectId, projectId)),
    db.select().from(ablationProvenance).where(eq(ablationProvenance.projectId, projectId)),
    db.select().from(ablationConclusions).where(eq(ablationConclusions.projectId, projectId)),
    db.select().from(works).where(eq(works.projectId, projectId)),
    db.select().from(chapterVersions).where(eq(chapterVersions.projectId, projectId)),
    db.select().from(writingContextSnapshots).where(eq(writingContextSnapshots.projectId, projectId)),
    db.select().from(ideaRelations).where(eq(ideaRelations.projectId, projectId)),
  ]);

  // 知识源：只导出「曾配置/未配置」状态，不导出凭证密文或内容里的密钥字段（内容本身是作者素材，保留）。
  const safeKnowledge = knowledgeRows.map((k) => ({
    id: k.id, name: k.name, kind: k.kind, content: k.content, enabled: k.enabled,
    hasCredential: Boolean(k.credential && k.credential.length > 0),
  }));

  // 项目对象：剥离作者 id（导入时重新归属），保留内容字段。
  const { ownerId: _owner, archivedAt: _arch, deletedAt: _del, ...safeProject } = project;
  void _owner; void _arch; void _del;

  const sections: Section[] = [
    { name: 'project', rows: [safeProject] },
    { name: 'chapters', rows: chapterRows },
    { name: 'messages', rows: messageRows },
    { name: 'idea_cards', rows: ideaRows },
    // P10.1：关系随包走，导入时按端点 id 重映射并保留确认态。
    { name: 'idea_relations', rows: relationRows },
    { name: 'outline_proposals', rows: outlineRows },
    { name: 'interviews', rows: interviewRows },
    { name: 'audits', rows: auditRows },
    { name: 'knowledge_sources', rows: safeKnowledge },
    { name: 'project_rules', rows: projectRuleRows },
    { name: 'rule_judgments', rows: judgmentRows },
    { name: 'rule_preferences', rows: preferenceRows },
    { name: 'ablation_experiments', rows: experimentRows },
    { name: 'ablation_versions', rows: versionRows },
    { name: 'ablation_evaluations', rows: evaluationRows },
    { name: 'ablation_provenance', rows: provenanceRows },
    { name: 'ablation_conclusions', rows: conclusionRows },
    { name: 'works', rows: workRows },
    { name: 'chapter_versions', rows: chapterVersionRows },
    { name: 'writing_context_snapshots', rows: contextRows },
  ];

  const manifest = {
    format: ASSET_FORMAT,
    version: ASSET_VERSION,
    exportedAt: new Date().toISOString(),
    sourceProjectId: projectId,
    idMapping: { projectId },
    sections: sections.map((s) => {
      const text = JSON.stringify(s.rows);
      return { name: s.name, count: s.rows.length, sha256: sha256(text) };
    }),
  };

  const entries: ZipEntry[] = [{ name: MANIFEST, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }];
  for (const section of sections) {
    entries.push({ name: `${section.name}.json`, data: Buffer.from(JSON.stringify(section.rows), 'utf8') });
  }
  return encodeZip(entries);
}

export type PreflightResult =
  | { ok: true; counts: Record<string, number>; warnings: string[] }
  | { ok: false; reason: string };

/** 解析并预检资产包（不改库）。返回将创建的记录数与不兼容项。 */
export async function preflightAssetPackage(
  archive: Buffer,
  ownerId: string,
): Promise<{ result: PreflightResult; sections: Record<string, unknown[]> }> {
  let entries: ZipEntry[];
  try {
    entries = decodeZip(archive);
  } catch (err) {
    return { result: { ok: false, reason: err instanceof Error ? err.message : '资产包损坏' }, sections: {} };
  }
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  const manifestBuf = byName.get(MANIFEST);
  if (!manifestBuf) return { result: { ok: false, reason: '缺少 manifest' }, sections: {} };
  let manifest: {
    format?: string; version?: number; sections?: { name: string; count: number; sha256: string }[];
  };
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8'));
  } catch {
    return { result: { ok: false, reason: 'manifest 不是合法 JSON' }, sections: {} };
  }
  if (manifest.format !== ASSET_FORMAT) return { result: { ok: false, reason: '资产包格式不支持' }, sections: {} };
  if (typeof manifest.version !== 'number' || manifest.version > ASSET_VERSION) {
    return { result: { ok: false, reason: '资产包版本过高，拒绝静默丢字段' }, sections: {} };
  }
  const sections: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  const warnings: string[] = [];
  for (const meta of manifest.sections ?? []) {
    const data = byName.get(`${meta.name}.json`);
    if (!data) return { result: { ok: false, reason: `缺少数据节 ${meta.name}` }, sections: {} };
    const text = data.toString('utf8');
    if (sha256(text) !== meta.sha256) return { result: { ok: false, reason: `数据节校验失败 ${meta.name}` }, sections: {} };
    let rows: unknown[];
    try { rows = JSON.parse(text); } catch { return { result: { ok: false, reason: `数据节不是 JSON ${meta.name}` }, sections: {} }; }
    if (!Array.isArray(rows) || rows.length !== meta.count) {
      return { result: { ok: false, reason: `数据节计数不符 ${meta.name}` }, sections: {} };
    }
    sections[meta.name] = rows;
    counts[meta.name] = rows.length;
  }
  // 不导出凭证：若发现疑似密钥字段明文，拒绝导入。
  const serialized = JSON.stringify(sections);
  if (/sk-[A-Za-z0-9]{12,}|BEGIN [A-Z ]*PRIVATE KEY|SESSION_SECRET|APP_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY/.test(serialized)) {
    return { result: { ok: false, reason: '资产包疑似含密钥明文，拒绝导入' }, sections: {} };
  }
  if (!Array.isArray(sections.project) || sections.project.length !== 1) {
    return { result: { ok: false, reason: '资产包缺少唯一项目记录' }, sections: {} };
  }
  if (sections.knowledge_sources?.some((k) => typeof (k as { credential?: unknown }).credential === 'string')) {
    warnings.push('知识源凭证未随包迁移，导入后需重新配置');
  }
  void ownerId;
  return { result: { ok: true, counts, warnings }, sections };
}

/** 导入：预检通过后单事务创建新项目并重映射 ID；任一步失败整体回滚。 */
export async function importAssetPackage(
  archive: Buffer,
  ownerId: string,
): Promise<{ ok: true; projectId: string; counts: Record<string, number> } | { ok: false; reason: string }> {
  const { result, sections } = await preflightAssetPackage(archive, ownerId);
  if (!result.ok) return result;
  const arr = <T>(name: string): T[] => (sections[name] as T[] | undefined) ?? [];

  return db.transaction(async (tx) => {
    const source = arr<Record<string, unknown>>('project')[0] ?? {};
    const [created] = await tx.insert(projects).values({
      ownerId,
      title: String(source.title ?? '导入的稿子'),
      premise: String(source.premise ?? ''),
      reader: String(source.reader ?? ''),
      promise: String(source.promise ?? ''),
      modelType: String(source.modelType ?? ''),
      frameworkName: String(source.frameworkName ?? ''),
      frameworkParts: (source.frameworkParts as string[]) ?? [],
      boundary: String(source.boundary ?? ''),
      status: 'setup',
    }).returning({ id: projects.id });
    if (!created) throw new Error('创建导入项目失败');
    const newProjectId = created.id;

    const counts: Record<string, number> = { project: 1 };

    // 章节：重映射 id。
    const chapterMap = new Map<string, string>();
    for (const row of arr<Record<string, unknown>>('chapters')) {
      const [c] = await tx.insert(chapters).values({
        projectId: newProjectId,
        idx: Number(row.idx) || 1,
        title: String(row.title ?? ''),
        claim: String(row.claim ?? ''),
        body: String(row.body ?? ''),
        gap: String(row.gap ?? ''),
      }).returning({ id: chapters.id });
      if (c && typeof row.id === 'string') chapterMap.set(row.id, c.id);
      counts.chapters = (counts.chapters ?? 0) + 1;
    }

    // 消息：重映射 id 与 taskId；targetChapterId 按章节映射。
    for (const row of arr<Record<string, unknown>>('messages')) {
      await tx.insert(messages).values({
        projectId: newProjectId,
        ownerId,
        role: String(row.role ?? 'user'),
        source: String(row.source ?? 'user'),
        agentRole: (row.agentRole as string) ?? null,
        content: String(row.content ?? ''),
        trace: [], // 旧 trace 指向旧素材 id，导入后失效，清空避免悬空引用
        targetChapterId: typeof row.targetChapterId === 'string' ? (chapterMap.get(row.targetChapterId) ?? null) : null,
      });
      counts.messages = (counts.messages ?? 0) + 1;
    }

    // P10.1 / DEBT-021：键名与导出节一致（idea_cards），保留确认态、出处、类别与反证。
    // 旧 trace/confirmedRef 指向的消息 id 在新项目不存在，保留为文本溯源但不伪装成新消息引用。
    const ideaMap = new Map<string, string>();
    for (const row of arr<Record<string, unknown>>('idea_cards')) {
      const [card] = await tx.insert(ideaCards).values({
        projectId: newProjectId,
        ownerId,
        tag: String(row.tag ?? 'claim'),
        content: String(row.content ?? ''),
        source: String(row.source ?? 'user'),
        sourceRef: String(row.sourceRef ?? ''),
        supports: String(row.supports ?? ''),
        counter: String(row.counter ?? ''),
        objectType: (row.objectType as string) ?? null,
        status: String(row.status ?? 'pending'),
        confirmedRef: String(row.confirmedRef ?? ''),
        turnId: null,
      }).returning({ id: ideaCards.id });
      if (card && typeof row.id === 'string') ideaMap.set(row.id, card.id);
      counts.idea_cards = (counts.idea_cards ?? 0) + 1;
    }

    // 关系边：端点重映射；缺失端点的旧包直接跳过，不制造悬空边。
    for (const row of arr<Record<string, unknown>>('idea_relations')) {
      const from = typeof row.fromIdeaId === 'string' ? ideaMap.get(row.fromIdeaId) : undefined;
      const to = typeof row.toIdeaId === 'string' ? ideaMap.get(row.toIdeaId) : undefined;
      if (!from || !to || from === to) continue;
      await tx.insert(ideaRelations).values({
        ownerId,
        projectId: newProjectId,
        fromIdeaId: from,
        toIdeaId: to,
        relationType: String(row.relationType ?? 'related_to'),
        source: String(row.source ?? 'ai'),
        status: String(row.status ?? 'pending'),
        reason: String(row.reason ?? ''),
        confirmedRef: String(row.confirmedRef ?? ''),
        turnId: null,
      }).onConflictDoNothing();
      counts.idea_relations = (counts.idea_relations ?? 0) + 1;
    }

    // 大纲提议：chapters 里的 id/sourceRef 属内部引用，导入后作为独立提议保留，不建正式章。
    for (const row of arr<Record<string, unknown>>('outline_proposals')) {
      await tx.insert(outlineProposals).values({
        ownerId,
        projectId: newProjectId,
        chapters: (row.chapters as never) ?? [],
        frameworkName: String(row.frameworkName ?? ''),
        frameworkParts: (row.frameworkParts as string[]) ?? [],
      });
      counts.outline_proposals = (counts.outline_proposals ?? 0) + 1;
    }

    // 知识素材：凭证不迁移（统一需重新配置）。
    for (const row of arr<Record<string, unknown>>('knowledge_sources')) {
      await tx.insert(knowledgeSources).values({
        ownerId,
        projectId: newProjectId,
        name: String(row.name ?? '导入素材'),
        kind: String(row.kind ?? 'paste'),
        credential: '',
        content: String(row.content ?? ''),
        enabled: Boolean(row.enabled),
      });
      counts.knowledge_sources = (counts.knowledge_sources ?? 0) + 1;
    }

    // 章节版本历史：重映射 chapterId。
    for (const row of arr<Record<string, unknown>>('chapter_versions')) {
      const mapped = typeof row.chapterId === 'string' ? chapterMap.get(row.chapterId) : undefined;
      if (!mapped) continue;
      await tx.insert(chapterVersions).values({
        projectId: newProjectId,
        chapterId: mapped,
        ownerId,
        contentVersion: Number(row.contentVersion) || 1,
        title: String(row.title ?? ''),
        claim: String(row.claim ?? ''),
        body: String(row.body ?? ''),
        gap: String(row.gap ?? ''),
        changeKind: 'import',
      }).onConflictDoNothing();
      counts.chapter_versions = (counts.chapter_versions ?? 0) + 1;
    }

    // 规则关联/判断/偏好：ruleId 指向作者规则库（owner 级资产，不随包走），旧 ruleId 在新空间可能悬空。
    // 保守策略：不重建规则绑定，导入后由作者在设置页重新启用规则；manifest 仍保留这些节供审计比对。

    // 作品档案：重映射 id（works 无 project mapping 依赖外部）。
    for (const row of arr<Record<string, unknown>>('works')) {
      await tx.insert(works).values({
        projectId: newProjectId,
        ownerId,
        title: String(row.title ?? '导入作品'),
        summary: String(row.summary ?? ''),
        retrospective: String(row.retrospective ?? ''),
      });
      counts.works = (counts.works ?? 0) + 1;
    }

    // 审校与访谈：直接按项目写入。
    for (const row of arr<Record<string, unknown>>('audits')) {
      await tx.insert(audits).values({
        projectId: newProjectId,
        items: (row.items as never) ?? [],
        summary: String(row.summary ?? ''),
      });
      counts.audits = (counts.audits ?? 0) + 1;
    }
    for (const row of arr<Record<string, unknown>>('interviews')) {
      await tx.insert(interviews).values({
        projectId: newProjectId,
        chapterId: typeof row.chapterId === 'string' ? (chapterMap.get(row.chapterId) ?? null) : null,
        tag: String(row.tag ?? 't'),
        question: String(row.question ?? ''),
        answer: String(row.answer ?? ''),
      });
      counts.interviews = (counts.interviews ?? 0) + 1;
    }

    return { ok: true as const, projectId: newProjectId, counts };
  });
}
