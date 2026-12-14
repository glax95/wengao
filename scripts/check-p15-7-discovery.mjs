/**
 * P15.7B AI 主动选题发现回归（真库 + 纯函数；默认规则发现，不调真实模型）。
 *
 * 覆盖：全来源盘点、五类机会、证据忠实、跨来源关联、去重/增量、作者确认、
 * 合并/拒绝/暂缓/深挖、owner 隔离、零候选、来源增量批处理、无 Key 不冒充 AI。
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
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');
const { collectDiscoverySources, listPendingSourceEvents, sourceFingerprint } = await import('../lib/p157/sources.ts');
const { ruleDiscover } = await import('../lib/p157/rule-discovery.ts');
const { filterFaithfulEvidence, aiDiscover } = await import('../lib/p157/ai-discovery.ts');
const { runTopicDiscovery } = await import('../lib/p157/discover.ts');
const { executeP157Job } = await import('../lib/p157/job-handler.ts');
const {
  listDiscoveryCandidates, getDiscoveryCandidate, actOnCandidate, confirmMerge, saveDiscoveryCandidates,
} = await import('../lib/repo/p157-candidates.ts');
const {
  createJob, claimJobWithAttempts, completeJob, getJob,
} = await import('../lib/p15/jobs.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { addKnowledgeSource, addIdeaCard } = await import('../lib/repo/conversation.ts');
const { createWritingOutput } = await import('../lib/repo/writing-outputs.ts');
const { addOutputBlock } = await import('../lib/repo/output-blocks.ts');
const { createTopic, updateTopic } = await import('../lib/repo/topics.ts');
const { confirmTopicCandidate } = await import('../lib/p15/topic-service.ts');
const { generateReview } = await import('../lib/p15/review-service.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P15.7 选题发现测试']);

  /* ---------- 1. 零素材不凑数 ---------- */
  const empty = await runTopicDiscovery({ ownerId: other, mode: 'rule', idempotencyKey: `p157-empty-${crypto.randomUUID()}` });
  assert(empty.candidates.length === 0 && empty.insufficient === true, '无素材时应返回零候选');
  assert(/不足|没有达到/.test(empty.reason), '零候选应给出真实原因');
  ok('资料不足：零素材返回零候选，不伪造选题');

  /* ---------- 2. 全来源写入 ---------- */
  const e1 = (await createDailyEntry(owner, {
    rawInput: '我在团队里实践协作机制，经历过流程返工，这说明协作机制需要重做。',
    requestKey: `p157-d1-${crypto.randomUUID()}`, localDate: '2026-12-01', timezone: 'Asia/Shanghai',
  })).entry;
  const e2 = (await createDailyEntry(owner, {
    rawInput: '协作机制真正的障碍是流程没变，但是大家还在按老办法做，我做过一次对比。',
    requestKey: `p157-d2-${crypto.randomUUID()}`, localDate: '2026-12-08', timezone: 'Asia/Shanghai',
  })).entry;
  await createDailyEntry(owner, {
    rawInput: '阅读习惯这边，以前我以为靠意志力，但是后来发现环境更关键。',
    requestKey: `p157-d3-${crypto.randomUUID()}`, localDate: '2026-12-09', timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '阅读习惯与环境线索的关系还需要再观察。',
    requestKey: `p157-d4-${crypto.randomUUID()}`, localDate: '2026-12-10', timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '记录节奏最近比较稳定。',
    requestKey: `p157-d5-${crypto.randomUUID()}`, localDate: '2026-12-11', timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '记录节奏还是稳定，暂时没有更多结论。',
    requestKey: `p157-d6-${crypto.randomUUID()}`, localDate: '2026-12-12', timezone: 'Asia/Shanghai',
  });

  const knowledge = await addKnowledgeSource({
    ownerId: owner, name: '协作机制资料', kind: 'text',
    content: '协作机制的资料强调流程与反馈，协作机制不是加人就能解决。',
  });
  const idea1 = await addIdeaCard({
    ownerId: owner, projectId: project, tag: '协作机制', source: 'user',
    content: '协作机制的关键问题是流程与反馈如何闭环？',
  });
  const idea2 = await addIdeaCard({
    ownerId: owner, projectId: project, tag: '阅读习惯', source: 'user',
    content: '阅读习惯与环境线索的关系值得讨论。',
  });
  const idea3 = await addIdeaCard({
    ownerId: owner, projectId: project, tag: '阅读习惯', source: 'user',
    content: '阅读习惯需要更多观察。',
  });
  const writing = await createWritingOutput(owner, {
    projectId: project, title: '协作机制草稿',
    profile: {
      contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'article_platform',
      audience: { description: '团队负责人' }, constraints: { desiredTone: '克制' },
    },
  });
  await addOutputBlock(owner, {
    outputId: writing.output.id, blockType: 'section',
    content: '协作机制在本地稿子里已经写过一版，可以继续延伸。',
  });
  const existingTopic = await createTopic(owner, {
    rawInput: '已有的协作机制选题', title: '已有协作机制选题', sourceType: 'manual_capture',
  });

  /* ---------- 3. 全来源盘点与筛选 ---------- */
  const collected = await collectDiscoverySources(owner, { includeInsights: true });
  const types = Object.keys(collected.counts);
  for (const t of ['daily_entry', 'knowledge_source', 'idea_card', 'writing_output', 'topic']) {
    assert(types.includes(t), `来源盘点应包含 ${t}`);
  }
  assert(collected.sources.every((s) => s.fingerprint === sourceFingerprint(s.text)), '来源指纹应与文本一致');
  ok(`全来源盘点：${types.length} 类来源、共 ${collected.sources.length} 条，指纹稳定`);

  await generateReview(owner, { from: '2026-12-01', to: '2026-12-14' }, 'custom:insight-source:2026-12', { mode: 'rule' });
  const withInsight = await collectDiscoverySources(owner, { includeInsights: true, sourceTypes: ['thought_insight'] });
  assert(withInsight.counts.thought_insight > 0, '思想洞察应可作为来源');
  ok('思想洞察入源：复盘产物可参与下一轮发现');

  const dailyOnly = await collectDiscoverySources(owner, { sourceTypes: ['daily_entry'] });
  assert(Object.keys(dailyOnly.counts).length === 1 && dailyOnly.counts.daily_entry > 0, '来源类型筛选应生效');
  const keywordOnly = await collectDiscoverySources(owner, { keyword: '阅读习惯' });
  assert(keywordOnly.sources.length > 0 && keywordOnly.sources.every((s) => `${s.title}${s.text}`.includes('阅读习惯')), '关键词筛选应生效');
  ok('来源范围控制：类型与关键词均按授权范围过滤');

  /* ---------- 4. 规则发现与证据忠实 ---------- */
  const ruled = ruleDiscover(collected.sources);
  assert(ruled.candidates.length > 0, '多类来源应产出规则候选');
  const sourceByKey = new Map(collected.sources.map((s) => [`${s.type}:${s.id}`, s]));
  for (const c of ruled.candidates) {
    assert(c.evidence.length > 0, '候选必须带真实证据');
    assert(c.evidence.every((e) => {
      const s = sourceByKey.get(`${e.type}:${e.id}`);
      return s && (s.text.includes(e.excerpt) || s.title.includes(e.excerpt));
    }), '逐字摘录必须来自真实来源');
  }
  ok(`证据忠实：${ruled.candidates.length} 个候选全部引用真实来源与逐字片段`);

  // 纯思想资产子集：没有经历线索/外部资料/冲突词时，应归为「思想洞察型」而非硬套其他标签。
  const insightOnlySources = collected.sources.filter((s) => s.type === 'idea_card' && s.text.includes('阅读习惯'));
  const insightOnly = ruleDiscover(insightOnlySources);
  assert(insightOnly.candidates.some((c) => c.opportunityTypes.includes('insight')), '纯思想关联应可归为思想洞察型');
  const opportunityTypes = new Set([...ruled.candidates, ...insightOnly.candidates].flatMap((c) => c.opportunityTypes));
  for (const t of ['personal_experience', 'insight', 'knowledge_link', 'content_extension', 'collision']) {
    assert(opportunityTypes.has(t), `应覆盖机会类型 ${t}`);
  }
  ok('五类机会：个人经历/思想洞察/知识关联/内容延伸/思想碰撞均可见');

  const related = ruled.candidates.find((c) => c.evidence.some((e) => e.type === 'knowledge_source'));
  assert(related && related.evidence.length >= 2, '知识关联候选应跨至少两类来源');
  assert([...ruled.candidates, ...insightOnly.candidates].some((c) => c.gaps.length > 0), '素材不足时应如实写缺口');
  assert(ruled.candidates.every((c) => c.quality.length >= 4), '候选应给出可解释的质量维度，不给总分');
  ok('跨来源关联：证据合并、缺口与质量维度可解释');

  /* ---------- 5. 虚假来源与无 Key ---------- */
  const validEvidence = [{
    type: 'daily_entry', id: e1.id, excerpt: '我在团队里实践协作机制', relation: '共同主题',
  }];
  const fakeEvidence = [{
    type: 'daily_entry', id: crypto.randomUUID(), excerpt: '我在团队里实践协作机制', relation: '共同主题',
  }, {
    type: 'daily_entry', id: e1.id, excerpt: '我从来没有说过这句话', relation: '共同主题',
  }];
  assert(filterFaithfulEvidence(validEvidence, collected.sources).length === 1, '真实来源摘录应保留');
  assert(filterFaithfulEvidence(fakeEvidence, collected.sources).length === 0, '虚构来源与虚构片段必须全部过滤');
  const keyless = await aiDiscover({ ownerId: owner, sources: collected.sources, config: null });
  assert(keyless.candidates.length === 0 && /未配置/.test(keyless.reason), '无模型 Key 时不得冒充 AI');
  ok('模型纪律：虚假引用被拒，无 Key 明确不调用 AI');

  /* ---------- 6. 落库与增量更新 ---------- */
  const firstRun = await runTopicDiscovery({
    ownerId: owner, mode: 'rule', scope: { includeInsights: true }, idempotencyKey: `p157-run-${crypto.randomUUID()}`,
  });
  assert(firstRun.candidates.length > 0 && firstRun.created > 0, '首次发现应写入候选');
  assert(firstRun.candidates.every((c) => c.origin === 'rule'), '规则发现不得标成 AI');
  const initialCandidates = await listDiscoveryCandidates(owner);
  assert(initialCandidates.length === firstRun.created, '候选数量应与新建数一致');
  ok(`候选落库：${firstRun.created} 条候选，来源与规则标记一致`);

  const secondRun = await runTopicDiscovery({
    ownerId: owner, mode: 'rule', scope: { includeInsights: true }, idempotencyKey: `p157-run-${crypto.randomUUID()}`,
  });
  assert(secondRun.created === 0 && secondRun.updated > 0, '同素材再发现应只更新不重复建候选');
  const afterSecond = await listDiscoveryCandidates(owner);
  assert(afterSecond.length === initialCandidates.length, '增量更新不得复制候选');
  ok('去重与增量：同 dedupeKey 不重复落库，只更新素材与版本');

  const pending = await listPendingSourceEvents(owner);
  assert(pending.length === 0, '发现完成后增量标记应批处理完成');
  ok('增量批处理：来源事件标记在发现后统一置为已处理');

  /* ---------- 7. 与正式选题去重 ---------- */
  const collisionCandidate = firstRun.candidates[0];
  await updateTopic(owner, existingTopic.id, { coreQuestion: collisionCandidate.coreQuestion });
  const afterTopic = await runTopicDiscovery({ ownerId: owner, mode: 'rule', idempotencyKey: `p157-run-${crypto.randomUUID()}` });
  assert(!afterTopic.candidates.some((c) => c.dedupeKey === collisionCandidate.dedupeKey), '已是正式选题的核心问题不应重复推荐');
  ok('正式选题去重：已存在的问题不再作为新候选返回');

  /* ---------- 8. 作者操作：修改/暂缓/幂等 ---------- */
  const target = initialCandidates.find((c) => c.status === 'new' && c.id !== collisionCandidate.dedupeKey) ?? initialCandidates[0];
  const modifyKey = `p157-modify-${crypto.randomUUID()}`;
  const modified = await actOnCandidate({
    ownerId: owner, candidateId: target.id, action: 'modify', title: '作者改过的标题', requestKey: modifyKey,
  });
  const modifiedAgain = await actOnCandidate({
    ownerId: owner, candidateId: target.id, action: 'modify', title: '作者改过的标题', requestKey: modifyKey,
  });
  assert(modified?.candidate.title === '作者改过的标题' && modified.reused === false, '作者修改应落库');
  assert(modifiedAgain?.reused === true, '重复修改请求应幂等');
  const snoozed = await actOnCandidate({
    ownerId: owner, candidateId: target.id, action: 'snooze', status: 'snoozed', requestKey: `p157-snooze-${crypto.randomUUID()}`,
  });
  assert(snoozed?.candidate.status === 'snoozed', '暂缓应改状态并留痕');
  ok('作者工作流：修改/暂缓生效，重复点击幂等');

  /* ---------- 9. 拒绝后不被增量复活 ---------- */
  const rejectTarget = initialCandidates.find((c) => c.id !== target.id) ?? target;
  await actOnCandidate({
    ownerId: owner, candidateId: rejectTarget.id, action: 'reject', status: 'rejected', requestKey: `p157-reject-${crypto.randomUUID()}`,
  });
  await runTopicDiscovery({ ownerId: owner, mode: 'rule', idempotencyKey: `p157-run-${crypto.randomUUID()}` });
  const rejectedNow = (await getDiscoveryCandidate(owner, rejectTarget.id))?.candidate;
  assert(rejectedNow?.status === 'rejected', '作者拒绝的候选不得被新素材复活');
  ok('作者最终决定：拒绝状态不被后续发现覆盖');

  /* ---------- 10. 深挖任务真实执行 ---------- */
  const deep = await createJob({
    ownerId: owner, jobType: 'topic_discovery', idempotencyKey: `p157-deep-${crypto.randomUUID()}`,
    inputJson: { keyword: '协作机制', sourceTypes: ['daily_entry', 'knowledge_source'], mode: 'rule' },
  });
  await claimJobWithAttempts(owner, deep.job.id);
  const deepResult = await executeP157Job(await getJob(owner, deep.job.id), new AbortController().signal);
  assert(deepResult.resultRef, '深挖任务应返回 discovery run id');
  assert((await completeJob(owner, deep.job.id, deepResult.resultRef))?.status === 'done', '深挖任务应完成');
  ok('深挖闭环：后台任务调用真实发现编排并回写结果');

  /* ---------- 11. 作者确认才进正式选题 ---------- */
  const toTopicTarget = (await listDiscoveryCandidates(owner)).find((c) => c.status === 'new');
  assert(toTopicTarget, '应还有可确认候选');
  const beforeTopics = (await client.query('select count(*)::int n from topics where owner_id=$1', [owner])).rows[0].n;
  const confirmed = await confirmTopicCandidate(owner, toTopicTarget.id);
  assert(confirmed.topicId && confirmed.created === true, '作者确认应创建正式选题');
  const afterTopics = (await client.query('select count(*)::int n from topics where owner_id=$1', [owner])).rows[0].n;
  assert(afterTopics === beforeTopics + 1, '确认前不得已有正式选题');
  const candidateAfter = (await getDiscoveryCandidate(owner, toTopicTarget.id))?.candidate;
  assert(
    candidateAfter?.topicId === confirmed.topicId
      && ['confirmed', 'accepted', 'in_progress'].includes(candidateAfter.status),
    '候选应回指正式选题且进入已确认状态',
  );
  const repeatedConfirm = await confirmTopicCandidate(owner, toTopicTarget.id);
  assert(repeatedConfirm.topicId === confirmed.topicId && repeatedConfirm.created === false, '重复确认不得新建孤儿选题');
  ok('作者确认权：候选不会自动变成正式选题，重复确认幂等且不建孤儿选题');

  /* ---------- 12. 合并需显式确认，被合并候选可追溯 ---------- */
  const mergeA = {
    title: '合并主候选', oneLine: '主候选', opportunityTypes: ['insight'], coreQuestion: '主问题？',
    angle: '角度', discoveryReason: '基于真实来源', evidence: [{ type: 'daily_entry', id: e1.id, excerpt: '协作机制', relation: '共同主题' }],
    materialSufficiency: 'developing', gaps: ['缺反例'], quality: [], dedupeKey: `merge-a-${crypto.randomUUID()}`,
    origin: 'rule', addedValue: '规则层不替作者判断',
  };
  const mergeB = { ...mergeA, title: '合并次候选', dedupeKey: `merge-b-${crypto.randomUUID()}` };
  await saveDiscoveryCandidates(owner, [mergeA, mergeB], { promptVersion: 'p157.1-rule-v1' });
  const savedA = (await listDiscoveryCandidates(owner)).find((c) => c.dedupeKey === mergeA.dedupeKey);
  const savedB = (await listDiscoveryCandidates(owner)).find((c) => c.dedupeKey === mergeB.dedupeKey);
  assert(savedA && savedB, '两条待合并候选应已落库');
  const merged = await confirmMerge({
    ownerId: owner, primaryId: savedA.id, duplicateIds: [savedB.id], requestKey: `p157-merge-${crypto.randomUUID()}`,
  });
  assert(merged === true, '作者确认合并应成功');
  const mergedB = (await getDiscoveryCandidate(owner, savedB.id))?.candidate;
  assert(mergedB?.status === 'merged' && mergedB.mergedInto === savedA.id, '被合并候选应保留并指向主候选');
  const primarySources = (await getDiscoveryCandidate(owner, savedA.id))?.sources ?? [];
  assert(primarySources.length > 0, '主候选应保留归并后的来源');
  ok('合并可追溯：作者显式确认后归并来源，被合并候选不删除');

  /* ---------- 13. owner 隔离 ---------- */
  const foreignList = await listDiscoveryCandidates(other);
  const foreignDetail = await getDiscoveryCandidate(other, savedA.id);
  const foreignAction = await actOnCandidate({
    ownerId: other, candidateId: savedA.id, action: 'reject', status: 'rejected', requestKey: `p157-foreign-${crypto.randomUUID()}`,
  });
  assert(foreignList.length === 0 && foreignDetail === null && foreignAction === null, '跨 owner 不得读写候选');
  const foreignMerge = await confirmMerge({
    ownerId: other, primaryId: savedB.id, duplicateIds: [savedA.id], requestKey: `p157-foreign-merge-${crypto.randomUUID()}`,
  });
  assert(foreignMerge === false, '跨 owner 不得合并候选');
  ok('owner 隔离：列表、详情、操作、合并均拒绝越权');

  /* ---------- 14. 真实写入触发增量标记 ---------- */
  const marked = await client.query(
    'select id from p157_source_events where owner_id=$1 and source_id=$2 and source_type=$3',
    [owner, knowledge.id, 'knowledge_source'],
  );
  assert(marked.rows.length === 1, '知识库写入应触发增量标记');
  const ideaMarked = await client.query(
    'select id from p157_source_events where owner_id=$1 and source_id in ($2,$3,$4) and source_type=$5',
    [owner, idea1.id, idea2.id, idea3.id, 'idea_card'],
  );
  assert(ideaMarked.rows.length === 3, '思想资产写入应触发增量标记');
  const writingMarked = await client.query(
    'select id from p157_source_events where owner_id=$1 and source_id=$2 and source_type=$3',
    [owner, writing.output.id, 'writing_output'],
  );
  assert(writingMarked.rows.length >= 1, '写作草稿写入应触发增量标记');
  ok('增量触发：记一笔/知识库/思想资产/写作草稿都进入统一队列');

} finally {
  await client.query('delete from p157_candidate_sources where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p157_candidate_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from topic_recommendations where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from topic_discovery_runs where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p15_topic_candidates where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from topics where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p15_jobs where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_insights where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_reviews where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from tool_selections where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from output_blocks where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from resolved_profile_snapshots where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from writing_task_profiles where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from writing_outputs where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from idea_cards where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from knowledge_sources where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from projects where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from habit_activities where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p157_source_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from daily_entries where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.7B] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
