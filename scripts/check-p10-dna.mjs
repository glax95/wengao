/**
 * P10.3 写作 DNA 参与个性化回归（纯函数 + 真库，不调模型）。
 * 覆盖：只注入作者确认偏好、项目隔离、关闭生效、观察/建议不冒充确认、反馈不自动固化、删项目不删偏好。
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
const { applyP10Migrations } = await import('./p10-migrate.mjs');
const { expressionForDraft, renderDraftPreferences, feedbackCanBecomePreference } = await import('../lib/style/preferences.ts');
const {
  listStylePreferences, setStylePreference, disableStylePreference, recordStyleFeedback,
} = await import('../lib/repo/style-preferences.ts');
const { deleteProjectCascade } = await import('../lib/repo/project-lifecycle.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const sample = [
  { dimension: 'tone', mode: 'preferred', enabled: true, value: { text: '平实口吻' }, scopeProjectId: null },
  { dimension: 'sentence-length', mode: 'preferred', enabled: true, value: { text: '短句为主' }, scopeProjectId: projectA },
  { dimension: 'structure', mode: 'observed', enabled: true, value: { text: '观察所得' }, scopeProjectId: null },
  { dimension: 'opening', mode: 'suggested', enabled: true, value: { text: '系统建议' }, scopeProjectId: projectA },
  { dimension: 'tone', mode: 'preferred', enabled: false, value: { text: '已关闭' }, scopeProjectId: projectA },
];
const inA = expressionForDraft(sample, projectA);
const inB = expressionForDraft(sample, projectB);
assert(inA.length === 2 && inA.some((p) => p.text === '平实口吻') && inA.some((p) => p.text === '短句为主'), 'A 项目只拿到全局与本项目已确认偏好');
assert(inB.length === 1 && inB[0].text === '平实口吻', 'B 项目不串用 A 的项目级偏好');
assert(!JSON.stringify(inA).includes('观察所得') && !JSON.stringify(inA).includes('系统建议'), '观察/建议不冒充作者确认');
assert(renderDraftPreferences(inA).includes('作者主动确认'), '偏好段落标注来源，不写成普遍规律');
assert(feedbackCanBecomePreference() === false, '反馈不自动固化成偏好');
ok('偏好口径：确认才注入 / 项目隔离 / 关闭不注入 / 反馈不固化');

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP10Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [projectA, owner, '偏好A', projectB, '偏好B']);

  await setStylePreference({
    ownerId: owner, dimension: 'tone', mode: 'preferred', enabled: true,
    value: { text: '用平实的口吻写' },
  });
  const onlyA = await setStylePreference({
    ownerId: owner, dimension: 'sentence-length', mode: 'preferred', enabled: true,
    value: { text: '多用短句' }, projectId: projectA,
  });
  await setStylePreference({
    ownerId: owner, dimension: 'tone', mode: 'suggested', enabled: true,
    value: { text: '试试夸张比喻' }, projectId: projectB,
  });

  const prefsA = await listStylePreferences(owner, projectA);
  const prefsB = await listStylePreferences(owner, projectB);
  assert(prefsA.length === 2 && prefsB.length === 2, '作者级 + 当前项目级偏好可见');
  assert(!prefsB.some((p) => p.scopeProjectId === projectA), 'B 项目看不到 A 的项目级偏好');
  assert(expressionForDraft(prefsA, projectA).length === 2, 'A 起草注入两条确认偏好');
  assert(!expressionForDraft(prefsB, projectB).some((p) => p.text === '试试夸张比喻'), '建议偏好不进起草');
  ok('真库偏好：作者级/项目级可见性与注入范围正确');

  assert(await disableStylePreference(owner, onlyA.id), '关闭偏好成功');
  assert(expressionForDraft(await listStylePreferences(owner, projectA), projectA).length === 1, '关闭后立即不再注入');
  assert(await recordStyleFeedback({ ownerId: owner, projectId: projectA, action: 'modified', preferenceKey: 'tone' }), '反馈落库');
  const countAfterFeedback = (await client.query('select count(*)::int as n from style_preferences where owner_id=$1', [owner])).rows[0].n;
  assert(countAfterFeedback === 3, '反馈不创建新偏好');
  ok('关闭与反馈：不注入、不自动固化');

  assert((await listStylePreferences(attacker, projectA)).length === 0, '跨 owner 读不到偏好');
  assert(await disableStylePreference(attacker, onlyA.id) === false, '跨 owner 关闭被拒');
  ok('owner 隔离：偏好不可跨用户读写');

  const deleted = await deleteProjectCascade(owner, projectA);
  assert(deleted.ok, '删除项目成功');
  const survived = await client.query('select scope_project_id from style_preferences where id=$1', [onlyA.id]);
  assert(survived.rows.length === 1 && survived.rows[0].scope_project_id === null, '删项目只清项目级 scope，不删作者偏好');
  ok('生命周期：项目删除不误删作者级写作 DNA');

  console.log('ALL PASS: P10.3 写作 DNA 个性化回归通过');
} finally {
  await client.query('delete from style_feedback where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from style_preferences where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
