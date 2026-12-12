import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationConclusions,
  ablationEvaluations,
  ablationExperiments,
  ablationProvenance,
  ablationVersions,
  assetExtractionSuggestions,
  audits,
  blindReviews,
  channelProfiles,
  chapterVersions,
  chapters,
  evaluationResults,
  evaluationRubrics,
  ideaCards,
  ideaRelations,
  interviews,
  knowledgeSources,
  messages,
  outlineProposals,
  outputBlocks,
  projectRules,
  projects,
  relationEndpoints,
  resolvedProfileSnapshots,
  ruleApplicabilities,
  ruleJudgments,
  rulePreferences,
  rules,
  toolDefinitions,
  toolSelections,
  topicAnalysisRuns,
  topics,
  topicTaskLinks,
  works,
  workflowDefinitions,
  writingContextSnapshots,
  writingOutputs,
  writingTaskProfiles,
} from '@/lib/db/schema';
import { ImportReportBuilder, type ImportReport } from './import-report';
import { encodeZip, decodeZip, type ZipEntry } from './zip';

/**
 * P8.6 项目资产包导出/导入；P11.6 升到 v2，P12.6 升到 v3。
 * - 导出：ZIP 容器 + 版本化 manifest（格式版本/导出时间/项目 ID 映射/每节 SHA-256 与计数）；
 *   凭证字段只导出 hasCredential 布尔，绝不导出密钥明文或 SESSION/APP/BACKUP 密钥。
 * - 导入：先预检（版本/字段/引用/数量），再在单事务内创建新项目并重映射内部 ID；
 *   失败整体回滚，不留半成品；高版本格式明确拒绝（不静默丢字段）。
 * - P11.6 新增节：多输出、结构化块、Profile 与快照、规则适用范围、工具注册与选用、
 *   关系端点、待处理沉淀候选、评价结果与盲评。旧 v1 包仍可按空节导入。
 * - P12.6 v3 新增节：topics / topic_task_links / topic_analysis_runs，只带「派生过本项目
 *   任务」的选题及其打磨记录；Topic 是 owner 级，导入端不跨账号静默重建，只留档写报告。
 * - 导入报告逐条列出被跳过的节、ID 未映射行、来源待核验候选、凭证需重配警告与跨项目外部端点。
 */

export const ASSET_FORMAT = 'wengao-asset-v1';
export const ASSET_VERSION = 3;
const MANIFEST = 'manifest.json';

type Row = Record<string, unknown>;
type Section = { name: string; rows: unknown[] };

/** P11.6 只导出留档、不随项目重建的节：导入时逐节写进报告，绝不静默丢。 */
export const EXPORT_ONLY_SECTIONS: Record<string, string> = {
  project_rules: '规则绑定指向作者规则库，导入后需在设置页重新启用',
  rule_judgments: '规则判定按作者规则库，导入后需重新判定',
  rule_preferences: '规则偏好是作者级资产，项目包不重建',
  ablation_experiments: '消融实验仅导出留档，不随项目重建',
  ablation_versions: '消融版本快照仅导出留档，不随项目重建',
  ablation_evaluations: '旧四维评价仅导出留档，不随项目重建',
  ablation_provenance: '消融溯源仅导出留档，不随项目重建',
  ablation_conclusions: '规则结论仅导出留档，不随项目重建',
  writing_context_snapshots: '旧写作上下文快照指向旧素材 id，导入后不重建',
  topics: '选题是作者级资产，跨账号不重建；原文/状态/来源仅留档，需作者手动确认后录入',
  topic_task_links: '选题↔任务关系指向旧任务 id，导入后留档，不静默伪造关联',
  topic_analysis_runs: '打磨历史含规则版本与提案快照，仅留档，不重建运行记录',
};

const CONTENT_FORMS = ['long_form', 'spoken_script', 'course', 'research_document'] as const;
const PURPOSES = ['share', 'explain', 'persuade', 'teach', 'convert', 'research'] as const;
const CHANNEL_FAMILIES = [
  'article_platform', 'short_video', 'long_video_audio', 'book_publishing',
  'course_delivery', 'academic_publishing', 'general',
] as const;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function pickFrom<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function intOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback;
}

/** 新节去掉作者 id：导入时一律重新归属，包内不携带旧 owner 标识。 */
function stripOwner<T extends { ownerId?: unknown }>(row: T): Omit<T, 'ownerId'> {
  const { ownerId: _ignored, ...rest } = row;
  void _ignored;
  return rest;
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
    outputRows, selectionRows, extractionRows, projectEvaluationRows, blindReviewRows,
    ownerRuleRows, ownerToolRows, ownerWorkflowRows,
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
    // P11.6：多输出与其结构化块 / Profile / 快照 / 工具选用 / 沉淀候选 / 评价与盲评
    db.select().from(writingOutputs)
      .where(and(eq(writingOutputs.ownerId, ownerId), eq(writingOutputs.projectId, projectId))),
    db.select().from(toolSelections)
      .where(and(eq(toolSelections.ownerId, ownerId), eq(toolSelections.projectId, projectId))),
    db.select().from(assetExtractionSuggestions)
      .where(and(eq(assetExtractionSuggestions.ownerId, ownerId), eq(assetExtractionSuggestions.projectId, projectId))),
    db.select().from(evaluationResults)
      .where(and(eq(evaluationResults.ownerId, ownerId), eq(evaluationResults.projectId, projectId))),
    db.select().from(blindReviews)
      .where(and(eq(blindReviews.ownerId, ownerId), eq(blindReviews.projectId, projectId))),
    db.select().from(rules).where(eq(rules.ownerId, ownerId)),
    db.select().from(toolDefinitions).where(eq(toolDefinitions.ownerId, ownerId)),
    db.select().from(workflowDefinitions).where(eq(workflowDefinitions.ownerId, ownerId)),
  ]);

  const outputIds = outputRows.map((row) => row.id);

  // P12.6 v3：只导出「派生过本项目任务」的选题，避免把作者级选题库夹带进单个项目包。
  const topicLinkRows = outputIds.length > 0
    ? await db.select().from(topicTaskLinks)
      .where(and(eq(topicTaskLinks.ownerId, ownerId), inArray(topicTaskLinks.outputId, outputIds)))
    : [];
  const topicIds = [...new Set(topicLinkRows.map((row) => row.topicId))];
  const [topicRows, analysisRows] = await Promise.all([
    topicIds.length > 0
      ? db.select().from(topics)
        .where(and(eq(topics.ownerId, ownerId), inArray(topics.id, topicIds)))
      : Promise.resolve([]),
    topicIds.length > 0
      ? db.select().from(topicAnalysisRuns)
        .where(and(eq(topicAnalysisRuns.ownerId, ownerId), inArray(topicAnalysisRuns.topicId, topicIds)))
      : Promise.resolve([]),
  ]);

  const selectionSnapshotIds = [...new Set(selectionRows.map((row) => row.snapshotId))];
  const ruleIds = [...new Set(projectRuleRows.map((row) => row.ruleId))];
  const ruleKeys = ownerRuleRows.filter((row) => ruleIds.includes(row.id)).map((row) => row.key);
  const ruleTokens = [...new Set([...ruleIds, ...ruleKeys])];

  const snapshotConds = [];
  if (outputIds.length > 0) snapshotConds.push(inArray(resolvedProfileSnapshots.outputId, outputIds));
  if (selectionSnapshotIds.length > 0) snapshotConds.push(inArray(resolvedProfileSnapshots.id, selectionSnapshotIds));

  const [blockRows, profileRows, snapshotRows, endpointRows, applicabilityRows] = await Promise.all([
    outputIds.length > 0
      ? db.select().from(outputBlocks)
        .where(and(eq(outputBlocks.ownerId, ownerId), inArray(outputBlocks.outputId, outputIds)))
      : Promise.resolve([]),
    outputIds.length > 0
      ? db.select().from(writingTaskProfiles)
        .where(and(eq(writingTaskProfiles.ownerId, ownerId), inArray(writingTaskProfiles.outputId, outputIds)))
      : Promise.resolve([]),
    snapshotConds.length > 0
      ? db.select().from(resolvedProfileSnapshots)
        .where(and(
          eq(resolvedProfileSnapshots.ownerId, ownerId),
          snapshotConds.length === 1 ? snapshotConds[0] : or(...snapshotConds),
        ))
      : Promise.resolve([]),
    db.select().from(relationEndpoints).where(eq(relationEndpoints.projectId, projectId)),
    ruleTokens.length > 0
      ? db.select().from(ruleApplicabilities)
        .where(and(
          or(isNull(ruleApplicabilities.ownerId), eq(ruleApplicabilities.ownerId, ownerId)),
          inArray(ruleApplicabilities.ruleId, ruleTokens),
        ))
      : Promise.resolve([]),
  ]);

  const channelIds = [...new Set(outputRows.map((row) => row.channelProfileId).filter((id): id is string => Boolean(id)))];
  const channelRows = channelIds.length > 0
    ? await db.select({
      id: channelProfiles.id,
      family: channelProfiles.family,
      platformKey: channelProfiles.platformKey,
      version: channelProfiles.version,
    }).from(channelProfiles).where(inArray(channelProfiles.id, channelIds))
    : [];
  const channelById = new Map(channelRows.map((row) => [row.id, row]));

  const rubricIds = [...new Set(projectEvaluationRows.map((row) => row.rubricId))];
  const rubricRows = rubricIds.length > 0
    ? await db.select({
      id: evaluationRubrics.id,
      level: evaluationRubrics.level,
      rubricKey: evaluationRubrics.rubricKey,
      version: evaluationRubrics.version,
    }).from(evaluationRubrics).where(inArray(evaluationRubrics.id, rubricIds))
    : [];
  const rubricById = new Map(rubricRows.map((row) => [row.id, row]));

  // 知识源：只导出「曾配置/未配置」状态，不导出凭证密文或内容里的密钥字段（内容本身是作者素材，保留）。
  const safeKnowledge = knowledgeRows.map((k) => ({
    id: k.id, name: k.name, kind: k.kind, content: k.content, enabled: k.enabled,
    hasCredential: Boolean(k.credential && k.credential.length > 0),
  }));

  const forms = [...new Set(outputRows.map((row) => row.contentForm))];
  const workflowRows = ownerWorkflowRows.filter((row) => row.formScope.some((form) => forms.includes(form)));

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
    // P11.6 新增：输出 → 块 → Profile → 快照 的顺序即导入依赖顺序。
    {
      name: 'writing_outputs',
      rows: outputRows.map((row) => {
        const channel = row.channelProfileId ? channelById.get(row.channelProfileId) : undefined;
        return {
          ...stripOwner(row),
          // 渠道规格只带定位三元组，导入时按本账号已有档案重连，避免把系统规格复制成作者数据。
          channelProfileRef: channel
            ? { family: channel.family, platformKey: channel.platformKey, version: channel.version }
            : null,
        };
      }),
    },
    { name: 'output_blocks', rows: blockRows.map(stripOwner) },
    { name: 'writing_task_profiles', rows: profileRows.map(stripOwner) },
    { name: 'resolved_profile_snapshots', rows: snapshotRows.map(stripOwner) },
    { name: 'rule_applicabilities', rows: applicabilityRows.map(stripOwner) },
    { name: 'tool_definitions', rows: ownerToolRows.map(stripOwner) },
    { name: 'tool_selections', rows: selectionRows.map(stripOwner) },
    { name: 'workflow_definitions', rows: workflowRows.map(stripOwner) },
    { name: 'relation_endpoints', rows: endpointRows.map(stripOwner) },
    { name: 'asset_extraction_suggestions', rows: extractionRows.map(stripOwner) },
    {
      name: 'evaluation_results',
      rows: projectEvaluationRows.map((row) => {
        const rubric = rubricById.get(row.rubricId);
        return {
          ...stripOwner(row),
          rubricRef: rubric
            ? { level: rubric.level, rubricKey: rubric.rubricKey, version: rubric.version }
            : null,
        };
      }),
    },
    { name: 'blind_reviews', rows: blindReviewRows.map(stripOwner) },
    // P12.6 v3：选题原文/结构化字段/状态/来源 + 派生关系 + 打磨历史，仅带本项目相关项。
    { name: 'topics', rows: topicRows.map(stripOwner) },
    { name: 'topic_task_links', rows: topicLinkRows.map(stripOwner) },
    { name: 'topic_analysis_runs', rows: analysisRows.map(stripOwner) },
  ];

  const manifest = {
    format: ASSET_FORMAT,
    version: ASSET_VERSION,
    exportedAt: new Date().toISOString(),
    sourceProjectId: projectId,
    idMapping: { projectId },
    /** 每节计数与哈希；导入端逐节校验，任何改动都会被拒。 */
    sections: sections.map((s) => {
      const text = JSON.stringify(s.rows);
      return { name: s.name, count: s.rows.length, sha256: sha256(text) };
    }),
    /** P11.6：包外端点提示（导入报告会逐条列出，不静默丢）。 */
    externalEndpointCount: endpointRows.filter(
      (row) => row.targetProjectId !== null && row.targetProjectId !== projectId,
    ).length,
  };

  const entries: ZipEntry[] = [{ name: MANIFEST, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }];
  for (const section of sections) {
    entries.push({ name: `${section.name}.json`, data: Buffer.from(JSON.stringify(section.rows), 'utf8') });
  }
  return encodeZip(entries);
}

export type PreflightResult =
  | {
    ok: true;
    counts: Record<string, number>;
    warnings: string[];
    version: number;
    report: ImportReport;
  }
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
  if (typeof manifest.version !== 'number' || manifest.version < 1 || manifest.version > ASSET_VERSION) {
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

  const version = manifest.version;
  const report = new ImportReportBuilder(ASSET_FORMAT, version);
  for (const [name, rows] of Object.entries(sections)) {
    report.section(name, rows.length, 0, 0);
  }
  for (const [name, reason] of Object.entries(EXPORT_ONLY_SECTIONS)) {
    const count = counts[name] ?? 0;
    if (count > 0) {
      report.skipSection(name, count, reason);
      warnings.push(`${name}：${reason}（${count} 条仅留档，未导入）`);
      continue;
    }
    // 空节也写一行，确保「被跳过的节」在任何包上都可见
    report.skipSection(name, 0, reason);
  }
  if (version < ASSET_VERSION) {
    report.note(`旧包 v${version}：缺 P11.6/P12.6 新节，按空节导入；格式版本保持 ${ASSET_FORMAT} 以识别旧包`);
    warnings.push('旧版资产包：P11/P12 新表按空节处理，导入后不会凭空生成输出/评价/端点/选题');
  }
  // 凭证警告是常驻项：包内永远不含密钥，导入后必须重新配置模型与知识源。
  report.credentialWarning('资产包不含任何密钥/凭证，导入后 LLM Key 与知识源凭证需重新配置');
  if (sections.knowledge_sources && sections.knowledge_sources.length > 0) {
    report.credentialWarning('知识源凭证不随包迁移，导入后需重新配置');
  }
  void ownerId;
  return { result: { ok: true, counts, warnings, version, report: report.finish(null) }, sections };
}

export type ImportOutcome =
  | { ok: true; projectId: string; counts: Record<string, number>; report: ImportReport }
  | { ok: false; reason: string };

/** 导入：预检通过后单事务创建新项目并重映射 ID；任一步失败整体回滚。 */
export async function importAssetPackage(archive: Buffer, ownerId: string): Promise<ImportOutcome> {
  const { result, sections } = await preflightAssetPackage(archive, ownerId);
  if (!result.ok) return result;
  const arr = <T>(name: string): T[] => (sections[name] as T[] | undefined) ?? [];
  const version = result.version;

  return db.transaction(async (tx) => {
    const report = new ImportReportBuilder(ASSET_FORMAT, version);
    const counts: Record<string, number> = {};
    const bump = (name: string, delta = 1): void => {
      counts[name] = (counts[name] ?? 0) + delta;
    };
    for (const [name, rows] of Object.entries(sections)) {
      report.section(name, rows.length, 0, 0);
    }
    report.credentialWarning('资产包不含任何密钥/凭证，导入后 LLM Key 与知识源凭证需重新配置');
    if (arr<Row>('knowledge_sources').length > 0) {
      report.credentialWarning('知识源凭证不随包迁移，导入后需重新配置');
    }
    const sectionIndex = new Map(report.snapshot().sections.map((stat, index) => [stat.name, index] as const));
    const markImported = (name: string, delta = 1): void => {
      const index = sectionIndex.get(name);
      const stat = index === undefined ? undefined : report.snapshot().sections[index];
      if (stat) stat.imported += delta;
    };
    const markSkipped = (name: string, delta = 1): void => {
      const index = sectionIndex.get(name);
      const stat = index === undefined ? undefined : report.snapshot().sections[index];
      if (stat) stat.skipped += delta;
    };

    const source = arr<Row>('project')[0] ?? {};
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
    counts.project = 1;
    markImported('project');

    // ── 旧 v1 节：行为保持不变 ──────────────────────────────────────────
    const chapterMap = new Map<string, string>();
    for (const row of arr<Row>('chapters')) {
      const [c] = await tx.insert(chapters).values({
        projectId: newProjectId,
        idx: Number(row.idx) || 1,
        title: String(row.title ?? ''),
        claim: String(row.claim ?? ''),
        body: String(row.body ?? ''),
        gap: String(row.gap ?? ''),
      }).returning({ id: chapters.id });
      if (c && typeof row.id === 'string') chapterMap.set(row.id, c.id);
      bump('chapters');
      markImported('chapters');
    }

    const messageMap = new Map<string, string>();
    for (const row of arr<Row>('messages')) {
      const [msg] = await tx.insert(messages).values({
        projectId: newProjectId,
        ownerId,
        role: String(row.role ?? 'user'),
        source: String(row.source ?? 'user'),
        agentRole: (row.agentRole as string) ?? null,
        content: String(row.content ?? ''),
        trace: [], // 旧 trace 指向旧素材 id，导入后失效，清空避免悬空引用
        targetChapterId: typeof row.targetChapterId === 'string' ? (chapterMap.get(row.targetChapterId) ?? null) : null,
      }).returning({ id: messages.id });
      if (msg && typeof row.id === 'string') messageMap.set(row.id, msg.id);
      bump('messages');
      markImported('messages');
    }

    // P10.1 / DEBT-021：键名与导出节一致（idea_cards），保留确认态、出处、类别与反证。
    const ideaMap = new Map<string, string>();
    for (const row of arr<Row>('idea_cards')) {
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
      bump('idea_cards');
      markImported('idea_cards');
    }

    // 关系边：端点重映射；缺失端点的旧包跳过并写报告，不制造悬空边。
    const relationMap = new Map<string, string>();
    for (const row of arr<Row>('idea_relations')) {
      const from = typeof row.fromIdeaId === 'string' ? ideaMap.get(row.fromIdeaId) : undefined;
      const to = typeof row.toIdeaId === 'string' ? ideaMap.get(row.toIdeaId) : undefined;
      const sourceId = str(row.id, 'idea_relations');
      if (!from || !to || from === to) {
        report.externalEndpoint({
          relationId: sourceId,
          side: 'from|to',
          targetKind: 'idea_card',
          targetId: str(row.fromIdeaId ?? row.toIdeaId, ''),
          targetProjectId: null,
          contentDigest: '',
          confirmed: String(row.status ?? '') === 'confirmed',
        });
        report.unmapped('idea_relations', sourceId, '一端或两端思想卡不在包内（跨项目关系），未重建该边');
        markSkipped('idea_relations');
        continue;
      }
      const [rel] = await tx.insert(ideaRelations).values({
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
        relationSemantic: String(row.relationSemantic ?? 'general'),
        originProjectId: null,
      }).returning({ id: ideaRelations.id });
      if (rel && typeof row.id === 'string') relationMap.set(row.id, rel.id);
      bump('idea_relations');
      markImported('idea_relations');
    }

    for (const row of arr<Row>('outline_proposals')) {
      await tx.insert(outlineProposals).values({
        ownerId,
        projectId: newProjectId,
        chapters: (row.chapters as never) ?? [],
        frameworkName: String(row.frameworkName ?? ''),
        frameworkParts: (row.frameworkParts as string[]) ?? [],
      });
      bump('outline_proposals');
      markImported('outline_proposals');
    }

    const knowledgeMap = new Map<string, string>();
    for (const row of arr<Row>('knowledge_sources')) {
      const [source2] = await tx.insert(knowledgeSources).values({
        ownerId,
        projectId: newProjectId,
        name: String(row.name ?? '导入素材'),
        kind: String(row.kind ?? 'paste'),
        credential: '',
        content: String(row.content ?? ''),
        enabled: Boolean(row.enabled),
      }).returning({ id: knowledgeSources.id });
      if (source2 && typeof row.id === 'string') knowledgeMap.set(row.id, source2.id);
      bump('knowledge_sources');
      markImported('knowledge_sources');
    }

    const chapterVersionMap = new Map<string, string>();
    for (const row of arr<Row>('chapter_versions')) {
      const mapped = typeof row.chapterId === 'string' ? chapterMap.get(row.chapterId) : undefined;
      if (!mapped) {
        report.unmapped('chapter_versions', str(row.id, 'chapter_versions'), '章节不在包内');
        markSkipped('chapter_versions');
        continue;
      }
      const [cv] = await tx.insert(chapterVersions).values({
        projectId: newProjectId,
        chapterId: mapped,
        ownerId,
        contentVersion: Number(row.contentVersion) || 1,
        title: String(row.title ?? ''),
        claim: String(row.claim ?? ''),
        body: String(row.body ?? ''),
        gap: String(row.gap ?? ''),
        changeKind: 'import',
      }).onConflictDoNothing().returning({ id: chapterVersions.id });
      if (cv && typeof row.id === 'string') chapterVersionMap.set(row.id, cv.id);
      bump('chapter_versions');
      markImported('chapter_versions');
    }

    // 规则关联/判断/偏好：ruleId 指向作者规则库（owner 级资产，不随包走），不重建绑定。
    // manifest 仍保留这些节供审计比对，导入报告逐节写明跳过原因。
    for (const [name, reason] of Object.entries(EXPORT_ONLY_SECTIONS)) {
      const rows = arr<Row>(name);
      // 空节也登记：让「哪些节按设计不导入」在任何包上都可见。
      report.skipSection(name, rows.length, reason);
    }

    for (const row of arr<Row>('works')) {
      await tx.insert(works).values({
        projectId: newProjectId,
        ownerId,
        title: String(row.title ?? '导入作品'),
        summary: String(row.summary ?? ''),
        retrospective: String(row.retrospective ?? ''),
      });
      bump('works');
      markImported('works');
    }

    for (const row of arr<Row>('audits')) {
      await tx.insert(audits).values({
        projectId: newProjectId,
        items: (row.items as never) ?? [],
        summary: String(row.summary ?? ''),
      });
      bump('audits');
      markImported('audits');
    }
    for (const row of arr<Row>('interviews')) {
      await tx.insert(interviews).values({
        projectId: newProjectId,
        chapterId: typeof row.chapterId === 'string' ? (chapterMap.get(row.chapterId) ?? null) : null,
        tag: String(row.tag ?? 't'),
        question: String(row.question ?? ''),
        answer: String(row.answer ?? ''),
      });
      bump('interviews');
      markImported('interviews');
    }

    // ── P11.6 新节：输出 → 快照 → Profile → 块 ────────────────────────
    const channelByKey = new Map<string, string>();
    const channelRows = await tx.select({
      id: channelProfiles.id,
      family: channelProfiles.family,
      platformKey: channelProfiles.platformKey,
      version: channelProfiles.version,
    }).from(channelProfiles).where(or(eq(channelProfiles.ownerId, ownerId), isNull(channelProfiles.ownerId)));
    for (const row of channelRows) {
      channelByKey.set(`${row.family}:${row.platformKey}:${row.version}`, row.id);
    }

    const outputMap = new Map<string, string>();
    const pendingLatestProfile: { outputId: string; oldSnapshotId: unknown }[] = [];
    for (const row of arr<Row>('writing_outputs')) {
      const sourceId = str(row.id, 'writing_outputs');
      const contentForm = pickFrom(row.contentForm, CONTENT_FORMS, 'long_form');
      let primaryPurpose = pickFrom(row.primaryPurpose, PURPOSES, 'share');
      if (primaryPurpose === 'research' && contentForm !== 'research_document') {
        primaryPurpose = 'share';
        report.note(`输出 ${sourceId}：研究目的只允许用于研究文档，已按分享目的导入`);
      }
      const rawSecondary = typeof row.secondaryPurpose === 'string' ? row.secondaryPurpose : null;
      let secondaryPurpose = rawSecondary && (PURPOSES as readonly string[]).includes(rawSecondary)
        ? rawSecondary
        : null;
      if (secondaryPurpose === primaryPurpose) secondaryPurpose = null;
      if (secondaryPurpose === 'research' && contentForm !== 'research_document') secondaryPurpose = null;

      const ref = row.channelProfileRef as { family?: unknown; platformKey?: unknown; version?: unknown } | null;
      let channelProfileId: string | null = null;
      if (ref && typeof ref.family === 'string' && typeof ref.platformKey === 'string' && typeof ref.version === 'string') {
        channelProfileId = channelByKey.get(`${ref.family}:${ref.platformKey}:${ref.version}`) ?? null;
        if (!channelProfileId) {
          report.conflict(`输出 ${sourceId}：渠道规格 ${ref.family}/${ref.platformKey}@${ref.version} 未在本账号登记，需重新确认`);
        }
      }

      const [out] = await tx.insert(writingOutputs).values({
        ownerId,
        projectId: newProjectId,
        title: String(row.title ?? '导入的输出'),
        contentForm,
        primaryPurpose,
        secondaryPurpose,
        channelFamily: pickFrom(row.channelFamily, CHANNEL_FAMILIES, 'general'),
        channelProfileId,
        channelProfileVersion: strOrNull(row.channelProfileVersion),
        audience: (row.audience as never) ?? {},
        taskConstraints: (row.taskConstraints as never) ?? {},
        workflowStatus: String(row.workflowStatus ?? 'draft'),
        archivedAt: dateOrNull(row.archivedAt),
        latestResolvedProfileId: null,
      }).returning({ id: writingOutputs.id });
      if (!out) throw new Error('导入写作输出失败');
      if (typeof row.id === 'string') outputMap.set(row.id, out.id);
      if (row.latestResolvedProfileId) {
        pendingLatestProfile.push({ outputId: out.id, oldSnapshotId: row.latestResolvedProfileId });
      }
      bump('writing_outputs');
      markImported('writing_outputs');
    }

    const snapshotMap = new Map<string, string>();
    for (const row of arr<Row>('resolved_profile_snapshots')) {
      const sourceId = str(row.id, 'resolved_profile_snapshots');
      const oldOutputId = strOrNull(row.outputId);
      const mappedOutput = oldOutputId ? outputMap.get(oldOutputId) : null;
      if (oldOutputId && !mappedOutput) {
        report.unmapped('resolved_profile_snapshots', sourceId, '所属输出不在包内');
        markSkipped('resolved_profile_snapshots');
        continue;
      }
      const [snap] = await tx.insert(resolvedProfileSnapshots).values({
        ownerId,
        outputId: mappedOutput ?? null,
        profileJson: (row.profileJson as never) ?? {},
        rulesJson: (row.rulesJson as never) ?? [],
        toolsJson: (row.toolsJson as never) ?? [],
        workflowVersion: str(row.workflowVersion, 'p11.1-default'),
        outputSchemaVersion: str(row.outputSchemaVersion, 'p11.1'),
        rubricVersion: str(row.rubricVersion, 'unset'),
        promptVersion: str(row.promptVersion, 'p11.1'),
        modelName: str(row.modelName),
        modelConfigVersion: str(row.modelConfigVersion),
        generationParams: (row.generationParams as never) ?? {},
      }).returning({ id: resolvedProfileSnapshots.id });
      if (!snap) throw new Error('导入快照失败');
      if (typeof row.id === 'string') snapshotMap.set(row.id, snap.id);
      bump('resolved_profile_snapshots');
      markImported('resolved_profile_snapshots');
    }

    const profileMap = new Map<string, string>();
    for (const row of arr<Row>('writing_task_profiles')) {
      const mappedOutput = typeof row.outputId === 'string' ? outputMap.get(row.outputId) : undefined;
      if (!mappedOutput) {
        report.unmapped('writing_task_profiles', str(row.id, 'writing_task_profiles'), '所属输出不在包内');
        markSkipped('writing_task_profiles');
        continue;
      }
      const [profile] = await tx.insert(writingTaskProfiles).values({
        ownerId,
        outputId: mappedOutput,
        projectId: newProjectId,
        profileJson: (row.profileJson as never) ?? {},
        version: intOr(row.version, 1),
      }).onConflictDoNothing().returning({ id: writingTaskProfiles.id });
      if (profile) {
        if (typeof row.id === 'string') profileMap.set(row.id, profile.id);
        bump('writing_task_profiles');
        markImported('writing_task_profiles');
      } else {
        report.conflict(`输出 ${mappedOutput} 的 Profile v${intOr(row.version, 1)} 已存在，未覆盖`);
        markSkipped('writing_task_profiles');
      }
    }

    const blockMap = new Map<string, string>();
    for (const row of arr<Row>('output_blocks')) {
      const mappedOutput = typeof row.outputId === 'string' ? outputMap.get(row.outputId) : undefined;
      if (!mappedOutput) {
        report.unmapped('output_blocks', str(row.id, 'output_blocks'), '所属输出不在包内');
        markSkipped('output_blocks');
        continue;
      }
      const snapshotId = typeof row.resolvedProfileSnapshotId === 'string'
        ? (snapshotMap.get(row.resolvedProfileSnapshotId) ?? null)
        : null;
      const [block] = await tx.insert(outputBlocks).values({
        ownerId,
        outputId: mappedOutput,
        projectId: newProjectId,
        ordinal: intOr(row.ordinal, 1),
        blockType: String(row.blockType ?? 'section'),
        title: str(row.title),
        content: str(row.content),
        plainText: str(row.plainText),
        structured: (row.structured as never) ?? {},
        contentVersion: intOr(row.contentVersion, 1),
        resolvedProfileSnapshotId: snapshotId,
        sourceRefs: (row.sourceRefs as never) ?? [],
        createdBy: str(row.createdBy, 'user'),
        confirmedBy: strOrNull(row.confirmedBy),
        turnId: null,
        contentHash: str(row.contentHash),
      }).onConflictDoNothing().returning({ id: outputBlocks.id });
      if (block) {
        if (typeof row.id === 'string') blockMap.set(row.id, block.id);
        bump('output_blocks');
        markImported('output_blocks');
      } else {
        report.conflict(`输出 ${mappedOutput} 的块 (ordinal ${intOr(row.ordinal, 1)}, v${intOr(row.contentVersion, 1)}) 已存在，未覆盖`);
        markSkipped('output_blocks');
      }
    }

    // 输出只保留「当前展示指针」；快照写入完成后再回填，避免指向旧 id。
    for (const item of pendingLatestProfile) {
      const mapped = snapshotMap.get(String(item.oldSnapshotId));
      if (!mapped) {
        report.unmapped('writing_outputs', item.outputId, '最新 Profile 快照不在包内，展示指针置空');
        continue;
      }
      await tx.update(writingOutputs)
        .set({ latestResolvedProfileId: mapped })
        .where(eq(writingOutputs.id, item.outputId));
    }

    // ── P11.2 规则适用范围 / 工具注册与选用 / 工作流 ─────────────────
    const ownerRuleIds = new Set(
      (await tx.select({ id: rules.id }).from(rules).where(eq(rules.ownerId, ownerId))).map((row) => row.id),
    );
    for (const row of arr<Row>('rule_applicabilities')) {
      const sourceId = str(row.id, 'rule_applicabilities');
      const ruleId = str(row.ruleId);
      const isOwnerRow = typeof row.ownerId === 'string';
      if (!isOwnerRow) {
        report.note(`规则适用范围 ${ruleId} 属系统内置，由平台维护，不随包迁移`);
        markSkipped('rule_applicabilities');
        continue;
      }
      // 预置规则以稳定 key 记录，自定义规则是 rules.id（uuid）；uuid 找不到即未映射。
      const looksUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ruleId);
      if (looksUuid && !ownerRuleIds.has(ruleId)) {
        report.unmapped('rule_applicabilities', sourceId, '规则不在本账号规则库，适用范围未迁移');
        markSkipped('rule_applicabilities');
        continue;
      }
      const [applied] = await tx.insert(ruleApplicabilities).values({
        ownerId,
        ruleId,
        formScope: (row.formScope as string[]) ?? [],
        purposeScope: (row.purposeScope as string[]) ?? [],
        channelScope: (row.channelScope as string[]) ?? [],
        stageScope: (row.stageScope as string[]) ?? [],
        strength: String(row.strength ?? 'soft'),
        sourceType: String(row.sourceType ?? 'author'),
        contentHash: str(row.contentHash),
        version: str(row.version, '1'),
        canDisable: row.canDisable === undefined ? true : Boolean(row.canDisable),
        conflictNote: str(row.conflictNote),
      }).onConflictDoNothing().returning({ id: ruleApplicabilities.id });
      if (applied) {
        bump('rule_applicabilities');
        markImported('rule_applicabilities');
      } else {
        markSkipped('rule_applicabilities');
      }
    }

    for (const row of arr<Row>('tool_definitions')) {
      const [tool] = await tx.insert(toolDefinitions).values({
        ownerId,
        toolKey: str(row.toolKey, 'imported-tool'),
        version: str(row.version, '1'),
        displayName: str(row.displayName),
        formScope: (row.formScope as string[]) ?? [],
        purposeScope: (row.purposeScope as string[]) ?? [],
        channelScope: (row.channelScope as string[]) ?? [],
        stageScope: (row.stageScope as string[]) ?? [],
        minDriveLevel: intOr(row.minDriveLevel, 0),
        costLevel: String(row.costLevel ?? 'none'),
        usesLlm: Boolean(row.usesLlm),
        hasSideEffect: Boolean(row.hasSideEffect),
        inputSchema: (row.inputSchema as never) ?? {},
        outputSchema: (row.outputSchema as never) ?? {},
        failureFallback: str(row.failureFallback),
      }).onConflictDoNothing().returning({ id: toolDefinitions.id });
      if (tool) {
        bump('tool_definitions');
        markImported('tool_definitions');
      } else {
        report.conflict(`工具定义 ${str(row.toolKey)}@${str(row.version, '1')} 已存在，未覆盖`);
        markSkipped('tool_definitions');
      }
    }

    for (const row of arr<Row>('workflow_definitions')) {
      const [workflow] = await tx.insert(workflowDefinitions).values({
        ownerId,
        workflowKey: str(row.workflowKey, 'imported-workflow'),
        version: str(row.version, '1'),
        formScope: (row.formScope as string[]) ?? [],
        stageSequence: (row.stageSequence as string[]) ?? [],
        outputSchemaVersion: str(row.outputSchemaVersion),
      }).onConflictDoNothing().returning({ id: workflowDefinitions.id });
      if (workflow) {
        bump('workflow_definitions');
        markImported('workflow_definitions');
      } else {
        report.conflict(`工作流定义 ${str(row.workflowKey)}@${str(row.version, '1')} 已存在，未覆盖`);
        markSkipped('workflow_definitions');
      }
    }

    for (const row of arr<Row>('tool_selections')) {
      const sourceId = str(row.id, 'tool_selections');
      const snapshotId = typeof row.snapshotId === 'string' ? snapshotMap.get(row.snapshotId) : undefined;
      if (!snapshotId) {
        report.unmapped('tool_selections', sourceId, '所属解析快照不在包内');
        markSkipped('tool_selections');
        continue;
      }
      const [selection] = await tx.insert(toolSelections).values({
        ownerId,
        projectId: newProjectId,
        snapshotId,
        toolKey: str(row.toolKey, 'unknown'),
        version: str(row.version, '1'),
        reason: str(row.reason),
      }).onConflictDoNothing().returning({ id: toolSelections.id });
      if (selection) {
        bump('tool_selections');
        markImported('tool_selections');
      } else {
        report.conflict(`快照 ${snapshotId} 的工具 ${str(row.toolKey)} 已存在，未覆盖`);
        markSkipped('tool_selections');
      }
    }

    // ── P11.4a 关系端点：按关系与目标重映射，包外目标写进报告 ────────
    const endpointMap = new Map<string, string>();
    for (const row of arr<Row>('relation_endpoints')) {
      const sourceId = str(row.id, 'relation_endpoints');
      const relationId = typeof row.relationId === 'string' ? relationMap.get(row.relationId) : undefined;
      if (!relationId) {
        report.unmapped('relation_endpoints', sourceId, '所属关系未重建（一端在包外）');
        markSkipped('relation_endpoints');
        continue;
      }
      const targetKind = str(row.targetKind, 'idea_card');
      const oldTargetId = str(row.targetId);
      const targetLookup =
        targetKind === 'idea_card' ? ideaMap
          : targetKind === 'knowledge_source' ? knowledgeMap
            : targetKind === 'message' ? messageMap
              : targetKind === 'output_block' ? blockMap
                : null;
      const newTarget = targetLookup ? targetLookup.get(oldTargetId) : undefined;
      if (!newTarget) {
        const snapshotText = str(row.snapshotText);
        report.externalEndpoint({
          relationId: str(row.relationId),
          side: str(row.side, 'from'),
          targetKind,
          targetId: oldTargetId,
          targetProjectId: strOrNull(row.targetProjectId),
          contentDigest: sha256(snapshotText).slice(0, 12),
          confirmed: false,
        });
        report.note(`端点 ${sourceId}（${targetKind}）目标不在包内，仅保留摘要，导入后需人工重连`);
        markSkipped('relation_endpoints');
        continue;
      }
      const [endpoint] = await tx.insert(relationEndpoints).values({
        ownerId,
        projectId: newProjectId,
        relationId,
        side: str(row.side, 'from'),
        targetKind,
        targetId: newTarget,
        targetProjectId: newProjectId,
        sourceRef: str(row.sourceRef),
        versionId: null,
        contentHash: str(row.contentHash),
        offset: typeof row.offset === 'number' ? row.offset : null,
        length: typeof row.length === 'number' ? row.length : null,
        snapshotText: str(row.snapshotText),
      }).onConflictDoNothing().returning({ id: relationEndpoints.id });
      if (endpoint) {
        if (typeof row.id === 'string') endpointMap.set(row.id, endpoint.id);
        bump('relation_endpoints');
        markImported('relation_endpoints');
      } else {
        markImported('relation_endpoints');
      }
    }

    // 关系的 from/to 端点指针：优先用重映射后的端点，否则留空（由触发器补齐的思想卡端点仍有效）。
    if (relationMap.size > 0) {
      const newRelationIds = [...relationMap.values()];
      const endpointRows = await tx.select({
        id: relationEndpoints.id,
        relationId: relationEndpoints.relationId,
        side: relationEndpoints.side,
      }).from(relationEndpoints).where(inArray(relationEndpoints.relationId, newRelationIds));
      const byRelation = new Map<string, { from?: string; to?: string }>();
      for (const row of endpointRows) {
        const slot = byRelation.get(row.relationId) ?? {};
        if (row.side === 'from') slot.from = row.id;
        else slot.to = row.id;
        byRelation.set(row.relationId, slot);
      }
      for (const [, newRelationId] of relationMap) {
        const slot = byRelation.get(newRelationId);
        if (!slot) continue;
        await tx.update(ideaRelations).set({
          fromEndpointId: slot.from ?? null,
          toEndpointId: slot.to ?? null,
        }).where(eq(ideaRelations.id, newRelationId));
      }
    }

    // ── P10.2 沉淀候选：投影到新章节/输出；来源不明则写报告 ──────────
    for (const row of arr<Row>('asset_extraction_suggestions')) {
      const sourceId = str(row.id, 'asset_extraction_suggestions');
      const chapterId = typeof row.chapterId === 'string' ? chapterMap.get(row.chapterId) : undefined;
      if (!chapterId) {
        report.sourceUnverified('asset_extraction_suggestions', sourceId, '来源章节不在包内，候选未导入');
        markSkipped('asset_extraction_suggestions');
        continue;
      }
      const outputId = typeof row.outputId === 'string' ? (outputMap.get(row.outputId) ?? null) : null;
      const blockId = typeof row.blockId === 'string' ? (blockMap.get(row.blockId) ?? null) : null;
      const generationSnapshotId = typeof row.generationSnapshotId === 'string'
        ? (snapshotMap.get(row.generationSnapshotId) ?? null)
        : null;
      const sourceVersionId = typeof row.sourceVersionId === 'string'
        ? (chapterVersionMap.get(row.sourceVersionId) ?? null)
        : null;
      if (!row.contentHash) {
        report.sourceUnverified('asset_extraction_suggestions', sourceId, '缺少内容哈希，来源待核验');
      }
      await tx.insert(assetExtractionSuggestions).values({
        ownerId,
        projectId: newProjectId,
        chapterId,
        quote: str(row.quote),
        segmentOffset: typeof row.segmentOffset === 'number' ? row.segmentOffset : null,
        segmentLength: typeof row.segmentLength === 'number' ? row.segmentLength : null,
        objectType: str(row.objectType, 'claim'),
        content: str(row.content),
        category: str(row.category),
        dedupeKey: str(row.dedupeKey),
        status: String(row.status ?? 'pending'),
        reason: str(row.reason),
        sourceChapterTitle: str(row.sourceChapterTitle),
        turnId: null,
        sourceVersionId,
        contentHash: strOrNull(row.contentHash),
        offset: typeof row.offset === 'number' ? row.offset : null,
        length: typeof row.length === 'number' ? row.length : null,
        dedupeHash: strOrNull(row.dedupeHash),
        outputId,
        blockId,
        sourceKind: strOrNull(row.sourceKind),
        generationSource: strOrNull(row.generationSource),
        generationSnapshotId,
      });
      bump('asset_extraction_suggestions');
      markImported('asset_extraction_suggestions');
    }

    // ── P11.5 评价结果与盲评：准则按 level/key/version 重连 ──────────
    const rubricRows = await tx.select({
      id: evaluationRubrics.id,
      ownerId: evaluationRubrics.ownerId,
      level: evaluationRubrics.level,
      rubricKey: evaluationRubrics.rubricKey,
      version: evaluationRubrics.version,
    }).from(evaluationRubrics).where(or(eq(evaluationRubrics.ownerId, ownerId), isNull(evaluationRubrics.ownerId)));
    const rubricByKey = new Map<string, string>();
    for (const row of rubricRows) {
      rubricByKey.set(`${row.level}:${row.rubricKey}:${row.version}`, row.id);
    }

    for (const row of arr<Row>('evaluation_results')) {
      const sourceId = str(row.id, 'evaluation_results');
      const outputId = typeof row.outputId === 'string' ? outputMap.get(row.outputId) : undefined;
      if (!outputId) {
        report.unmapped('evaluation_results', sourceId, '所属输出不在包内');
        markSkipped('evaluation_results');
        continue;
      }
      const ref = row.rubricRef as { level?: unknown; rubricKey?: unknown; version?: unknown } | null;
      const rubricId = ref && typeof ref.level === 'string' && typeof ref.rubricKey === 'string' && typeof ref.version === 'number'
        ? rubricByKey.get(`${ref.level}:${ref.rubricKey}:${ref.version}`)
        : undefined;
      if (!rubricId) {
        report.unmapped('evaluation_results', sourceId, '评价准则未在本账号登记，结果未导入');
        markSkipped('evaluation_results');
        continue;
      }
      await tx.insert(evaluationResults).values({
        ownerId,
        projectId: newProjectId,
        outputId,
        blockId: typeof row.blockId === 'string' ? (blockMap.get(row.blockId) ?? null) : null,
        snapshotId: typeof row.snapshotId === 'string' ? (snapshotMap.get(row.snapshotId) ?? null) : null,
        rubricId,
        criterionKey: str(row.criterionKey, 'unknown'),
        source: String(row.source ?? 'author'),
        resultText: str(row.resultText),
        verdict: String(row.verdict ?? 'warn'),
        evidenceRefs: (row.evidenceRefs as string[]) ?? [],
      });
      bump('evaluation_results');
      markImported('evaluation_results');
    }

    const groupMap = new Map<string, string>();
    for (const row of arr<Row>('blind_reviews')) {
      const sourceId = str(row.id, 'blind_reviews');
      const outputId = typeof row.outputId === 'string' ? outputMap.get(row.outputId) : undefined;
      if (!outputId) {
        report.unmapped('blind_reviews', sourceId, '所属输出不在包内');
        markSkipped('blind_reviews');
        continue;
      }
      const oldGroup = str(row.pairedGroupId);
      let newGroup = groupMap.get(oldGroup);
      if (!newGroup) {
        newGroup = randomUUID();
        groupMap.set(oldGroup, newGroup);
      }
      await tx.insert(blindReviews).values({
        ownerId,
        projectId: newProjectId,
        pairedGroupId: newGroup,
        outputId,
        reviewerAlias: str(row.reviewerAlias, '匿名'),
        source: String(row.source ?? 'author'),
        scoresJson: (row.scoresJson as never) ?? {},
        notes: str(row.notes),
      });
      bump('blind_reviews');
      markImported('blind_reviews');
    }
    if (groupMap.size > 0) {
      report.note('盲评配对组在导入后重建了新组 id，样本独立性不变');
    }

    return { ok: true as const, projectId: newProjectId, counts, report: report.finish(newProjectId) };
  });
}
