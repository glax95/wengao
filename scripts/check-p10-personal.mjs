/**
 * P10.4 长期个人知识上下文回归（真库，不调模型）。
 * 覆盖：跨项目同 owner 检索、排除项不复活、未确认关系不进上下文、
 *       资料发布时间与落库时间分离（过期标 stale）、来源可回溯、owner 隔离。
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
const { searchPersonalKnowledge } = await import('../lib/repo/personal-knowledge.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP10Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const cardA = crypto.randomUUID();
const cardExcluded = crypto.randomUUID();
const cardB = crypto.randomUUID();
const staleSource = crypto.randomUUID();
const currentSource = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [projectA, owner, '长期上下文A', projectB, '长期上下文B']);
  for (const [id, project, content, status, type] of [
    [cardA, projectA, '跨项目复用的核心判断', 'confirmed', 'claim'],
    [cardExcluded, projectA, '已经被作者排除的旧判断', 'excluded', 'claim'],
    [cardB, projectB, '另一本书里的一段亲历', 'confirmed', 'experience'],
  ]) {
    await client.query(
      `insert into idea_cards (id, project_id, owner_id, tag, content, source, object_type, status)
       values ($1,$2,$3,$4,$5,'user',$6,$7)`,
      [id, project, owner, type, content, type, status],
    );
  }
  await client.query(
    `insert into idea_relations (owner_id, project_id, from_idea_id, to_idea_id, relation_type, source, status, reason)
     values ($1,$2,$3,$4,'supports','user','confirmed','来自另一本书的经历'),
            ($1,$2,$3,$4,'refutes','ai','pending','模型猜测的反驳')`,
    [owner, projectA, cardA, cardB],
  );
  await client.query(
    `insert into knowledge_sources (id, owner_id, project_id, name, kind, content, enabled, sync_status, source_time)
     values ($1,$2,null,'旧资料','paste','过期的行业数据',true,'registered', now() - interval '500 days'),
            ($3,$2,$4,'新资料','paste','当前可用的作者素材',true,'registered', now())`,
    [staleSource, owner, currentSource, projectA],
  );

  const all = await searchPersonalKnowledge(owner);
  assert(all.length >= 5, '跨项目检索到思想资产、关系与知识源');
  assert(all.some((h) => h.content.includes('跨项目复用的核心判断') && h.projectTitle === '长期上下文A'), '命中 A 项目资产并带来源项目名');
  assert(all.some((h) => h.content.includes('另一本书里的一段亲历') && h.projectTitle === '长期上下文B'), '命中 B 项目资产');
  assert(!all.some((h) => h.content.includes('已经被作者排除的旧判断')), '排除资产默认不复活');
  assert(!all.some((h) => h.relationType === 'refutes'), '未确认关系不进长期上下文');
  assert(all.some((h) => h.relationType === 'supports' && h.kind === 'relation'), '已确认关系可检索');
  ok('跨项目上下文：只确认资产、可回溯来源、排除项不复活');

  const filtered = await searchPersonalKnowledge(owner, { projectId: projectA });
  assert(filtered.filter((h) => h.kind === 'idea').every((h) => h.projectId === projectA), '指定项目时直接资产只返回该项目（关系可跨项目引用）');
  assert((await searchPersonalKnowledge(owner, { query: '跨项目复用' })).some((h) => h.kind === 'idea'), '主题词过滤生效');
  assert((await searchPersonalKnowledge(owner, { relationType: 'supports' })).every((h) => h.relationType === 'supports'), '关系类型过滤生效');
  assert((await searchPersonalKnowledge(owner, { includeExcluded: true })).some((h) => h.content.includes('旧判断')), '显式要求时排除项可见但不混入默认集合');
  ok('筛选：项目/主题/关系类型/显式排除项');

  const stale = all.find((h) => h.id === staleSource);
  assert(stale?.stale === true && stale.sourceTime && stale.createdAt, '过期来源标 stale，且 sourceTime 与 createdAt 分开');
  const current = all.find((h) => h.id === currentSource);
  assert(current?.stale === false, '当前来源不误标过期');
  assert(!(await searchPersonalKnowledge(owner, { currentOnly: true })).some((h) => h.id === staleSource), '只看当前事实时排除过期来源');
  ok('时间口径：资料发布时间独立于落库时间，过期不当当前事实');

  assert((await searchPersonalKnowledge(attacker)).length === 0, '跨 owner 查不到任何知识上下文');
  ok('owner 隔离：长期上下文不跨用户');

  console.log('ALL PASS: P10.4 长期个人知识上下文回归通过');
} finally {
  await client.query('delete from idea_relations where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from idea_cards where owner_id=$1', [owner]);
  await client.query('delete from knowledge_sources where owner_id=$1', [owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
