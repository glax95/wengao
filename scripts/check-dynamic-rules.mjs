/**
 * 动态规则真实回归：直接调用仓储层、门禁、朱批与审校引擎跑数据库，
 * 覆盖种子、启停、跨书隔离、自定义判定、默认规则不可改、归属校验与零规则。
 * 不靠 regex 锁源码，不自己造假种子。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) {
  console.error('FAIL: 无 DATABASE_URL');
  process.exit(1);
}
process.env.DATABASE_URL = dbUrl;

register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { DEFAULT_RULES } = await import('../lib/standard/default-rules.ts');
const { BOOK_RULES } = await import('../lib/standard/book-rules.ts');
const {
  ensureRuleLibrary,
  listOwnerRules,
  initializeProjectRules,
  listProjectRules,
  listEnabledRules,
  setRuleEnabled,
  createCustomRule,
  updateCustomRule,
  deleteCustomRule,
  saveRuleJudgment,
  listRuleJudgments,
  deleteProjectRuleData,
} = await import('../lib/repo/rules.ts');
const { checkChapter, gateSummary, countHan } = await import('../lib/standard/gates.ts');
const { auditBook, auditSummary } = await import('../lib/standard/audit.ts');
const { buildBrief, pickInterviewQuestions } = await import('../lib/coach/engine.ts');

function ok(label) {
  console.log(`PASS: ${label}`);
}
function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
    throw new Error(message);
  }
}
async function mustThrow(fn, message) {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  assert(threw, message);
}

const client = new pg.Client({ connectionString: dbUrl });
const ownerId = crypto.randomUUID();
const otherOwnerId = crypto.randomUUID();
const projectId = crypto.randomUUID();
const secondProjectId = crypto.randomUUID();
const zeroProjectId = crypto.randomUUID();
const otherProjectId = crypto.randomUUID();

function insertProject(id, owner, title) {
  return client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, owner, title, '', '', '', '', '', [], ''],
  );
}

try {
  await client.connect();
  for (const owner of [ownerId, otherOwnerId]) {
    await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  }
  for (const [id, owner, title] of [
    [projectId, ownerId, '动态规则回归'],
    [secondProjectId, ownerId, '跨书隔离'],
    [zeroProjectId, ownerId, '零规则'],
    [otherProjectId, otherOwnerId, '他人稿子'],
  ]) {
    await insertProject(id, owner, title);
  }

  // 1) 种子来自真实定义：核心 + 书中规则，不是脚本自造的 key
  await ensureRuleLibrary(ownerId);
  const { rows: ruleRows } = await client.query('select id, key, name from rules where owner_id=$1', [ownerId]);
  const library = await listOwnerRules(ownerId);
  const expectedCount = DEFAULT_RULES.length + BOOK_RULES.length;
  assert(library.length === expectedCount, `种子条数应为 ${expectedCount}`);
  const allSeeds = [...DEFAULT_RULES, ...BOOK_RULES];
  assert(
    library.every((r) => r.builtIn && allSeeds.some((d) => d.id === r.id)),
    '预置规则（核心+书中）必须全部 builtIn 且 key 与定义一致',
  );
  ok(`预置规则按真实定义种子化（${DEFAULT_RULES.length} 核心 + ${BOOK_RULES.length} 书中）`);

  // 2) 新项目默认只启用核心规则；书中 51 条默认关闭，作者按书挑选
  await initializeProjectRules(ownerId, projectId);
  const enabled = await listEnabledRules(ownerId, projectId);
  assert(
    enabled.length === DEFAULT_RULES.length && enabled.every((r) => DEFAULT_RULES.some((d) => d.id === r.id)),
    '新项目应只启用核心规则',
  );
  const bookUuid = ruleRows.find((r) => r.key === 'book-paragraph')?.id;
  assert(bookUuid, '找不到书中规则主键');
  assert(!enabled.some((r) => r.uuid === bookUuid), '书中规则默认必须关闭');
  const projectAll = await listProjectRules(ownerId, projectId);
  assert(
    projectAll.some((r) => r.uuid === bookUuid && !r.enabled),
    '规则页应能看见书中规则且默认关闭',
  );
  ok('新项目默认启用全部核心规则，书中规则默认关闭');

  const mechanismUuid = ruleRows.find((r) => r.key === 'mechanism')?.id;
  const claimUuid = ruleRows.find((r) => r.key === 'claim')?.id;
  const claimName = ruleRows.find((r) => r.key === 'claim')?.name;
  assert(mechanismUuid && claimUuid && claimName, '找不到预置规则主键');

  // 造一章：除因果链外都过门禁，用来验证「关闭的规则真的不参与」
  const claim = '这家修理铺把顾客的报修分成两类，先确认零件再决定能否当天完成，等待时间因此缩短到可预期的范围。';
  const extra =
    '作者把每一次进店的时间记在纸上，并在当晚整理成一张表。表格只留下能复查的项目：时间、零件、结果与顾客自己的描述。';
  const body = [
    '## 现场',
    '杭州的修理铺在雨天的午后只有三个人进门，师傅用十二分钟完成 checkout。作者记下柜台的高度、等待的时间和师傅的手势。这些细节后来成了判断的依据。',
    '## 机制',
    '店主把顾客的问题分成两类。第一类是能当场修好的，第二类是必须换零件的。分类之后，等待时间明显缩短。',
    '## 边界',
    '这套做法在零件的库存不足时不成立。遇到罕见型号，师傅会直接说明无法当天完成，并给出另一个选择。',
    '## 误区',
    '常见的误判是把所有慢都归咎于人手不够。实际情况往往是零件匹配没有提前确认，流程才卡住。',
    '## 本章小结',
    '这一章把现场观察、两类问题与失效条件放在一起，留下了可复述的判断。',
    ...Array.from({ length: 20 }, () => extra),
  ].join('\n\n');
  const chapterInput = { claim, body, isFirstChapter: false };
  const baseline = checkChapter(chapterInput, library);
  assert(baseline.failCount === 1 && baseline.items.some((i) => i.key === 'causal'), '样例应只有因果链未过');
  assert(countHan(body) >= 1100, '样例正文字数应达到门禁阈值');

  // 3) 关闭一条：门禁、朱批、追问都不再带它
  await setRuleEnabled(ownerId, projectId, mechanismUuid, false);
  const afterOff = await listEnabledRules(ownerId, projectId);
  assert(afterOff.length === enabled.length - 1, '关闭一条后启用数应减一');
  assert(!afterOff.some((r) => r.id === 'mechanism'), '关闭的规则不应出现在启用列表');
  const reportOff = checkChapter(chapterInput, afterOff);
  assert(reportOff.ready && !reportOff.items.some((i) => i.ruleId === 'mechanism'), '关闭的规则不参与门禁');
  const briefOff = buildBrief({
    project: { id: projectId, title: 't', premise: '', reader: '', promise: '', modelType: '', frameworkName: '', frameworkParts: [], boundary: '' },
    chapter: { idx: 1, title: '现场', claim, body, gap: '删掉就没有现场观察' },
    report: reportOff,
    chapterCount: 1,
    rules: afterOff,
  });
  assert(!briefOff.marks.some((m) => m.ruleId === 'mechanism'), '关闭的规则不应出现在朱批');
  const questionsOff = pickInterviewQuestions({ answeredTags: [], askedTexts: [], count: 3 }, afterOff);
  assert(questionsOff.every((q) => q.ruleId !== 'mechanism'), '关闭的规则不应出题');
  ok('关闭规则后门禁、朱批与追问一致不再参与');

  // 4) 默认规则不可改名、不可删除
  await mustThrow(
    () => updateCustomRule(ownerId, claimUuid, { name: '改名了', rule: 'x', check: 'x' }),
    '预置规则必须拒绝改名',
  );
  await mustThrow(() => deleteCustomRule(ownerId, claimUuid), '预置规则必须拒绝删除');
  const { rows: afterAttempt } = await client.query('select name from rules where id=$1', [claimUuid]);
  assert(afterAttempt[0]?.name === claimName, '预置规则被改名或删除');
  ok('预置规则不可改名不可删除');

  // 5) 自定义规则：默认启用、人工证据驱动判定
  await createCustomRule(ownerId, projectId, {
    name: '每条都要有现场',
    rule: '每个判断都落到一次现场观察',
    check: '每章至少一次具体现场',
    ask: ['你记得哪一次现场？'],
  });
  const withCustom = await listEnabledRules(ownerId, projectId);
  const custom = withCustom.find((r) => r.id.startsWith('custom-'));
  assert(custom && withCustom.some((r) => r.uuid === custom.uuid), '自定义规则应入库并默认启用');
  const projectRules = await listProjectRules(ownerId, projectId);
  assert(projectRules.some((r) => r.uuid === custom.uuid && r.enabled), '规则页应显示自定义规则为启用');
  await saveRuleJudgment(ownerId, projectId, custom.uuid, true, '第 3 章写了杭州的现场观察');
  const judgments = await listRuleJudgments(ownerId, projectId);
  const project = {
    frameworkName: '', frameworkParts: [], boundary: '', premise: '', reader: '', promise: '',
  };
  const chapters = [{ idx: 1, title: '现场', claim, body, gap: '删掉就没有现场观察' }];
  const passed = auditBook(project, chapters, withCustom, judgments);
  assert(passed.find((i) => i.id === custom.id)?.pass === true, '有证据的自定义规则应通过');
  const noEvidence = auditBook(project, chapters, withCustom, [
    { ruleId: custom.uuid, pass: true, evidence: '   ' },
  ]);
  assert(noEvidence.find((i) => i.id === custom.id)?.pass === false, '空证据不能判通过');
  const noJudgment = auditBook(project, chapters, withCustom, []);
  assert(noJudgment.find((i) => i.id === custom.id)?.pass === false, '无判定不能判通过');
  ok('自定义规则由作者证据判定，无证据一律未过');

  // 5b) 书中规则：显式启用后按同一套人工证据规则判定，无机械代判
  await setRuleEnabled(ownerId, projectId, bookUuid, true);
  const withBook = await listEnabledRules(ownerId, projectId);
  assert(withBook.some((r) => r.uuid === bookUuid), '书中规则显式启用后应生效');
  const bookNoJudgment = auditBook(project, chapters, withBook, []);
  assert(bookNoJudgment.find((i) => i.id === 'book-paragraph')?.pass === false, '书中规则无证据不能判通过');
  await saveRuleJudgment(ownerId, projectId, bookUuid, true, '每段首句都是主题句，主语连成链');
  const bookWithEvidence = auditBook(project, chapters, withBook, await listRuleJudgments(ownerId, projectId));
  assert(bookWithEvidence.find((i) => i.id === 'book-paragraph')?.pass === true, '书中规则有证据应通过');
  const bookReport = checkChapter(chapterInput, withBook);
  assert(!bookReport.items.some((i) => i.ruleId === 'book-paragraph'), '书中规则不产生机械门禁项');
  await mustThrow(() => updateCustomRule(ownerId, bookUuid, { name: '改名', rule: 'x', check: 'x' }), '书中规则不可改名');
  await mustThrow(() => deleteCustomRule(ownerId, bookUuid), '书中规则不可删除');
  ok('书中规则显式启用、人工证据判定、无机械代判、不可改名删除');

  // 6) 每本书独立配置：别书的自定义规则不会自动跑进来，但可显式启用
  await initializeProjectRules(ownerId, secondProjectId);
  const secondRules = await listEnabledRules(ownerId, secondProjectId);
  assert(!secondRules.some((r) => r.uuid === custom.uuid), '别书新增的自定义规则不得自动启用');
  const secondAll = await listProjectRules(ownerId, secondProjectId);
  assert(secondAll.some((r) => r.uuid === custom.uuid && !r.enabled), '规则页应能看见别书的自定义规则且默认关闭');
  await setRuleEnabled(ownerId, secondProjectId, custom.uuid, true);
  assert((await listEnabledRules(ownerId, secondProjectId)).some((r) => r.uuid === custom.uuid), '显式启用后应生效');
  ok('每本书独立配置，自定义规则需显式启用');

  // 7) 归属校验：他人不能读判定、写判定、改开关、删规则或删关联
  const beforeAttackEnabled = (await listEnabledRules(ownerId, projectId)).length;
  const beforeAttackJudgments = (await listRuleJudgments(ownerId, projectId)).length;
  await mustThrow(
    () => setRuleEnabled(otherOwnerId, projectId, claimUuid, false),
    '他人不得改本书规则开关',
  );
  await mustThrow(
    () => saveRuleJudgment(otherOwnerId, projectId, claimUuid, true, '假冒证据'),
    '他人不得写本书判定',
  );
  await mustThrow(() => listRuleJudgments(otherOwnerId, projectId), '他人不得读本书判定');
  await mustThrow(
    () => deleteProjectRuleData(otherOwnerId, projectId),
    '他人不得删本书规则关联',
  );
  await mustThrow(
    () => createCustomRule(otherOwnerId, projectId, { name: 'x', rule: 'x', check: 'x' }),
    '他人不得在本书新增规则',
  );
  await mustThrow(() => deleteCustomRule(otherOwnerId, custom.uuid), '他人不得删作者规则');
  const stillLinked = await listEnabledRules(ownerId, projectId);
  assert(stillLinked.length === beforeAttackEnabled, '越权操作后本书启用规则不应变化');
  assert((await listRuleJudgments(ownerId, projectId)).length === beforeAttackJudgments, '越权操作后本书判定不应变化');
  ok('规则与判定的 ownerId 归属校验有效');

  // 8) 全部关闭时不能报门禁全过
  await initializeProjectRules(ownerId, zeroProjectId);
  for (const rule of await listOwnerRules(ownerId)) {
    await setRuleEnabled(ownerId, zeroProjectId, rule.uuid, false);
  }
  const none = await listEnabledRules(ownerId, zeroProjectId);
  assert(none.length === 0, '全部关闭后启用规则应为空');
  const emptyReport = checkChapter(chapterInput, none);
  assert(emptyReport.total === 0 && !emptyReport.ready, '零启用规则不能判为门禁通过');
  assert(gateSummary(emptyReport).includes('没有启用规则'), '零规则提示应指回规则页');
  assert(auditBook(project, chapters, none, judgments).length === 0, '零规则审校不应生成判定');
  assert(auditSummary([], none).includes('没有启用任何规则'), '零规则审校结论应明确');
  ok('零启用规则明确报「无从判定」');

  console.log('ALL PASS: 动态规则真实回归通过');
} finally {
  await client.query('delete from rule_judgments where project_id in (select unnest($1::uuid[]))', [[projectId, secondProjectId, zeroProjectId, otherProjectId]]);
  await client.query('delete from project_rules where project_id in (select unnest($1::uuid[]))', [[projectId, secondProjectId, zeroProjectId, otherProjectId]]);
  await client.query('delete from rules where owner_id in (select unnest($1::uuid[]))', [[ownerId, otherOwnerId]]);
  await client.query('delete from projects where id in (select unnest($1::uuid[]))', [[projectId, secondProjectId, zeroProjectId, otherProjectId]]);
  await client.query('delete from users where id in (select unnest($1::uuid[]))', [[ownerId, otherOwnerId]]);
  await client.end();
}
