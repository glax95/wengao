/**
 * P15.3 记录到选题的智能转化回归（真库）。
 *
 * 覆盖需求 §26.5：单/多条记录建候选、真实来源、作者确认才建 P12 Topic、
 * 重复保存幂等、Topic 可创建不同形态的 P11 写作任务。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { createTopicCandidate, listTopicCandidates, confirmTopicCandidate, rejectTopicCandidate } = await import('../lib/p15/topic-service.ts');
const { deriveTaskFromTopic } = await import('../lib/repo/topic-tasks.ts');
const { candidateDedupeKey } = await import('../lib/repo/topic-candidates.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/* ---------- 1. 纯函数：稳定幂等键 ---------- */
const refsA = [{ type: 'daily_entry', id: '11111111-1111-1111-1111-111111111111' }, { type: 'daily_entry', id: '22222222-2222-2222-2222-222222222222' }];
const k1 = candidateDedupeKey(refsA, '选题');
const k2 = candidateDedupeKey([...refsA].reverse(), '选题');
assert(k1 === k2, '来源顺序不应影响幂等键');
assert(k1 !== candidateDedupeKey(refsA, '另一个选题'), '标题不同幂等键不同');
ok('候选幂等键：来源顺序无关、标题参与');

/* ---------- 2. 真库 ---------- */
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);
  await client.query(
    `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [project, owner, 'P15.3 选题回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '边界'],
  );

  const e1 = await createDailyEntry(owner, {
    rawInput: '团队协作真正的障碍是流程没有改变，很多人却以为是人手不够。',
    requestKey: `p153a-${crypto.randomUUID()}`, localDate: '2026-12-03', timezone: 'Asia/Shanghai',
  });
  const e2 = await createDailyEntry(owner, {
    rawInput: '如果先改流程再补人手，协作效率会明显不同，这是我这几个月反复看到的。',
    requestKey: `p153b-${crypto.randomUUID()}`, localDate: '2026-12-11', timezone: 'Asia/Shanghai',
  });
  const refs = [
    { type: 'daily_entry', id: e1.entry.id },
    { type: 'daily_entry', id: e2.entry.id },
  ];

  // 多条记录 → 候选。
  const c1 = await createTopicCandidate({
    ownerId: owner,
    sourceRefs: refs,
    title: '协作障碍到底是流程还是人手',
    why: '两条不同日期的记录都指向流程，值得写一篇辨析。',
    coreAngle: '从流程改造切入，反驳「补人手就能解决」的常见假设。',
    audience: '带团队的负责人',
    suggestedForms: ['long_form'],
    suggestedPurposes: ['explain'],
    suggestedChannels: ['article_platform'],
    evidenceGaps: ['缺少具体团队的前后对比数据'],
  });
  assert(c1.candidate && c1.candidate.status === 'pending', '应创建 pending 候选');
  assert(c1.candidate.sourceRefs.length === 2, '候选应带两条真实来源');
  ok('多条记录 → 候选，带真实来源引用');

  // 确认前不建 Topic。
  let topicCount = (await client.query('select count(*)::int n from topics where owner_id=$1', [owner])).rows[0].n;
  assert(topicCount === 0, '确认前不得创建 Topic');
  ok('作者确认前不创建正式选题实体');

  // 推荐字段非法 → 拒绝。
  const bad = await createTopicCandidate({
    ownerId: owner, sourceRefs: refs, title: '非法形态选题', why: '', coreAngle: '', audience: '',
    suggestedForms: ['not_a_form'], suggestedPurposes: [], suggestedChannels: [], evidenceGaps: [],
  });
  assert(bad.candidate === null, '非法形态建议应拒绝');
  ok('建议字段校验：非法形态被拒绝');

  // 幂等：重复建同候选返回同一行。
  const c1b = await createTopicCandidate({
    ownerId: owner, sourceRefs: [...refs].reverse(), title: '协作障碍到底是流程还是人手',
    why: '两条不同日期的记录都指向流程，值得写一篇辨析。', coreAngle: '', audience: '',
    suggestedForms: [], suggestedPurposes: [], suggestedChannels: [], evidenceGaps: [],
  });
  assert(c1b.candidate && c1b.candidate.id === c1.candidate.id, '重复候选应幂等返回');
  ok('重复生成候选：稳定幂等');

  // 确认候选 → 建 P12 Topic。
  const confirmed = await confirmTopicCandidate(owner, c1.candidate.id);
  assert(confirmed.created === true && confirmed.topicId, '确认应创建 Topic');
  topicCount = (await client.query('select count(*)::int n from topics where owner_id=$1', [owner])).rows[0].n;
  assert(topicCount === 1, '确认后应恰好一个 Topic');
  const topicRow = (await client.query('select source_refs, source_type, title, owner_confirmed_fields from topics where id=$1', [confirmed.topicId])).rows[0];
  assert(topicRow.source_type === 'user_prompted', '来源类型应为 user_prompted');
  assert(Array.isArray(topicRow.source_refs) && topicRow.source_refs.length === 2, 'Topic 应保留来源记录引用');
  assert(topicRow.owner_confirmed_fields.includes('title'), '作者点击保存确认标题字段');
  ok('作者确认建 P12 Topic：来源引用保留、确认字段真实');

  // 重复确认幂等：不重复建 Topic。
  const again = await confirmTopicCandidate(owner, c1.candidate.id);
  assert(again.created === false && again.topicId === confirmed.topicId, '重复确认应复用同一 Topic');
  topicCount = (await client.query('select count(*)::int n from topics where owner_id=$1', [owner])).rows[0].n;
  assert(topicCount === 1, '重复确认不得多建 Topic');
  ok('重复确认幂等：Topic 不重复创建');

  // Topic → 两种形态的 P11 写作任务，共享来源、版本独立。
  const task1 = await deriveTaskFromTopic(owner, confirmed.topicId, {
    projectId: project, title: '长文：流程与人手的辨析', contentForm: 'long_form',
    primaryPurpose: 'explain', channelFamily: 'article_platform',
  });
  const task2 = await deriveTaskFromTopic(owner, confirmed.topicId, {
    projectId: project, title: '口播：三分钟讲清协作障碍', contentForm: 'spoken_script',
    primaryPurpose: 'share', channelFamily: 'short_video', targetDurationSeconds: 180,
  });
  assert(task1 && task2 && task1.output.id !== task2.output.id, '一个 Topic 可创建多个不同作品');
  const links = (await client.query('select count(*)::int n from topic_task_links where topic_id=$1', [confirmed.topicId])).rows[0].n;
  assert(links === 2, '选题与两个作品关联');
  ok('Topic → 多形态 P11 写作任务：共享选题、作品独立');

  // 跨 owner 隔离。
  const cross = await confirmTopicCandidate(other, c1.candidate.id);
  assert(cross.topicId === null, '跨 owner 不得确认候选');
  const crossList = await listTopicCandidates(other);
  assert(crossList.length === 0, '跨 owner 不得列出候选');
  ok('跨 owner 隔离：候选确认与列表均拒绝');

  // 拒绝候选不建 Topic。
  const c2 = await createTopicCandidate({
    ownerId: owner, sourceRefs: [{ type: 'daily_entry', id: e1.entry.id }], title: '不写的选题',
    why: '', coreAngle: '', audience: '', suggestedForms: [], suggestedPurposes: [], suggestedChannels: [], evidenceGaps: [],
  });
  const rejected = await rejectTopicCandidate(owner, c2.candidate.id);
  assert(rejected.status === 'rejected', '候选应被拒绝');
  const afterReject = await confirmTopicCandidate(owner, c2.candidate.id);
  assert(afterReject.topicId === null, '已拒绝候选不得再确认');
  ok('作者拒绝候选：状态 rejected、不再建题');

} finally {
  await client.query('delete from topic_task_links where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from writing_outputs where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from topics where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p15_topic_candidates where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from daily_entries where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from projects where id=$1', [project]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.3] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
