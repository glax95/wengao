/**
 * P11.1 WritingOutput 多输出回归（真库，自清理，不调模型）。
 * 覆盖：同项目多输出互不影响、块版本递增、owner 隔离、旧 chapters 只读适配且零回填。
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
  createWritingOutput, listWritingOutputs, getWritingOutput, getLegacyOutputView,
} = await import('../lib/repo/writing-outputs.ts');
const { addOutputBlock, listOutputBlocks } = await import('../lib/repo/output-blocks.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
async function count(client, table) {
  const r = await client.query(`select count(*)::int as n from ${table}`);
  return r.rows[0].n;
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();
const otherProject = crypto.randomUUID();

await client.connect();
try {
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [project, owner, '多输出项目', otherProject, '他人项目']);
  const beforeChapters = await count(client, 'chapters');
  const beforeWorks = await count(client, 'works');

  const profiles = [
    { contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'article_platform', audience: { description: '长文读者' } },
    { contentForm: 'spoken_script', primaryPurpose: 'explain', channelFamily: 'short_video', audience: { description: '短视频观众' } },
    { contentForm: 'course', primaryPurpose: 'teach', channelFamily: 'course_delivery', audience: { description: '学员' } },
  ];
  const created = [];
  for (let i = 0; i < profiles.length; i += 1) {
    created.push(await createWritingOutput(owner, {
      projectId: project,
      title: `输出${i + 1}`,
      profile: profiles[i],
    }));
  }
  const listed = await listWritingOutputs(owner, project);
  assert(listed.length === 3, '同一项目可建三个输出');
  assert(new Set(listed.map((o) => o.contentForm)).size === 3, '三种形态互不覆盖');
  assert(listed.every((o) => o.latestResolvedProfileId), '每个输出都有首版快照指针');
  ok('多输出：同项目三形态独立创建，各自首版快照就位');

  await addOutputBlock(owner, { outputId: created[0].output.id, ordinal: 1, blockType: 'section', content: '## 第一节\n原样正文' });
  const second = await addOutputBlock(owner, { outputId: created[0].output.id, ordinal: 1, blockType: 'section', content: '## 第一节\n修订正文' });
  await addOutputBlock(owner, { outputId: created[1].output.id, ordinal: 1, blockType: 'beat', content: '开场口播' });
  await addOutputBlock(owner, { outputId: created[2].output.id, ordinal: 1, blockType: 'objective', content: '学会写作' });
  assert(second.contentVersion === 2, '同一 ordinal 保存生成 version 2');
  const latest = await listOutputBlocks(owner, created[0].output.id);
  const all = await listOutputBlocks(owner, created[0].output.id, true);
  assert(latest.length === 1 && latest[0].content.includes('修订'), '默认只读最新版本');
  assert(all.length === 2 && all[0].contentVersion === 2 && all[1].contentVersion === 1, '历史版本仍可审计');
  assert(all.every((b) => b.resolvedProfileSnapshotId === created[0].snapshotId), '块版本回指创建时快照');
  let invalidRejected = false;
  try { await addOutputBlock(owner, { outputId: created[1].output.id, blockType: 'section', content: '错型块' }); } catch { invalidRejected = true; }
  assert(invalidRejected, '不属于该形态的块类型被拒');
  ok('正文块：版本递增、历史保留、快照回指、错型拒绝');

  let listDenied = false;
  try { await listWritingOutputs(attacker, project); } catch { listDenied = true; }
  assert(listDenied, '跨 owner 查询被仓储拒绝');
  assert(await getWritingOutput(attacker, created[0].output.id) === null, '跨 owner 读不到输出');
  let blockDenied = false;
  try { await addOutputBlock(attacker, { outputId: created[0].output.id, blockType: 'section', content: '越权' }); } catch { blockDenied = true; }
  assert(blockDenied, '跨 owner 写块被拒');
  ok('owner 隔离：他人项目与输出均不可读写');

  await client.query('insert into chapters (id, project_id, idx, title, claim, body) values ($1,$2,1,$3,$4,$5)',
    [crypto.randomUUID(), project, '旧章节', '旧主张', '旧正文']);
  const legacy = await getLegacyOutputView(owner, project);
  assert(legacy?.source === 'legacy-chapters' && legacy.contentForm === 'long_form', '旧章节只读映射为默认 long_form');
  assert(legacy.blocks.length === 1 && legacy.blocks[0].content === '旧正文', '旧正文逐字出现在只读视图');
  assert((await listWritingOutputs(owner, project)).length === 3, '旧章节适配不新增输出');
  assert(await count(client, 'chapters') === beforeChapters + 1 && await count(client, 'works') === beforeWorks, '测试未回填 chapters/works');
  ok('旧长篇：只读适配不改章节、不回填 works');

  console.log(`ALL PASS: P11.1 多输出（PASS ${passed} / FAIL ${failed}）`);
} finally {
  for (const o of [owner, attacker]) {
    await client.query('delete from output_blocks where owner_id=$1', [o]);
    await client.query('delete from resolved_profile_snapshots where owner_id=$1', [o]);
    await client.query('delete from writing_task_profiles where owner_id=$1', [o]);
    await client.query('delete from writing_outputs where owner_id=$1', [o]);
    await client.query('delete from chapters where project_id=$1', [project]).catch(() => undefined);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
if (failed > 0) process.exit(1);
