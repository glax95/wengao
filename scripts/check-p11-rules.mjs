/**
 * P11.2 规则动态解析与 Tool Registry 回归（真库，自清理，不调模型）。
 * 覆盖：形态/目的/渠道切换真实改变规则与工具、硬规则不可关闭、冲突列出、
 * 工具按阶段/驾驶等级/预算选择且 skipped 有原因、快照冻结真实条数、
 * 未启用 P11.2 的作者保持空快照、owner 隔离。不读写真实作者配置。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP11Migrations } = await import('./p11-migrate.mjs');
const {
  ensureP11Catalog, selectTools,
} = await import('../lib/p11/tool-registry.ts');
const {
  resolveRules, assertRuleDisableAllowed, isSystemHardRule, deleteP11Catalog,
} = await import('../lib/p11/rule-resolver.ts');
const { buildDraftSpecCompat } = await import('../lib/p11/draft-spec-compat.ts');
const { createWritingOutput, createProfileVersion } = await import('../lib/repo/writing-outputs.ts');
const { getResolvedProfileSnapshot } = await import('../lib/repo/profile-snapshots.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();
const freshProject = crypto.randomUUID();

function profile(contentForm, primaryPurpose, channelFamily, extra = {}) {
  const conversion = primaryPurpose === 'convert'
    ? { valuePromise: '看得见的效率提升', callToAction: '预约咨询' }
    : {};
  return {
    contentForm, primaryPurpose, channelFamily,
    audience: { description: '回归读者' },
    constraints: { ...conversion },
    ...extra,
  };
}

try {
  await client.connect();
  await applyP11Migrations(client);
  for (const o of [owner, attacker]) {
    await client.query('insert into users (id) values ($1)', [o]);
  }
  for (const [pid, oid] of [[project, owner], [freshProject, attacker]]) {
    await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [pid, oid, 'P11.2 回归']);
  }

  // 1) 未启用 P11.2 的作者：解析为空，保持当前行为。
  const emptyResolution = await resolveRules({ ownerId: attacker, projectId: freshProject, profile: profile('long_form', 'share', 'general') });
  const emptyTools = await selectTools({ ownerId: attacker, profile: profile('long_form', 'share', 'general') });
  assert(emptyResolution.effective.length === 0 && emptyTools.selected.length === 0, '未启用目录时解析结果必须为空');
  ok('未启用 P11.2：规则/工具解析均为空（保持旧行为）');

  // 2) 惰性写入目录后，形态切换真实改变规则。
  await ensureP11Catalog(owner);
  const longRules = await resolveRules({ ownerId: owner, projectId: project, profile: profile('long_form', 'share', 'article_platform') });
  const spokenRules = await resolveRules({ ownerId: owner, projectId: project, profile: profile('spoken_script', 'convert', 'short_video') });
  assert(longRules.effective.some((r) => r.id === 'form-longform-structure'), '长文应加载章节递进规则');
  assert(!longRules.effective.some((r) => r.id === 'form-spoken-duration'), '长文不应加载口播时长规则');
  assert(spokenRules.effective.some((r) => r.id === 'form-spoken-duration'), '口播应加载时长规则');
  assert(spokenRules.effective.some((r) => r.id === 'purpose-convert-cta'), 'convert 目的应加载 CTA 规则');
  assert(spokenRules.effective.some((r) => r.id === 'channel-shortvideo-hook'), '短视频渠道应加载开场钩子规则');
  assert(!spokenRules.effective.some((r) => r.id === 'form-longform-structure'), '口播不应加载长文章节规则');
  assert(longRules.counts.effective !== spokenRules.counts.effective || longRules.effective.map((r) => r.id).join() !== spokenRules.effective.map((r) => r.id).join(), '切换形态/目的/渠道后生效规则应真实变化');
  ok(`形态切换：长文 ${longRules.counts.effective} 条 / 口播 ${spokenRules.counts.effective} 条规则真实变化`);

  // 3) 系统硬规则始终生效、不可关闭；冲突如实列出。
  assert(longRules.effective.some((r) => r.id === 'sys-source-truth' && r.strength === 'hard' && !r.canDisable), '系统硬规则必须始终生效且不可关闭');
  assert(longRules.counts.systemHard === 3, '应有三条系统硬安全规则');
  assert(longRules.conflicts.length > 0, '硬规则的冲突说明必须列出，不静默吞掉');
  assert(await isSystemHardRule(owner, 'sys-source-truth'), '来源真实性应识别为系统硬规则');
  await mustThrow(() => assertRuleDisableAllowed(owner, 'sys-source-truth'), '关闭系统硬规则必须被明确拒绝');
  await assertRuleDisableAllowed(owner, 'form-longform-structure');
  ok('系统硬规则：始终加载、不可关闭、冲突说明可见');

  // 4) 工具按形态/阶段/驾驶等级/预算选择，skipped 带原因；确定性工具优先。
  const longTools = await selectTools({ ownerId: owner, profile: profile('long_form', 'share', 'article_platform'), stage: 'audit', driveLevel: 2, costBudget: 'medium' });
  const spokenTools = await selectTools({ ownerId: owner, profile: profile('spoken_script', 'convert', 'short_video'), stage: 'draft', driveLevel: 2, costBudget: 'medium' });
  assert(longTools.selected.some((t) => t.toolKey === 'asset-search'), '共享确定性工具应被选中');
  assert(longTools.selected.some((t) => t.toolKey === 'longform-continuity'), '长文专用工具应被选中');
  assert(!spokenTools.selected.some((t) => t.toolKey === 'longform-continuity'), '不适用工具不应被选中');
  assert(spokenTools.skipped.some((s) => s.toolKey === 'longform-continuity' && s.reason.includes('形态')), 'skipped 应给出形态不适用原因');
  assert(longTools.selected[0]?.usesLlm === false, '确定性工具应排在模型工具之前');

  const lowDrive = await selectTools({ ownerId: owner, profile: profile('spoken_script', 'convert', 'short_video'), stage: 'draft', driveLevel: 0, costBudget: 'medium' });
  assert(lowDrive.skipped.some((s) => s.toolKey === 'spoken-storyboard' && s.reason.includes('驾驶等级')), '驾驶等级不足的工具应被跳过并说明');
  const lowBudget = await selectTools({ ownerId: owner, profile: profile('long_form', 'share', 'article_platform'), stage: 'outline', driveLevel: 4, costBudget: 'low' });
  assert(lowBudget.skipped.some((s) => s.toolKey === 'outline-design' && s.reason.includes('预算')), '超出成本预算的工具应被跳过并说明');
  const stageSkip = await selectTools({ ownerId: owner, profile: profile('long_form', 'share', 'article_platform'), stage: 'audit', driveLevel: 2, costBudget: 'medium' });
  assert(stageSkip.skipped.some((s) => s.toolKey === 'content-draft' && s.reason.includes('阶段')), '阶段不适用的工具应被跳过');
  ok(`工具选择：长文 ${longTools.counts.selected} 个 / 口播 ${spokenTools.counts.selected} 个，skipped 有原因`);

  // 5) 创建输出与新 Profile 版本时，快照冻结真实规则/工具条数与 Schema 版本。
  const first = await createWritingOutput(owner, { projectId: project, title: '首版', profile: profile('long_form', 'share', 'article_platform') });
  const firstSnap = await getResolvedProfileSnapshot(owner, first.snapshotId);
  assert(firstSnap && firstSnap.rulesJson.length > 0 && firstSnap.toolsJson.length > 0, '首版快照应冻结真实规则/工具');
  assert(firstSnap.outputSchemaVersion === 'p11.2:long_form', '首版输出 Schema 版本应来自工作流定义');
  const selCount = (await client.query('select count(*)::int as n from tool_selections where snapshot_id=$1', [first.snapshotId])).rows[0].n;
  assert(selCount === firstSnap.toolsJson.length, '工具选择记录应与快照工具数一致');

  const second = await createProfileVersion(owner, first.output.id, profile('spoken_script', 'convert', 'short_video'));
  const secondSnap = await getResolvedProfileSnapshot(owner, second.snapshotId);
  assert(secondSnap && secondSnap.outputSchemaVersion === 'p11.2:spoken_script', '新 Profile 版本应冻结新形态的 Schema 版本');
  assert(secondSnap.rulesJson.some((r) => r.id === 'form-spoken-duration') && !secondSnap.rulesJson.some((r) => r.id === 'form-longform-structure'), '新快照应反映切换后的真实规则');
  assert(firstSnap.rulesJson.some((r) => r.id === 'form-longform-structure'), '旧快照不应被新配置改写');
  ok(`快照冻结：首版规则 ${firstSnap.rulesJson.length} 条/工具 ${firstSnap.toolsJson.length} 个；新版本规则 ${secondSnap.rulesJson.length} 条`);

  // 6) draft-spec 兼容：旧字段可读，新附加字段来自快照。
  const compat = buildDraftSpecCompat({ rules: firstSnap.rulesJson, tools: firstSnap.toolsJson, conflicts: ['x: y'], workflowVersion: firstSnap.workflowVersion, outputSchemaVersion: firstSnap.outputSchemaVersion });
  assert(compat.p11Rules.length === firstSnap.rulesJson.length && compat.p11Tools.length === firstSnap.toolsJson.length && compat.p11Conflicts.length === 1, '兼容字段条数应与快照一致');
  ok('DraftTaskSpec 兼容层：新旧字段并存');

  // 7) owner 隔离：他人读不到快照、仓库拒绝跨 owner 输出。
  assert(await getResolvedProfileSnapshot(attacker, first.snapshotId) === null, '跨 owner 读不到快照');
  await mustThrow(() => createWritingOutput(attacker, { projectId: project, title: '越权', profile: profile('long_form', 'share', 'general') }), '他人不得在他人项目创建输出');
  ok('owner 隔离：快照与输出仓储均校验归属');

  console.log(`ALL PASS: P11.2 规则与工具解析（PASS ${passed} / FAIL ${failed}）`);
} finally {
  await client.query('delete from tool_selections where owner_id=$1', [owner]);
  await client.query('delete from output_blocks where owner_id=$1', [owner]);
  await client.query('delete from resolved_profile_snapshots where owner_id=$1', [owner]);
  await client.query('delete from writing_task_profiles where owner_id=$1', [owner]);
  await client.query('delete from writing_outputs where owner_id=$1', [owner]);
  await deleteP11Catalog(owner);
  await client.query('delete from rule_judgments where owner_id in (select id from rules where owner_id=$1)', [owner]).catch(() => undefined);
  await client.query('delete from project_rules where project_id=$1', [project]);
  await client.query('delete from rules where owner_id=$1', [owner]);
  await client.query('delete from projects where id=$1', [project]);
  await client.query('delete from projects where id=$1', [freshProject]);
  for (const o of [owner, attacker]) {
    await client.query('delete from rules where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
if (failed > 0) process.exit(1);
