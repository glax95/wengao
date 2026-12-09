import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  projectRules,
  projects,
  ruleJudgments,
  rules,
  type RuleJudgmentRow,
  type RuleRow,
} from '@/lib/db/schema';
import { DEFAULT_RULES } from '@/lib/standard/default-rules';
import {
  toEditorialRule,
  type ProjectRule,
  type RuleRecord,
  type RuleStage,
} from '@/lib/standard/rules';

/**
 * 规则仓储。作者拥有规则库，每本书独立选择启停。
 * 默认八条只在首次进入时写入，之后引擎只读这里，不再读常量表。
 */

function mapRule(row: RuleRow): RuleRecord {
  return {
    ...toEditorialRule(row),
    uuid: row.id,
    builtIn: row.builtIn,
    position: row.position,
  };
}

/** 首次使用时把预置规则写进作者自己的规则库；已有规则原样保留。 */
export async function ensureRuleLibrary(ownerId: string): Promise<void> {
  const existing = await db
    .select({ key: rules.key })
    .from(rules)
    .where(eq(rules.ownerId, ownerId));
  const have = new Set(existing.map((r) => r.key));
  const missing = DEFAULT_RULES.filter((rule) => !have.has(rule.id)).map((rule, i) => ({
    ownerId,
    key: rule.id,
    name: rule.name,
    ruleText: rule.rule,
    plain: rule.plain,
    checkText: rule.check,
    origin: rule.origin,
    stage: rule.stage,
    ask: rule.ask,
    builtIn: true,
    position: i,
  }));
  if (missing.length > 0) await db.insert(rules).values(missing).onConflictDoNothing();
}

/** 列出作者规则库里的全部规则，按自定义排序。 */
export async function listOwnerRules(ownerId: string): Promise<RuleRecord[]> {
  const rows = await db
    .select()
    .from(rules)
    .where(eq(rules.ownerId, ownerId))
    .orderBy(asc(rules.position), asc(rules.createdAt));
  return rows.map(mapRule);
}

/**
 * 新项目只把预置规则置为启用。自定义规则属于作者的规则库，
 * 但每本书独立选择：别书新增的规则不会自动进这本书，要在规则页显式启用。
 */
export async function initializeProjectRules(ownerId: string, projectId: string): Promise<void> {
  await ensureRuleLibrary(ownerId);
  await assertOwnerProject(ownerId, projectId);

  const linked = await db
    .select({ ruleId: projectRules.ruleId })
    .from(projectRules)
    .where(eq(projectRules.projectId, projectId));
  const have = new Set(linked.map((l) => l.ruleId));
  const all = await listOwnerRules(ownerId);
  const missing = all
    .filter((rule) => rule.builtIn && !have.has(rule.uuid))
    .map((rule) => ({
      projectId,
      ruleId: rule.uuid,
      enabled: true,
      position: rule.position,
    }));
  if (missing.length > 0) await db.insert(projectRules).values(missing).onConflictDoNothing();
}

/** 规则管理页用：作者的全部规则 + 本书启停状态（未关联显示为关闭）。 */
export async function listProjectRules(ownerId: string, projectId: string): Promise<ProjectRule[]> {
  await initializeProjectRules(ownerId, projectId);
  const all = await listOwnerRules(ownerId);
  const links = await db
    .select({ ruleId: projectRules.ruleId, enabled: projectRules.enabled })
    .from(projectRules)
    .where(eq(projectRules.projectId, projectId));
  const enabled = new Map(links.map((l) => [l.ruleId, l.enabled]));
  return all.map((rule) => ({ ...rule, enabled: enabled.get(rule.uuid) ?? false }));
}

/**
 * 引擎只拿启用规则。没有关联记录的旧项目按预置规则处理，
 * 绝不把作者在其他书里新增的自定义规则偷偷带进来。
 */
export async function listEnabledRules(
  ownerId: string,
  projectId: string,
  ensure = true,
): Promise<RuleRecord[]> {
  if (ensure) await initializeProjectRules(ownerId, projectId);
  const all = await listOwnerRules(ownerId);
  if (all.length === 0) return [];
  const links = await db
    .select({ ruleId: projectRules.ruleId, enabled: projectRules.enabled })
    .from(projectRules)
    .where(eq(projectRules.projectId, projectId));
  if (links.length === 0) return all.filter((rule) => rule.builtIn);
  const enabled = new Set(links.filter((l) => l.enabled).map((l) => l.ruleId));
  return all.filter((rule) => enabled.has(rule.uuid));
}

/** 工作台一次取多本书的启用规则，避免逐本查询。 */
export async function enabledRulesByProject(
  ownerId: string,
  projectIds: string[],
): Promise<Map<string, RuleRecord[]>> {
  const result = new Map<string, RuleRecord[]>();
  if (projectIds.length === 0) return result;
  await ensureRuleLibrary(ownerId);
  const all = await listOwnerRules(ownerId);
  const links = await db
    .select()
    .from(projectRules)
    .where(inArray(projectRules.projectId, projectIds));
  for (const projectId of projectIds) {
    const projectLinks = links.filter((l) => l.projectId === projectId);
    if (projectLinks.length === 0) {
      result.set(projectId, all.filter((rule) => rule.builtIn));
      continue;
    }
    const enabled = new Set(projectLinks.filter((l) => l.enabled).map((l) => l.ruleId));
    result.set(projectId, all.filter((rule) => enabled.has(rule.uuid)));
  }
  return result;
}

async function assertOwnerRule(ownerId: string, ruleUuid: string): Promise<RuleRow> {
  const rows = await db
    .select()
    .from(rules)
    .where(and(eq(rules.id, ruleUuid), eq(rules.ownerId, ownerId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error('找不到这条规则');
  return row;
}

async function assertOwnerProject(ownerId: string, projectId: string): Promise<void> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  if (!rows[0]) throw new Error('找不到这本稿子');
}

/** 设置某条规则在一本书里是否启用；未关联时补一行。 */
export async function setRuleEnabled(
  ownerId: string,
  projectId: string,
  ruleUuid: string,
  enabled: boolean,
): Promise<void> {
  await assertOwnerProject(ownerId, projectId);
  await assertOwnerRule(ownerId, ruleUuid);
  await db
    .insert(projectRules)
    .values({ projectId, ruleId: ruleUuid, enabled, position: 0 })
    .onConflictDoUpdate({
      target: [projectRules.projectId, projectRules.ruleId],
      set: { enabled },
    });
}

export type CustomRuleInput = {
  name: string;
  rule: string;
  check: string;
  plain?: string;
  origin?: string;
  stage?: RuleStage;
  ask?: string[];
};

/** 新增一条作者自定义规则，并在这本书里默认启用。 */
export async function createCustomRule(
  ownerId: string,
  projectId: string,
  input: CustomRuleInput,
): Promise<void> {
  await assertOwnerProject(ownerId, projectId);
  const max = await db
    .select({ value: sql<number>`coalesce(max(${rules.position}), 0)` })
    .from(rules)
    .where(eq(rules.ownerId, ownerId));
  const inserted = await db
    .insert(rules)
    .values({
      ownerId,
      key: `custom-${randomUUID()}`,
      name: input.name,
      ruleText: input.rule,
      checkText: input.check,
      plain: input.plain ?? '',
      origin: input.origin || '作者自定义',
      stage: input.stage ?? 'draft',
      ask: input.ask ?? [],
      builtIn: false,
      position: Number(max[0]?.value ?? 0) + 1,
    })
    .returning();
  const rule = inserted[0];
  if (!rule) throw new Error('新建规则失败：数据库没有返回记录');
  await db.insert(projectRules).values({ projectId, ruleId: rule.id, enabled: true });
}

/** 修改自定义规则；预置规则拒绝改名，只能开关。 */
export async function updateCustomRule(
  ownerId: string,
  ruleUuid: string,
  input: CustomRuleInput,
): Promise<void> {
  const rule = await assertOwnerRule(ownerId, ruleUuid);
  if (rule.builtIn) throw new Error('预置规则不能改名，只能开关；要改内容请新建自己的规则');
  await db
    .update(rules)
    .set({
      name: input.name,
      ruleText: input.rule,
      checkText: input.check,
      plain: input.plain ?? '',
      origin: input.origin || '作者自定义',
      stage: input.stage ?? 'draft',
      ask: input.ask ?? [],
    })
    .where(eq(rules.id, ruleUuid));
}

/** 删除自定义规则及其在本书的判定与启停关联；预置规则不可删。 */
export async function deleteCustomRule(ownerId: string, ruleUuid: string): Promise<void> {
  const rule = await assertOwnerRule(ownerId, ruleUuid);
  if (rule.builtIn) throw new Error('预置规则不能删除，只能关闭');
  await db.delete(ruleJudgments).where(eq(ruleJudgments.ruleId, ruleUuid));
  await db.delete(projectRules).where(eq(projectRules.ruleId, ruleUuid));
  await db.delete(rules).where(eq(rules.id, ruleUuid));
}

/** 取一本书的全部人工判定；先校验归属，审校页按规则 uuid 关联回证据。 */
export async function listRuleJudgments(
  ownerId: string,
  projectId: string,
): Promise<RuleJudgmentRow[]> {
  await assertOwnerProject(ownerId, projectId);
  return db.select().from(ruleJudgments).where(eq(ruleJudgments.projectId, projectId));
}

/** 保存作者为一条规则写下的 pass/fail 与证据；空证据不算通过。 */
export async function saveRuleJudgment(
  ownerId: string,
  projectId: string,
  ruleUuid: string,
  pass: boolean,
  evidence: string,
): Promise<void> {
  await assertOwnerProject(ownerId, projectId);
  await assertOwnerRule(ownerId, ruleUuid);
  await db
    .insert(ruleJudgments)
    .values({ projectId, ruleId: ruleUuid, pass, evidence, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [ruleJudgments.projectId, ruleJudgments.ruleId],
      set: { pass, evidence, updatedAt: new Date() },
    });
}

/** 删书时把规则关联与人工判定一起清掉；先校验归属，规则库属于作者不随书删除。 */
export async function deleteProjectRuleData(ownerId: string, projectId: string): Promise<void> {
  await assertOwnerProject(ownerId, projectId);
  await db.delete(ruleJudgments).where(eq(ruleJudgments.projectId, projectId));
  await db.delete(projectRules).where(eq(projectRules.projectId, projectId));
}
