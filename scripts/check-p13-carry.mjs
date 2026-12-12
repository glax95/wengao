/**
 * P13.5 写作接力回归：优先项来自真实编辑、最小动作有来源、
 * 只有作者手写且哈希变化的成功保存才记 writing_progress，查看/AI/确认不记。真库、自清理。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const carry = await import('../lib/p13/carry.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

function candidate(id, edited, extra = {}) {
  return {
    id, projectId: `p-${id}`, title: `稿子${id}`, contentForm: 'long_form',
    workflowStatus: 'writing', lastEditedAt: edited, blocks: [], recentProgress: false, ...extra,
  };
}
const block = (id, ordinal, structured = {}) => ({
  id, ordinal, blockType: 'claim', title: `论点${ordinal}`, plainText: `正文${ordinal}`,
  createdBy: 'user', confirmedBy: null, sourceRefs: [], structured,
});

// 纯函数：无未完成任务、不按创建时间、待处理加分、动作只有一个且有来源。
assert(carry.chooseCarryTask([]) === null, '无未完成任务时没有继续项');
const olderPending = candidate('a', '2026-12-01T00:00:00Z', {
  blocks: [block('b1', 1, { statement: '观点', status: 'pending' })],
});
const newerPlain = candidate('b', '2026-12-01T03:00:00Z');
assert(carry.chooseCarryTask([newerPlain, olderPending])?.candidate.id === 'a', '真实待处理优先于较晚无信号的编辑');
assert(carry.chooseCarryTask([candidate('done', '2026-12-12T00:00:00Z', { workflowStatus: 'done' }), olderPending])?.candidate.id === 'a', '已完成/归档任务不参与接力');
const decision = carry.chooseCarryTask([olderPending]);
assert(decision?.action.sourceKind === 'output_block' && decision.action.sourceId === 'b1', '最小动作回指真实正文块');
assert(decision?.action.text.includes('论点1'), '最小动作点名真实段落');
assert(carry.proposeNextAction(candidate('x', '2026-12-12T00:00:00Z')).sourceKind === 'writing_output', '没有正文块时动作回指任务本身');
ok('接力决策：空态/过滤/优先级/单一动作/来源可验证');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const profile = { contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'article_platform', audience: { description: '读者' } };
try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [projectA, owner, '接力 A', projectB, '接力 B']);
  const outputsRepo = await import('../lib/repo/writing-outputs.ts');
  const blocksRepo = await import('../lib/repo/output-blocks.ts');
  const carryRepo = await import('../lib/repo/writing-carry.ts');

  const a = await outputsRepo.createWritingOutput(owner, { projectId: projectA, title: '继续写的稿子', profile });
  const b = await outputsRepo.createWritingOutput(owner, { projectId: projectB, title: '已完成的稿子', profile });
  await outputsRepo.updateWritingOutputMeta(owner, b.output.id, { workflowStatus: 'done' });
  const snapshot = await carryRepo.getCarrySnapshot(owner);
  assert(snapshot.totalTasks === 1 && snapshot.decision?.candidate.id === a.output.id, '只列未完成且属于当前 owner 的任务');
  assert((await carryRepo.getCarrySnapshot(attacker)).decision === null, '跨 owner 看不到别人的继续项');

  const countProgress = async () => (await client.query(
    "select count(*)::int n from habit_activities where owner_id=$1 and activity_type='writing_progress' and target_id=$2",
    [owner, a.output.id],
  )).rows[0].n;
  const first = await blocksRepo.addOutputBlock(owner, {
    outputId: a.output.id, ordinal: 1, blockType: 'section', content: '## 第一节\n真实正文',
  });
  assert(await carryRepo.noteWritingProgressForBlock(owner, a.output.id, first) === true, '作者手写块成功保存记一次写作进展');
  assert(await countProgress() === 1, '写作活动落到真实表');
  assert(await carryRepo.noteWritingProgressForBlock(owner, a.output.id, first) === false, '同一版本重复提交不记写作进展');
  assert(await countProgress() === 1, '重试不刷活动数');

  const aiBlock = await blocksRepo.addOutputBlock(owner, {
    outputId: a.output.id, ordinal: 2, blockType: 'section', content: '## AI 草稿\n待确认',
    createdBy: 'ai', sourceRefs: [{ kind: 'personal_knowledge', id: 'x' }],
  });
  assert(await carryRepo.noteWritingProgressForBlock(owner, a.output.id, aiBlock) === false, 'AI 块不记为用户写作进展');
  await blocksRepo.confirmOutputBlock(owner, a.output.id, aiBlock.id, owner);
  assert(await countProgress() === 1, '确认/采纳不新增写作活动');

  const changed = await blocksRepo.addOutputBlock(owner, {
    outputId: a.output.id, ordinal: 1, blockType: 'section', content: '## 第一节\n修订正文',
  });
  assert(changed.contentHash !== first.contentHash, '同一块新版本内容哈希确实变化');
  await carryRepo.noteWritingProgressForBlock(owner, a.output.id, changed);
  assert(await countProgress() === 1, '同一天多次真实变更不重复刷写作天数');

  const after = await carryRepo.getCarrySnapshot(owner);
  assert(after.decision?.candidate.blocks.length === 2, '接力快照读到真实正文块');
  assert(after.decision?.action.sourceKind === 'output_block', '最小动作来自当前正文块');
  assert((await client.query('select count(*)::int n from habit_activities where owner_id=$1', [owner])).rows[0].n === 1, '读写接力快照不会新增活动');
  ok('真库接力：owner 隔离/真实正文变更记账/AI与查看不记账/同日去重');
} finally {
  for (const o of [owner, attacker]) {
    await client.query('delete from habit_activities where owner_id=$1', [o]);
    await client.query('delete from output_blocks where owner_id=$1', [o]);
    await client.query('delete from resolved_profile_snapshots where owner_id=$1', [o]);
    await client.query('delete from writing_task_profiles where owner_id=$1', [o]);
    await client.query('delete from writing_outputs where owner_id=$1', [o]);
    await client.query('delete from user_settings where owner_id=$1', [o]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
console.log(`\nP13.5 写作接力回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
