import 'server-only';
import { and, eq, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { ruleApplicabilities, toolDefinitions, workflowDefinitions } from '@/lib/db/schema';
import { listEnabledRules } from '@/lib/repo/rules';
import { type RuleStage } from '@/lib/standard/rules';
import type { WritingTaskProfile, SnapshotRule } from '@/lib/p11/profile';

/**
 * P11.2 规则解析器。先取 listEnabledRules 的真实启用集，再按适用范围过滤。
 * 种子由 ensureP11Catalog 按作者惰性写入：从未启用 P11.2 的作者解析结果为空，
 * 保持 P11.1 的快照行为；已启用后无 applicability 行的旧规则按全范围 soft 生效。
 */

export type RuleSource = 'system' | 'book' | 'author' | 'channel';
export type RuleStrength = 'hard' | 'soft';

export type EffectiveRule = {
  id: string;
  name: string;
  strength: RuleStrength;
  source: RuleSource;
  reason: string;
  version: string;
  contentHash: string;
  canDisable: boolean;
};

export type RuleConflict = { ruleId: string; note: string };

export type RuleResolution = {
  effective: EffectiveRule[];
  conflicts: RuleConflict[];
  counts: { enabled: number; effective: number; systemHard: number };
};

/** 适用范围为空数组表示全适用；非空必须命中当前值。 */
export function scopeMatches(scope: string[], value: string | null | undefined): boolean {
  if (scope.length === 0) return true;
  return value !== null && value !== undefined && scope.includes(value);
}

/** 形态/目的/渠道/阶段任一维度不匹配即跳过该规则。 */
export function ruleScopeMatches(
  app: {
    formScope: string[];
    purposeScope: string[];
    channelScope: string[];
    stageScope: string[];
  },
  profile: WritingTaskProfile,
  stage: RuleStage,
): boolean {
  const purposes = [profile.primaryPurpose, profile.secondaryPurpose].filter(
    (v): v is NonNullable<typeof v> => v !== undefined,
  );
  return (
    scopeMatches(app.formScope, profile.contentForm) &&
    (app.purposeScope.length === 0 || purposes.some((p) => app.purposeScope.includes(p))) &&
    scopeMatches(app.channelScope, profile.channelFamily) &&
    scopeMatches(app.stageScope, stage)
  );
}

/** 系统硬规则展示名；只用于界面说明，规则本体仍在 applicability 行里。 */
const SYSTEM_RULE_NAMES: Record<string, string> = {
  'sys-source-truth': '来源与数据必须真实可核验',
  'sys-author-voice': '作者原话逐字保留',
  'sys-core-signoff': '核心规则由作者签字',
};

const SOFT_RULE_NAMES: Record<string, string> = {
  'form-longform-structure': '长文按章节递进，删一章露缺口',
  'form-spoken-duration': '口播按秒排布并控制时长与节奏',
  'form-course-align': '课程目标—教学—评价三者对齐',
  'form-research-citation': '研究文稿逐条核验引用与边界',
  'purpose-convert-cta': '转化目的写清价值承诺与行动路径',
  'channel-shortvideo-hook': '短视频开场给出明确钩子',
};

/** 系统硬安全规则 + 形态/目的/渠道软规则的种子；按作者维度写入，避免全局污染。 */
export const RULE_SEEDS: Array<{
  ruleId: string;
  formScope: string[];
  purposeScope: string[];
  channelScope: string[];
  stageScope: string[];
  strength: RuleStrength;
  sourceType: RuleSource;
  version: string;
  contentHash: string;
  canDisable: boolean;
  conflictNote: string;
}> = [
  {
    ruleId: 'sys-source-truth', formScope: [], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'hard', sourceType: 'system', version: '1', contentHash: 'sys-source-truth@1',
    canDisable: false, conflictNote: '系统安全规则：禁止编造出处、数据与原话，作者偏好不可覆盖。',
  },
  {
    ruleId: 'sys-author-voice', formScope: [], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'hard', sourceType: 'system', version: '1', contentHash: 'sys-author-voice@1',
    canDisable: false, conflictNote: '系统安全规则：作者原话必须逐字保留，改写请求不可覆盖。',
  },
  {
    ruleId: 'sys-core-signoff', formScope: [], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'hard', sourceType: 'system', version: '1', contentHash: 'sys-core-signoff@1',
    canDisable: false, conflictNote: '系统安全规则：核心规则由作者签字，模型判定不可替代。',
  },
  {
    ruleId: 'form-longform-structure', formScope: ['long_form'], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'form-longform@1',
    canDisable: true, conflictNote: '',
  },
  {
    ruleId: 'form-spoken-duration', formScope: ['spoken_script'], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'form-spoken@1',
    canDisable: true, conflictNote: '',
  },
  {
    ruleId: 'form-course-align', formScope: ['course'], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'form-course@1',
    canDisable: true, conflictNote: '',
  },
  {
    ruleId: 'form-research-citation', formScope: ['research_document'], purposeScope: [], channelScope: [], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'form-research@1',
    canDisable: true, conflictNote: '',
  },
  {
    ruleId: 'purpose-convert-cta', formScope: [], purposeScope: ['convert'], channelScope: [], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'purpose-convert@1',
    canDisable: true, conflictNote: '',
  },
  {
    ruleId: 'channel-shortvideo-hook', formScope: [], purposeScope: [], channelScope: ['short_video'], stageScope: [],
    strength: 'soft', sourceType: 'system', version: '1', contentHash: 'channel-shortvideo@1',
    canDisable: true, conflictNote: '',
  },
  // P12 选题阶段：复用同一套规则库，只声明适用阶段，不复制规则正文（DEC-05）。
  {
    ruleId: 'claim', formScope: [], purposeScope: [], channelScope: [],
    stageScope: ['topic_evaluation', 'topic_development', 'outline'],
    strength: 'soft', sourceType: 'book', version: '1', contentHash: 'claim@topic-v1',
    canDisable: true, conflictNote: '问题意识：选题必须落到可反驳的具体问题。',
  },
  {
    ruleId: 'evidence', formScope: [], purposeScope: [], channelScope: [],
    stageScope: ['topic_evaluation', 'research', 'review'],
    strength: 'soft', sourceType: 'book', version: '1', contentHash: 'evidence@topic-v1',
    canDisable: true, conflictNote: '证据基础：缺口要写成待研究问题，不能编造。',
  },
  {
    ruleId: 'framework', formScope: [], purposeScope: [], channelScope: [],
    stageScope: ['topic_development', 'outline'],
    strength: 'soft', sourceType: 'book', version: '1', contentHash: 'framework@topic-v1',
    canDisable: true, conflictNote: '延展空间：判断选题能否支撑目标体量。',
  },
];

/** 幂等写入规则种子；onConflictDoNothing 保护作者已改过的行。 */
export async function ensureRuleCatalog(ownerId: string): Promise<void> {
  await db
    .insert(ruleApplicabilities)
    .values(
      RULE_SEEDS.map((seed) => ({
        ownerId,
        ruleId: seed.ruleId,
        formScope: seed.formScope,
        purposeScope: seed.purposeScope,
        channelScope: seed.channelScope,
        stageScope: seed.stageScope,
        strength: seed.strength,
        sourceType: seed.sourceType,
        version: seed.version,
        contentHash: seed.contentHash,
        canDisable: seed.canDisable,
        conflictNote: seed.conflictNote,
      })),
    )
    .onConflictDoNothing();
}

/** 该作者是否已经启用 P11.2 配置（有任一规则适用范围行）。 */
export async function hasRuleCatalog(ownerId: string): Promise<boolean> {
  const rows = await db
    .select({ id: ruleApplicabilities.id })
    .from(ruleApplicabilities)
    .where(eq(ruleApplicabilities.ownerId, ownerId))
    .limit(1);
  return rows.length > 0;
}

/** 判断某条规则是否被标记为系统硬规则且不可关闭。 */
export async function isSystemHardRule(ownerId: string, ruleId: string): Promise<boolean> {
  const rows = await db
    .select({ strength: ruleApplicabilities.strength, sourceType: ruleApplicabilities.sourceType, canDisable: ruleApplicabilities.canDisable })
    .from(ruleApplicabilities)
    .where(
      and(
        eq(ruleApplicabilities.ownerId, ownerId),
        eq(ruleApplicabilities.ruleId, ruleId),
      ),
    )
    .limit(1);
  const app = rows[0];
  return Boolean(app && app.sourceType === 'system' && app.strength === 'hard' && !app.canDisable);
}

/** 作者请求关闭硬规则时明确拒绝，不允许普通偏好覆盖。 */
export async function assertRuleDisableAllowed(ownerId: string, ruleId: string): Promise<void> {
  if (await isSystemHardRule(ownerId, ruleId)) {
    throw new Error('系统硬安全规则不可关闭：这条规则不能被普通偏好或工具覆盖');
  }
}

export type ResolveRulesInput = {
  ownerId: string;
  projectId: string;
  profile: WritingTaskProfile;
  stage?: RuleStage;
};

/** 真正解析：已启用 P11.2 才读启用集；未启用直接返回空，保持 P11.1 行为。 */
export async function resolveRules(input: ResolveRulesInput): Promise<RuleResolution> {
  const { ownerId, projectId, profile } = input;
  const stage: RuleStage = input.stage ?? 'draft';
  if (!(await hasRuleCatalog(ownerId))) {
    return { effective: [], conflicts: [], counts: { enabled: 0, effective: 0, systemHard: 0 } };
  }
  const enabled = await listEnabledRules(ownerId, projectId);
  const apps = await db
    .select()
    .from(ruleApplicabilities)
    .where(eq(ruleApplicabilities.ownerId, ownerId));
  const appByRule = new Map(apps.map((a) => [a.ruleId, a]));
  const enabledIds = new Set(enabled.map((r) => r.id));
  const effective: EffectiveRule[] = [];
  const conflicts: RuleConflict[] = [];

  for (const rule of enabled) {
    const app = appByRule.get(rule.id);
    if (app && !ruleScopeMatches(app, profile, stage)) continue;
    effective.push({
      id: rule.id,
      name: rule.name,
      strength: (app?.strength as RuleStrength | undefined) ?? 'soft',
      source: (app?.sourceType as RuleSource | undefined) ?? 'author',
      reason: app
        ? `形态/目的/渠道/阶段适用范围命中（版本 ${app.version}）`
        : '旧规则未配置适用范围，按当前行为全范围生效',
      version: app?.version ?? 'legacy',
      contentHash: app?.contentHash ?? '',
      canDisable: app?.canDisable ?? true,
    });
    if (app?.conflictNote) conflicts.push({ ruleId: rule.id, note: app.conflictNote });
  }

  // 系统硬规则即使规则库里没有对应条目也始终纳入；作者在规则库关闭了也标不可覆盖。
  let systemHard = 0;
  for (const app of apps) {
    if (app.sourceType !== 'system' || app.strength !== 'hard') continue;
    systemHard += 1;
    if (!ruleScopeMatches(app, profile, stage)) continue;
    if (!effective.some((r) => r.id === app.ruleId)) {
      effective.push({
        id: app.ruleId,
        name: SYSTEM_RULE_NAMES[app.ruleId] ?? app.ruleId,
        strength: 'hard',
        source: 'system',
        reason: '系统硬安全规则，始终生效且不可关闭',
        version: app.version,
        contentHash: app.contentHash,
        canDisable: false,
      });
    }
    if (enabledIds.has(app.ruleId) === false && !app.conflictNote) {
      conflicts.push({ ruleId: app.ruleId, note: '系统硬安全规则不可由作者偏好关闭，已强制加载。' });
    }
    if (app.conflictNote && !conflicts.some((c) => c.ruleId === app.ruleId)) {
      conflicts.push({ ruleId: app.ruleId, note: app.conflictNote });
    }
  }

  // 软规则种子在规则库没有对应条目时按 scope 单独生效，驱动形态/目的切换的真实变化。
  for (const app of apps) {
    if (app.sourceType !== 'system' || app.strength !== 'soft' || enabledIds.has(app.ruleId)) continue;
    if (!ruleScopeMatches(app, profile, stage)) continue;
    effective.push({
      id: app.ruleId,
      name: SOFT_RULE_NAMES[app.ruleId] ?? app.ruleId,
      strength: 'soft',
      source: 'system',
      reason: '按内容形态/目的/渠道动态命中',
      version: app.version,
      contentHash: app.contentHash,
      canDisable: app.canDisable,
    });
  }

  return {
    effective,
    conflicts,
    counts: { enabled: enabled.length, effective: effective.length, systemHard },
  };
}

/** 把解析结果压成快照 rules_json 的稳定形状。 */
export function toSnapshotRules(resolution: RuleResolution): SnapshotRule[] {
  return resolution.effective.map((rule) => ({
    id: rule.id,
    version: rule.version,
    contentHash: rule.contentHash,
    strength: rule.strength,
    reason: rule.reason,
  }));
}

/** 取该形态的工作流与输出 Schema 版本；无定义时回退到 taxonomy 默认。 */
export async function resolveWorkflow(
  ownerId: string,
  contentForm: string,
): Promise<{ workflowVersion: string; outputSchemaVersion: string }> {
  const rows = await db
    .select()
    .from(workflowDefinitions)
    .where(
      or(eq(workflowDefinitions.ownerId, ownerId), isNull(workflowDefinitions.ownerId)),
    );
  const match = rows.find((w) => w.formScope.length === 0 || w.formScope.includes(contentForm));
  if (!match) return { workflowVersion: 'p11.1-default', outputSchemaVersion: `p11.1:${contentForm}` };
  return {
    workflowVersion: `${match.workflowKey}@${match.version}`,
    outputSchemaVersion: match.outputSchemaVersion || `p11.1:${contentForm}`,
  };
}

/** 供 check 脚本清理：删除某作者的全部 P11.2 配置（不碰其他作者）。 */
export async function deleteP11Catalog(ownerId: string): Promise<void> {
  await db.delete(ruleApplicabilities).where(eq(ruleApplicabilities.ownerId, ownerId));
  await db.delete(toolDefinitions).where(eq(toolDefinitions.ownerId, ownerId));
  await db.delete(workflowDefinitions).where(eq(workflowDefinitions.ownerId, ownerId));
}
