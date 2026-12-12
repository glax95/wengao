/**
 * P9.5 批判编辑回归（真库 + 纯函数，不调真实模型）。
 * 覆盖：意见落库带句段定位/分类、模型意见与门禁分开、作者接受/拒绝/暂缓、
 *       拒绝必须给原因、拒绝意见保留避免重复、owner 隔离。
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
const { applyP9Migrations } = await import('./p9-migrate.mjs');
const { addReviewComment, listReviewComments, decideReviewComment } = await import('../lib/repo/review-comments.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP9Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();
const chapter = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P9审校测试']);
  await client.query('insert into chapters (id, project_id, idx, title, claim, body) values ($1,$2,1,$3,$4,$5)',
    [chapter, project, '第一章', '主张', '这里有一个事实错误。这里有一个逻辑跳跃。']);

  // 1) 模型意见落库：带句段定位与分类
  const c1 = await addReviewComment({
    ownerId: owner, projectId: project, chapterId: chapter,
    quote: '这里有一个事实错误。', offset: 0, length: 10,
    category: 'fact', text: '这个数字没有来源', source: 'ai',
  });
  assert(c1.decision === 'pending' && c1.source === 'ai' && c1.category === 'fact', '模型意见落库默认 pending/source=ai/fact');
  assert(c1.quote === '这里有一个事实错误。' && c1.segmentOffset === 0, '句段原文与 offset 保留');
  ok('意见落库：句段定位/分类/来源/待处置');

  // 2) 门禁意见与模型意见分开保存
  const c2 = await addReviewComment({
    ownerId: owner, projectId: project, chapterId: chapter,
    quote: '这里有一个逻辑跳跃。', category: 'logic', text: '因果跳步', source: 'rule',
  });
  const all = await listReviewComments(owner, project, chapter);
  assert(all.length === 2 && all.some((c) => c.source === 'ai') && all.some((c) => c.source === 'rule'), '模型意见与确定性门禁分开保存');
  ok('来源分离：ai/rule 两条独立存在');

  // 3) 偏好分类不被混成事实错误
  const c3 = await addReviewComment({
    ownerId: owner, projectId: project, chapterId: chapter,
    quote: '这里有一个事实错误。', category: 'preference', text: '换个更口语的说法', source: 'ai',
  });
  assert(c3.category === 'preference', '作者风格偏好单独分类，不伪装成事实/逻辑错误');
  ok('偏好分离：preference 分类独立');

  // 4) 作者接受 / 暂缓
  const accepted = await decideReviewComment({ ownerId: owner, commentId: c1.id, decision: 'accepted' });
  assert(accepted?.decision === 'accepted', '接受意见状态更新');
  const deferred = await decideReviewComment({ ownerId: owner, commentId: c2.id, decision: 'deferred' });
  assert(deferred?.decision === 'deferred', '暂缓意见状态更新');
  ok('作者处置：接受/暂缓生效');

  // 5) 拒绝必须给原因，且保留原因避免重复
  let threw = false;
  try { await decideReviewComment({ ownerId: owner, commentId: c3.id, decision: 'rejected' }); } catch { threw = true; }
  assert(threw, '拒绝意见无原因应被拒绝');
  const rejected = await decideReviewComment({ ownerId: owner, commentId: c3.id, decision: 'rejected', reason: '这就是我的风格' });
  assert(rejected?.decision === 'rejected' && rejected.rejectReason === '这就是我的风格', '拒绝原因保留');
  assert(await decideReviewComment({ ownerId: owner, commentId: c3.id, decision: 'accepted' }) === null, '已处置意见不可再改（幂等）');
  ok('作者拒绝：必须给原因、原因保留、重复处置幂等');

  // 6) owner 隔离
  assert((await listReviewComments(attacker, project)).length === 0, '跨 owner 查不到别人的审查意见');
  let leak = false;
  try { await addReviewComment({ ownerId: attacker, projectId: project, quote: 'x', category: 'fact', text: '越权', source: 'ai' }); } catch { leak = true; }
  assert(leak, '跨 owner 写审查意见被拒');
  ok('owner 隔离：跨 owner 读写均被拒');

  console.log('ALL PASS: P9.5 批判编辑回归通过');
} finally {
  await client.query('delete from review_comments where project_id=$1', [project]);
  await client.query('delete from chapters where project_id=$1', [project]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
