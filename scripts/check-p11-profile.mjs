/**
 * P11.1 Profile 版本与不可变快照回归（真库，自清理，不调模型）。
 * 覆盖：配置变更只新增版本/快照、旧快照 JSON 不变、块回指当时快照、DB UPDATE 被拒。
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
const { buildResolvedProfileSnapshot } = await import('../lib/p11/profile.ts');
const snapshotRepo = await import('../lib/repo/profile-snapshots.ts');
const { createWritingOutput, createProfileVersion } = await import('../lib/repo/writing-outputs.ts');
const { addOutputBlock } = await import('../lib/repo/output-blocks.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

await client.connect();
try {
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1)', [owner]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'Profile 快照测试']);

  const firstProfile = {
    contentForm: 'long_form',
    primaryPurpose: 'share',
    channelFamily: 'article_platform',
    audience: { description: '第一批读者' },
    constraints: { desiredTone: '克制' },
  };
  const first = await createWritingOutput(owner, { projectId: project, title: '快照输出', profile: firstProfile });
  const beforeBlock = await addOutputBlock(owner, { outputId: first.output.id, blockType: 'section', content: '第一版正文' });
  const oldSnapshot = await snapshotRepo.getResolvedProfileSnapshot(owner, first.snapshotId);
  assert(oldSnapshot?.profileJson.audience.description === '第一批读者', '首版快照保存原始受众');
  assert(beforeBlock.resolvedProfileSnapshotId === first.snapshotId, '首版块回指首版快照');

  const secondProfile = {
    contentForm: 'long_form',
    primaryPurpose: 'persuade',
    channelFamily: 'general',
    audience: { description: '第二批读者' },
    constraints: { desiredTone: '有力' },
  };
  const second = await createProfileVersion(owner, first.output.id, secondProfile);
  const afterBlock = await addOutputBlock(owner, { outputId: first.output.id, blockType: 'section', content: '第二版正文' });
  const versions = await client.query('select version from writing_task_profiles where output_id=$1 order by version', [first.output.id]);
  const snapshots = await snapshotRepo.listResolvedProfileSnapshots(owner, first.output.id);
  assert(versions.rows.map((r) => r.version).join(',') === '1,2', 'Profile 只新增版本，不覆盖旧版本');
  assert(snapshots.length === 2, '两次配置留下两份快照');
  assert(second.snapshotId !== first.snapshotId && second.output.latestResolvedProfileId === second.snapshotId, '当前指针指向新快照');
  ok('Profile 版本：新版本 + 新快照，旧版本保留');

  const unchanged = await snapshotRepo.getResolvedProfileSnapshot(owner, first.snapshotId);
  assert(unchanged?.profileJson.audience.description === '第一批读者', '新配置不改写旧快照 JSON');
  assert(unchanged?.rulesJson.length === 0 && unchanged?.toolsJson.length === 0, 'P11.1 不做规则/工具动态解析');
  assert(afterBlock.resolvedProfileSnapshotId === second.snapshotId && beforeBlock.resolvedProfileSnapshotId === first.snapshotId, '各版本块分别回指生成时快照');
  ok('快照冻结：旧 JSON 不变，块回指生成时条件');

  const cloneInput = { ownerId: owner, profile: { ...firstProfile, constraints: { desiredTone: '原值' } } };
  const draft = buildResolvedProfileSnapshot(cloneInput);
  cloneInput.profile.constraints.desiredTone = '外部改写';
  assert(draft.profileJson.constraints.desiredTone === '原值', '快照构造器对输入做隔离复制');

  let updateRejected = false;
  try {
    await client.query('update resolved_profile_snapshots set model_name=$1 where id=$2', ['篡改', first.snapshotId]);
  } catch { updateRejected = true; }
  assert(updateRejected, '数据库触发器拒绝 UPDATE 快照');
  const afterUpdateAttempt = await snapshotRepo.getResolvedProfileSnapshot(owner, first.snapshotId);
  assert(afterUpdateAttempt?.modelName === '', 'UPDATE 失败后快照保持原值');
  assert(!('updateResolvedProfileSnapshot' in snapshotRepo) && !('deleteResolvedProfileSnapshot' in snapshotRepo), '仓储没有更新/删除快照的 API');
  ok('不可变：触发器 + 仓储双层禁止 UPDATE');

  console.log(`ALL PASS: P11.1 Profile 快照（PASS ${passed} / FAIL ${failed}）`);
} finally {
  await client.query('delete from output_blocks where owner_id=$1', [owner]);
  await client.query('delete from resolved_profile_snapshots where owner_id=$1', [owner]);
  await client.query('delete from writing_task_profiles where owner_id=$1', [owner]);
  await client.query('delete from writing_outputs where owner_id=$1', [owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
if (failed > 0) process.exit(1);
