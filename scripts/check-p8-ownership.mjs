/**
 * P8.8 Repository 归属约束回归（真库）。
 * 覆盖：只按 projectId 的读写仓储已压入 ownerId；
 *       跨 owner 只读返回空、写入被拒、统计为 0，合法 owner 正常读写。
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
const {
  getChapters, addChapter, listInterviews, addInterview,
  listAudits, addAudit, bookStats, assertOwnsProject,
} = await import('../lib/repo/writing.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();

await client.connect();
try {
  await client.query(`insert into users (id) values ($1),($2)`, [owner, attacker]);
  await client.query(`insert into projects (id, owner_id, title) values ($1,$2,'归属测试稿')`, [project, owner]);

  // 归属判据本身
  assert(await assertOwnsProject(owner, project) === true, '合法 owner 应通过归属校验');
  assert(await assertOwnsProject(attacker, project) === false, '跨 owner 应被归属校验拒绝');
  ok('assertOwnsProject：合法通过 / 跨 owner 拒绝');

  // 合法写入一条 chapter/interview/audit
  const chapter = await addChapter(owner, project, '第一章');
  await addInterview({ ownerId: owner, projectId: project, tag: 't', question: 'q', answer: 'a' });
  await addAudit({ ownerId: owner, projectId: project, items: [], summary: 's' });

  // 只读：合法 owner 看得到，跨 owner 看不到
  assert((await getChapters(owner, project)).some((c) => c.id === chapter.id), '合法 owner 应读到章节');
  assert((await getChapters(attacker, project)).length === 0, '跨 owner 读章节应为空');
  assert((await listInterviews(owner, project)).length === 1, '合法 owner 应读到素材');
  assert((await listInterviews(attacker, project)).length === 0, '跨 owner 读素材应为空');
  assert((await listAudits(owner, project)).length === 1, '合法 owner 应读到审校');
  assert((await listAudits(attacker, project)).length === 0, '跨 owner 读审校应为空');
  ok('只读仓储：跨 owner 全部返回空（SQL 层 join projects 带 owner）');

  // 统计：合法 owner 有数字，跨 owner 为 0
  const stats = await bookStats(owner, project);
  const attackerStats = await bookStats(attacker, project);
  assert(stats.chapterCount === 1, '合法 owner 统计应有 1 章');
  assert(attackerStats.chapterCount === 0 && attackerStats.hanCount === 0, '跨 owner 统计应为 0');
  ok('bookStats：跨 owner 统计归零');

  // 写入：跨 owner 全部被拒
  const rejects = [];
  for (const [label, fn] of [
    ['addChapter', () => addChapter(attacker, project, '越权章')],
    ['addInterview', () => addInterview({ ownerId: attacker, projectId: project, tag: 't', question: 'q', answer: 'a' })],
    ['addAudit', () => addAudit({ ownerId: attacker, projectId: project, items: [], summary: 's' })],
  ]) {
    let threw = false;
    try { await fn(); } catch { threw = true; }
    assert(threw, `${label} 跨 owner 写入应被拒绝`);
    rejects.push(label);
  }
  ok(`写入仓储：${rejects.join('/')} 跨 owner 全部抛错`);

  // 越权写入后库里没有多出脏数据
  assert((await getChapters(owner, project)).length === 1, '越权写入不得污染合法项目章节');
  assert((await listInterviews(owner, project)).length === 1, '越权写入不得污染合法项目素材');
  assert((await listAudits(owner, project)).length === 1, '越权写入不得污染合法项目审校');
  ok('越权写入未落库：合法项目数据量不变');

  console.log('ALL PASS: P8.8 Repository 归属约束回归通过');
} finally {
  for (const o of [owner, attacker]) {
    await client.query('delete from chapter_versions where project_id=$1', [project]);
    await client.query('delete from interviews where project_id=$1', [project]);
    await client.query('delete from audits where project_id=$1', [project]);
    await client.query('delete from chapters where project_id=$1', [project]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
