/**
 * P11.3 四种内容形态工作流回归（纯函数 + 真库，自清理，不调模型、不读真实配置）。
 * 覆盖：四形态 Schema、篇幅约束、形态结构检查、分块 TRACE、按块确认与导出待确认标记。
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
const { CONTENT_FORMS, blockTypesFor } = await import('../lib/p11/taxonomy.ts');
const {
  validateStructured, validateFormBlocks, validateSpokenBudget,
  validateCourseAlignment, validateResearchCitations, formBlockTypes,
} = await import('../lib/p11/output-schemas.ts');
const {
  buildDraftTaskSpec, renderTaskSpec, deriveLengthHint,
} = await import('../lib/agent/draft-spec.ts');
const { checkDraft, checkBlockTrace, checkFormStructure } = await import('../lib/agent/draft-check.ts');
const { parseDraftBlocks } = await import('../lib/agent/handlers.ts');
const { createWritingOutput, buildOutputExport, outputExportToMarkdown } = await import('../lib/repo/writing-outputs.ts');
const {
  addOutputBlock, listOutputBlocks, confirmOutputBlock, adoptAiOutputBlock,
  listConfirmedOutputBlocks, isConfirmedBlock, BlockValidationError,
} = await import('../lib/repo/output-blocks.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const VALID = {
  long_form: {
    section: { heading: '第一节' }, claim: { statement: '确认不可跳过' },
    evidence: { detail: '返工率下降', sourceId: 'k1' }, transition: { relation: 'cause' },
  },
  spoken_script: {
    beat: { name: '开场', startSeconds: 0, durationSeconds: 10 },
    spoken: { text: '大家好', durationSeconds: 20 },
    visual: { description: '白板', shotType: '中景' },
    caption: { text: '大家好', startSeconds: 0, endSeconds: 5 },
    cta: { action: '订阅', startSeconds: 90 },
  },
  course: {
    objective: { goal: '学会写作', objectiveId: 'o1' },
    module: { name: '模块一' }, lesson: { name: '第一课', minutes: 20 },
    activity: { name: '练习', type: 'exercise' },
    assessment: { name: '测验', objectiveRef: 'o1' },
  },
  research_document: {
    question: { question: '确认是否降低返工' }, method: { name: '访谈', steps: ['抽样'] },
    evidence: { detail: '返工下降', sourceLocator: 'p.12' },
    claim: { statement: '确认降低返工', evidenceRefs: ['p.12'] },
    citation: { source: '某研究', locator: 'p.12' }, limitation: { description: '样本小' },
  },
};

const ctx = {
  projectId: 'p', stage: 'draft',
  goal: { title: '确认', premise: '常被跳过', reader: '团队', promise: '讲清原因', boundary: '不编造', frameworkName: '现象-机制', frameworkParts: ['现象', '机制'] },
  userWords: [{ value: '我带团队时确认被跳过', source: 'user', sourceId: 'w1' }],
  corePoints: [{ value: '确认被跳过是常态', source: 'user', sourceId: 'c1' }],
  confirmedPoints: [], materials: [{ value: '研究说确认降低返工', source: 'knowledge', sourceId: 'k1' }],
  counterEvidence: [], openQuestions: [], avoidExpressions: [],
  structure: [], recentDialogue: [], retrieval: [], driveLevel: 'L3', stageFromRevision: 'draft', aiInferences: [],
};

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();

await client.connect();
try {
  // 1) 四形态 × 全块类型 Schema
  let schemaCount = 0;
  for (const form of CONTENT_FORMS) {
    const types = formBlockTypes(form.id);
    assert(types.length > 0 && types.join(',') === blockTypesFor(form.id).join(','), `${form.id} 块类型与 taxonomy 同源`);
    for (const type of types) {
      const payload = VALID[form.id][type];
      assert(payload, `${form.id}.${type} 缺少测试夹具`);
      assert(validateStructured(form.id, type, payload).ok, `${form.id}.${type} 合法 structured 应通过`);
      assert(validateStructured(form.id, type, {}).ok, `${form.id}.${type} 空 structured 兼容旧块`);
      schemaCount += 1;
    }
  }
  assert(schemaCount === 20, `四形态共 20 个块类型（实际 ${schemaCount}）`);
  assert(!validateStructured('spoken_script', 'section', {}).ok, '错型块被拒');
  assert(!validateStructured('unknown_form', 'section', {}).ok, '未知形态被拒');
  ok(`四形态 Schema：${schemaCount} 个块类型全部校验，错型/未知形态被拒`);

  // 2) 形态级约束：口播预算 / 课程对齐 / 研究定位
  const spokenBlocks = [
    { blockType: 'spoken', structured: { text: 'a', durationSeconds: 30 } },
    { blockType: 'spoken', structured: { text: 'b', durationSeconds: 40 } },
  ];
  assert(validateSpokenBudget(spokenBlocks, 60).ok === false, '口播累计超时长预算应被拒');
  assert(validateSpokenBudget(spokenBlocks, 100).ok, '口播在预算内通过');
  assert(!validateFormBlocks('spoken_script', spokenBlocks, 60).ok, '形态级校验串起时长预算');
  assert(!validateCourseAlignment([
    { blockType: 'objective', structured: { goal: 'a', objectiveId: 'o1' } },
    { blockType: 'assessment', structured: { name: '测', objectiveRef: 'x' } },
  ]).ok, '测评未对齐目标被拒');
  assert(!validateResearchCitations([{ blockType: 'citation', structured: { source: '书' } }]).ok, '引用缺定位被拒');
  assert(!validateStructured('research_document', 'citation', { source: '书' }).ok, 'citation 缺 locator 不入 Schema');
  ok('形态级约束：口播时长预算、课程目标对齐、研究引用定位');

  // 3) lengthHint 来自约束，不写死 300–600
  assert(deriveLengthHint({ targetLength: { min: 800, max: 1200, unit: 'characters' } }).includes('800–1200'), '字数约束进入篇幅提示');
  assert(deriveLengthHint({ targetDurationSeconds: 180 }).includes('180 秒'), '时长预算进入篇幅提示');
  assert(deriveLengthHint().includes('不套固定字数'), '无约束时不编造固定字数');
  const spec = buildDraftTaskSpec(ctx, undefined, [], {
    constraints: { targetLength: { min: 800, max: 1200, unit: 'characters' } },
    outputSchemaVersion: 'p11.3-research_document', blockTypes: ['question', 'method'], traceGranularity: 'block',
  });
  assert(spec.lengthHint.includes('800–1200') && !spec.lengthHint.includes('300–600'), 'spec.lengthHint 来自 Profile 约束');
  assert(spec.outputSchemaVersion === 'p11.3-research_document' && spec.blockTypes.length === 2, '新增可选字段进入 spec');
  assert(spec.traceGranularity === 'block', '默认分块 TRACE 粒度');
  const rendered = renderTaskSpec(spec);
  assert(rendered.includes('每块单独带一行 TRACE') && !rendered.includes('300–600'), 'prompt 要求分块 TRACE 且无固定字数');
  const legacySpec = buildDraftTaskSpec(ctx);
  assert(legacySpec.traceGranularity === 'block' && legacySpec.mustExpress.length > 0, '旧调用方仍拿到全部原字段');
  ok('篇幅与 Prompt：约束驱动、无 300–600 写死、旧字段兼容');

  // 4) 六维 + 形态结构 + 分块 TRACE 检查
  const traceDraft = '确认被跳过是常态。我带团队时确认被跳过。研究说确认降低返工。\nTRACE: c1,w1,k1';
  const report = checkDraft(traceDraft, ['c1', 'w1', 'k1'], spec, {
    form: 'research_document',
    blocks: [
      { blockType: 'question', createdBy: 'ai', sourceRefs: ['c1'], structured: { question: '为何跳过' } },
      { blockType: 'citation', createdBy: 'ai', sourceRefs: [], structured: { source: '书' } },
    ],
  });
  assert(report.checks.length === 6, '六维检查仍是六项，不被 P11.3 污染');
  assert('traceScore' in report && !('totalScore' in report), 'TRACE 独立计分且无总分');
  assert(report.structureChecks.length === 1 && !report.structureChecks[0].ok, '研究形态结构校验发现引用缺定位');
  assert(report.blockTraceChecks.length === 2 && !report.blockTraceChecks[1].ok, '无来源 AI 块被分块 TRACE 拒绝');
  const noSourceChecks = checkBlockTrace([
    { blockType: 'beat', createdBy: 'ai', sourceRefs: [], structured: { noSource: true } },
  ]);
  assert(noSourceChecks.length === 1 && noSourceChecks[0].ok, '显式 no-source 候选通过分块 TRACE');
  const wide = checkBlockTrace([
    { blockType: 'beat', createdBy: 'ai' }, { blockType: 'spoken', createdBy: 'ai' },
  ], ['c1', 'w1']);
  assert(wide.some((c) => !c.ok && c.evidence.includes('宽泛')), '整篇一个宽泛 TRACE 不合格');
  assert(checkFormStructure(undefined, [{ blockType: 'beat' }]).length === 0, '无 form 时形态检查为空，旧行为保持');
  ok('检查器：六维 + 形态结构 + 分块 TRACE，整篇宽泛 TRACE 被拒');

  // 5) 分块 TRACE 解析（不调模型）
  const blockText = '[BLOCK question]\n为什么要确认？\nTRACE: c1\n[BLOCK method]\n访谈团队\nTRACE: k1';
  const parsed = parseDraftBlocks(blockText, new Set(['c1', 'k1']));
  assert(parsed && parsed.blocks.length === 2, '分块草稿解析出两块');
  assert(parsed.blocks[0].blockType === 'question' && parsed.blocks[0].trace[0] === 'c1', '块级 TRACE 归位');
  const noSourceParsed = parseDraftBlocks('[BLOCK beat]\n待补来源\nTRACE: no-source', new Set(['c1']));
  assert(noSourceParsed?.blocks[0].noSource === true, '块级 no-source 被识别');
  assert(parseDraftBlocks('[BLOCK question]\n缺 TRACE', new Set(['c1'])) === null, '块缺 TRACE 解析失败');
  assert(parseDraftBlocks('[BLOCK question]\n正文\nTRACE: bad', new Set(['c1'])) === null, '块引用不存在素材解析失败');
  ok('分块解析：[BLOCK 类型] + 每块 TRACE，no-source 与缺来源各归其位');

  // 6) 真库：写入前校验、按块确认、历史保留、owner 隔离、导出待确认
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P11.3 四形态']);
  const created = {};
  for (const form of CONTENT_FORMS) {
    created[form.id] = await createWritingOutput(owner, {
      projectId: project, title: form.label,
      profile: {
        contentForm: form.id,
        primaryPurpose: form.id === 'research_document' ? 'research' : form.id === 'course' ? 'teach' : 'share',
        channelFamily: 'general', audience: { description: '读者' },
      },
    });
  }
  const countBlocks = async (outputId) => (await client.query(
    'select count(*)::int as n from output_blocks where output_id=$1', [outputId],
  )).rows[0].n;

  for (const form of CONTENT_FORMS) {
    const type = blockTypesFor(form.id)[0];
    const block = await addOutputBlock(owner, {
      outputId: created[form.id].output.id, blockType: type, content: `## ${type}\n正文`,
      structured: VALID[form.id][type], createdBy: 'user',
    });
    assert(block.blockType === type && block.contentVersion === 1, `${form.id} 首块写入成功`);
  }
  ok('四形态首块均写入成功（结构化字段合法）');

  const researchId = created.research_document.output.id;
  const beforeInvalid = await countBlocks(researchId);
  let invalidRejected = false;
  try {
    await addOutputBlock(owner, { outputId: researchId, blockType: 'citation', content: '坏引用', structured: { source: '书' } });
  } catch (error) {
    invalidRejected = error instanceof BlockValidationError && error.message.includes('locator');
  }
  assert(invalidRejected && await countBlocks(researchId) === beforeInvalid, 'structured 校验失败不落库、无半成品');
  let wrongTypeRejected = false;
  try { await addOutputBlock(owner, { outputId: researchId, blockType: 'beat', content: '错型' }); }
  catch { wrongTypeRejected = true; }
  assert(wrongTypeRejected, '非法 blockType 被仓储拒绝');
  ok('校验失败闸门：structured 不合 Schema / blockType 不合法均抛可读错误且不落库');

  const spokenId = created.spoken_script.output.id;
  let noTraceRejected = false;
  try { await addOutputBlock(owner, { outputId: spokenId, blockType: 'beat', content: 'AI 块', createdBy: 'ai' }); }
  catch (error) { noTraceRejected = error instanceof BlockValidationError && error.message.includes('no-source'); }
  assert(noTraceRejected, 'AI 块无 TRACE 且未标 no-source 被拒');
  const aiBlock = await addOutputBlock(owner, {
    outputId: spokenId, blockType: 'beat', content: 'AI 开场', createdBy: 'ai',
    structured: { name: '开场' }, sourceRefs: ['mat-1'], turnId: crypto.randomUUID(),
  });
  assert(!isConfirmedBlock(aiBlock), '未确认 AI 块默认待确认');
  assert((await listConfirmedOutputBlocks(owner, spokenId)).every((b) => b.id !== aiBlock.id), '待确认 AI 块不进入正式正文列表');
  ok('TRACE 闸门：AI 块必须有块级来源或 no-source；未确认块不算正式正文');

  const confirmed = await confirmOutputBlock(owner, spokenId, aiBlock.id, '作者甲');
  assert(confirmed.confirmedBy === '作者甲' && confirmed.id === aiBlock.id, '按块确认写入 confirmed_by');
  assert(isConfirmedBlock(confirmed), '确认后 AI 块成为正式正文');
  const v2 = await addOutputBlock(owner, {
    outputId: spokenId, ordinal: aiBlock.ordinal, blockType: 'beat', content: 'AI 开场修订',
    createdBy: 'ai', structured: { name: '开场修订' }, sourceRefs: ['mat-1'],
  });
  const all = await listOutputBlocks(owner, spokenId, true);
  assert(all.some((b) => b.id === aiBlock.id && b.confirmedBy === '作者甲'), '旧版本及其确认标记保留');
  assert(v2.contentVersion === 2 && !v2.confirmedBy, '新版本为待确认，不继承旧确认');
  let adoptUserRejected = false;
  const userBlockId = (await listOutputBlocks(owner, spokenId, true)).find((b) => b.createdBy === 'user')?.id;
  assert(userBlockId, '存在作者手写块');
  try { await adoptAiOutputBlock(owner, spokenId, userBlockId, '作者甲'); }
  catch { adoptUserRejected = true; }
  assert(adoptUserRejected, '采纳接口不接受作者手写块');
  let attackerConfirmed = false;
  try { await confirmOutputBlock(attacker, spokenId, aiBlock.id, '攻击者'); }
  catch { attackerConfirmed = true; }
  assert(attackerConfirmed, '跨 owner 确认被拒');
  ok('按块确认：写 confirmed_by、保留历史版本、新版本需重确认、越权被拒');

  const exportPayload = await buildOutputExport(owner, spokenId);
  const pending = exportPayload.blocks.find((b) => b.blockType === 'beat' && b.pending);
  assert(pending, '导出标记未确认 AI 块为 pending');
  assert(outputExportToMarkdown(exportPayload).includes('【待确认】'), 'Markdown 导出明确标待确认，不当正式正文');
  await confirmOutputBlock(owner, spokenId, v2.id, '作者乙');
  const confirmedPayload = await buildOutputExport(owner, spokenId);
  assert(confirmedPayload.blocks.some((b) => b.confirmedBy === '作者乙'), '导出携带确认人信息');
  assert(!outputExportToMarkdown(confirmedPayload).includes('【待确认】'), '全部确认后导出不含待确认标记');
  ok('导出：未确认 AI 块标「待确认」，确认块带 confirmed_by');

  console.log(`ALL PASS: P11.3 四形态工作流（PASS ${passed} / FAIL ${failed}）`);
} finally {
  for (const o of [owner, attacker]) {
    await client.query('delete from output_blocks where owner_id=$1', [o]);
    await client.query('delete from resolved_profile_snapshots where owner_id=$1', [o]);
    await client.query('delete from writing_task_profiles where owner_id=$1', [o]);
    await client.query('delete from writing_outputs where owner_id=$1', [o]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
if (failed > 0) process.exit(1);
