/**
 * P11.4b 反向沉淀 / 作者偏好 / 跨项目个人知识进入写作上下文回归（真库 + 纯函数，不调模型）。
 * 覆盖：真实 offset 定位、旧候选不套新正文、SHA-256 查重、AI 建议一律 pending 且不自动确认、
 *      偏好六维作用域与具体性优先、并发 upsert、启用/停用/归档、反馈不固化偏好、
 *      个人知识 SQL 过滤 + BM25 + token 预算、WritingContext 按需注入与不相关不注入、API/UI 契约。
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP8Migrations } = await import('./p8-migrate.mjs');
const { applyP10Migrations } = await import('./p10-migrate.mjs');
const { applyP11Migrations } = await import('./p11-migrate.mjs');
const {
  extractCandidates, locateQuote, sha256Hex, contentDedupeKey,
} = await import('../lib/knowledge/extract.ts');
const { suggestWithAi, AI_SUGGESTION_PREFIX } = await import('../lib/knowledge/extract-ai.ts');
const {
  saveExtractionCandidates, listExtractionCandidates, decideExtractionCandidate,
} = await import('../lib/repo/asset-extraction.ts');
const {
  expressionForDraft, renderDraftPreferences,
} = await import('../lib/style/preferences.ts');
const {
  setStylePreference, listStylePreferences, disableStylePreference, archiveStylePreference,
  enableStylePreference, recordStyleFeedback, decodeFeedbackRefs,
} = await import('../lib/repo/style-preferences.ts');
const { scopeSpecificity, scopeMatches, scopeLabel } = await import('../lib/p11/preference-scope.ts');
const { searchPersonalKnowledge, collectPersonalKnowledge } = await import('../lib/repo/personal-knowledge.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { deleteProjectCascade } = await import('../lib/repo/project-lifecycle.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
const read = (file) => readFileSync(path.resolve(process.cwd(), file), 'utf8');

/* ------------------------- 静态契约 ------------------------- */
{
  const migration = read('db/migrations/0016_p11_knowledge_closure.sql');
  const extractSrc = read('lib/knowledge/extract.ts');
  const route = read('app/api/extraction/route.ts');
  const prefRoute = read('app/api/style-preferences/route.ts');
  const panel = read('components/features/ExtractionPanel.tsx');
  const prefPanel = read('components/features/StylePreferencesPanel.tsx');
  const aiSrc = read('lib/knowledge/extract-ai.ts');
  for (const col of ['source_version_id', 'content_hash', 'dedupe_hash', 'generation_source', 'generation_snapshot_id']) {
    assert(migration.includes(col), `0016 已含 ${col} 列`);
  }
  for (const col of ['scope_form', 'scope_purpose', 'scope_channel_family', 'scope_output_id', 'status', 'verified_at']) {
    assert(migration.includes(col), `0016 已含 style_preferences.${col}`);
  }
  assert(!/input\.body\.indexOf\(quote\)/.test(extractSrc), '抽取不再用 body.indexOf(quote) 定位');
  assert(extractSrc.includes('sha256Hex') && extractSrc.includes('locateQuote'), '抽取用 SHA-256 查重并顺序定位');
  assert(aiSrc.includes('AI_SUGGESTIONS_REQUIRE_CONFIRMATION') && !aiSrc.includes("from '@/lib/db"), 'AI 通道是纯函数，不直接写库');
  assert(route.includes('requireOwnerId') && route.includes('assertOwnsProject') && route.includes('suggestWithAi'), '抽取 API 鉴权并接 AI 建议通道');
  assert(route.includes('decideExtractionCandidate'), '抽取 API 处置走仓储事务');
  assert(prefRoute.includes('requireOwnerId') && prefRoute.includes('recordStyleFeedback') && prefRoute.includes('archiveStylePreference'), '偏好 API 鉴权且支持归档');
  assert(panel.includes('/api/extraction') && panel.includes('AI 建议'), '沉淀面板接入 API 并标 AI 建议');
  assert(prefPanel.includes('/api/style-preferences') && prefPanel.includes('归档'), '偏好面板接入 API 并支持归档');

  // 真实挂载契约：不只是组件文件存在，页面必须 import 并调用，且 projectId 从页面参数来。
  const outputsPage = read('app/studio/[id]/outputs/page.tsx');
  const knowledgePage = read('app/studio/[id]/knowledge/page.tsx');
  const extractionSection = read('components/features/OutputExtractionSection.tsx');
  const shell = read('components/features/WorkbenchShell.tsx');
  assert(outputsPage.includes("import { OutputExtractionSection } from '@/components/features/OutputExtractionSection'")
    && outputsPage.includes('<OutputExtractionSection') && outputsPage.includes('projectId={id}'),
    '内容作品页真实挂载沉淀入口并透传项目 id');
  assert(extractionSection.includes("import { ExtractionPanel } from '@/components/features/ExtractionPanel'")
    && extractionSection.includes('<ExtractionPanel') && extractionSection.includes('projectId={projectId}')
    && extractionSection.includes('blockId'),
    '沉淀入口按选中输出块调用 ExtractionPanel 并带块来源');
  assert(knowledgePage.includes("import { StylePreferencesPanel } from '@/components/features/StylePreferencesPanel'")
    && knowledgePage.includes('<StylePreferencesPanel') && knowledgePage.includes('projectId={id}')
    && knowledgePage.includes('<IdeaRelationsPanel'),
    '知识库页把偏好面板与思想关系面板并列挂载并透传项目 id');
  assert(shell.includes('#style-preferences') && shell.includes('`/studio/${projectId}/knowledge#style-preferences`'),
    '工作台入口可直达表达偏好');
  for (const [name, src] of [
    ['app/studio/[id]/outputs/page.tsx', outputsPage],
    ['app/studio/[id]/knowledge/page.tsx', knowledgePage],
    ['components/features/OutputExtractionSection.tsx', extractionSection],
    ['components/features/ExtractionPanel.tsx', panel],
    ['components/features/StylePreferencesPanel.tsx', prefPanel],
  ]) {
    assert(!/projectId=\{?\s*["'`][0-9a-f-]{8,}/i.test(src), `${name} 未硬编码 projectId`);
  }
  ok('静态契约：迁移列 / 抽取定位 / AI 通道 / API / 面板齐备 / 页面真实挂载');
}

/* --------------------------- 纯函数 --------------------------- */
{
  const sample = '我认为先写清楚问题这句话很重要。我认为先写清楚问题。有一次我在项目里踩过坑，后来才发现根因是需求没定。';
  const candidates = extractCandidates({ chapterId: 'c1', title: 't', body: sample, existingContents: [] });
  assert(candidates.length >= 1, '抽到候选');
  for (const c of candidates) {
    assert(sample.slice(c.offset, c.offset + c.length) === c.quote, '每条候选 offset 指向真实原文');
  }
  const second = candidates.find((c) => c.quote === '有一次我在项目里踩过坑，后来才发现根因是需求没定。');
  assert(second && sample.slice(second.offset, second.offset + second.length) === second.quote, '后段候选 offset 不被同文前缀劫持');
  assert(sha256Hex('中文去重') === createHash('sha256').update('中文去重', 'utf8').digest('hex'), 'SHA-256 与 node:crypto 一致');
  assert(contentDedupeKey('甲句') !== contentDedupeKey('乙句') && contentDedupeKey('甲句').startsWith('sha256:'), '查重键按内容取 SHA-256');
  assert(locateQuote('abc abc', 'abc', 1)?.offset === 4, '顺序游标定位第二次出现');
  assert(candidates.every((c) => c.generationSource === 'rule'), '规则候选标 generation_source=rule');
  ok('抽取纯函数：真实定位 / SHA-256 / 规则来源标记');
}

{
  const body = '我认为先写清楚问题。有一次我在项目里踩过坑。我喜欢动笔前先看结构。';
  let calls = 0;
  const outcome = await suggestWithAi({
    title: 't',
    body,
    known: ['我认为先写清楚问题。'],
    call: async () => {
      calls += 1;
      return [
        { quote: '我喜欢动笔前先看结构。', objectType: 'preference' },
        { quote: '这句话正文里没有', objectType: 'claim' },
        { quote: '有一次我在项目里踩过坑。', objectType: '不存在的类型' },
        { quote: '我认为先写清楚问题。', objectType: 'claim' },
      ];
    },
  });
  assert(calls === 1, 'AI 调用器只注入调用一次');
  assert(outcome.candidates.length === 1, '只保留正文真实存在、类型合法、不重复的建议');
  const only = outcome.candidates[0];
  assert(only.generationSource === 'ai' && only.aiSuggestion === true, 'AI 建议标 generation_source=ai');
  assert(only.content.startsWith(AI_SUGGESTION_PREFIX), 'AI 建议内容显式标「AI 建议」');
  assert(body.slice(only.offset, only.offset + only.length) === only.quote, 'AI 建议也带真实 offset');
  assert(outcome.rejected === 3, '伪造/非法/重复建议被丢弃');
  const failed = await suggestWithAi({ title: 't', body, known: [], call: async () => { throw new Error('模型超时'); } });
  assert(failed.candidates.length === 0 && failed.failure === '模型超时', '调用器失败返回空候选与原因，不编造建议');
  ok('AI 建议通道：逐字校验 / 非法丢弃 / 失败不编造');
}

{
  const output = { projectId: 'p', outputId: 'o', form: 'long_form', purpose: 'persuade', channelFamily: 'article_platform' };
  const global = { projectId: null };
  const project = { projectId: 'p' };
  const form = { scopeForm: 'long_form' };
  const purpose = { scopePurpose: 'persuade' };
  const channel = { scopeChannelFamily: 'article_platform' };
  const single = { scopeOutputId: 'o' };
  assert(scopeSpecificity(single) > scopeSpecificity(channel)
    && scopeSpecificity(channel) > scopeSpecificity(purpose)
    && scopeSpecificity(purpose) > scopeSpecificity(form)
    && scopeSpecificity(form) > scopeSpecificity(project)
    && scopeSpecificity(project) > scopeSpecificity(global), '具体性：输出>渠道>目的>形态>项目>全局');
  assert(scopeMatches(global, output) && scopeMatches(single, output) && !scopeMatches(single, { ...output, outputId: 'x' }), '作用域匹配/不匹配');
  assert(scopeMatches(form, { projectId: 'p', form: 'long_form' }) && !scopeMatches(form, { projectId: 'p', form: 'course' }), '形态作用域只在同形态生效');
  assert(scopeLabel(single).length > 0 && scopeLabel(global) === '全局', '作用域有人话标签');

  const prefs = [
    { dimension: 'tone', mode: 'preferred', enabled: true, status: 'preferred', value: { text: '全局口吻' }, scopeProjectId: null },
    { dimension: 'tone', mode: 'preferred', enabled: true, status: 'preferred', value: { text: '项目口吻' }, scopeProjectId: 'p' },
    { dimension: 'tone', mode: 'preferred', enabled: true, status: 'preferred', value: { text: '渠道口吻' }, scopeProjectId: null, scopeChannelFamily: 'article_platform' },
    { dimension: 'tone', mode: 'preferred', enabled: true, status: 'preferred', value: { text: '输出口吻' }, scopeProjectId: null, scopeOutputId: 'o' },
    { dimension: 'opening', mode: 'preferred', enabled: false, status: 'disabled', value: { text: '停用开头' }, scopeProjectId: null },
    { dimension: 'structure', mode: 'preferred', enabled: true, status: 'archived', value: { text: '归档结构' }, scopeProjectId: null },
    { dimension: 'evidence-style', mode: 'suggested', enabled: true, status: 'preferred', value: { text: '系统建议' }, scopeProjectId: null },
  ];
  const picked = expressionForDraft(prefs, 'p', { outputId: 'o', form: 'long_form', purpose: 'persuade', channelFamily: 'article_platform' });
  assert(picked.length === 1 && picked[0].text === '输出口吻', '同维度冲突按具体性优先，只留最具体一条');
  const withoutOutput = expressionForDraft(prefs, 'p', { form: 'long_form', purpose: 'persuade', channelFamily: 'article_platform' });
  assert(withoutOutput[0].text === '渠道口吻', '没有单一输出时退到渠道作用域');
  const projectOnly = expressionForDraft(prefs, 'p');
  assert(projectOnly[0].text === '项目口吻', '只给项目时用项目级偏好');
  assert(!JSON.stringify(picked).includes('停用开头') && !JSON.stringify(picked).includes('归档结构') && !JSON.stringify(picked).includes('系统建议'), '停用/归档/建议都不进 Prompt');
  assert(renderDraftPreferences(picked).includes('作者主动确认') && renderDraftPreferences(picked).includes('此输出'), '偏好段落标来源与作用域');
  ok('偏好纯函数：六维作用域 / 具体性优先 / 停用归档与建议不注入');
}

/* ----------------------------- 真库 ----------------------------- */
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP8Migrations(client);
await applyP10Migrations(client);
await applyP11Migrations(client);

const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const bodyV1 = '我认为写作要先写清楚问题再动笔。有一次我在项目里踩过坑。';
const bodyV2 = '开头先放一句题外话。我认为写作要先写清楚问题再动笔。有一次我在项目里踩过坑。';
const outputId = crypto.randomUUID();
const blockId = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [projectA, owner, '沉淀项目A', projectB, '沉淀项目B']);
  await client.query('insert into chapters (id, project_id, idx, title, body) values ($1,$2,1,$3,$4)',
    [chapterId, projectA, '第一章', bodyV2]);
  await client.query(
    `insert into chapter_versions (id, project_id, chapter_id, owner_id, content_version, title, body, change_kind)
     values ($1,$2,$3,$4,1,$5,$6,'save')`,
    [crypto.randomUUID(), projectA, chapterId, owner, '第一章', bodyV2],
  );
  await client.query(
    `insert into writing_outputs (id, project_id, owner_id, title, audience, task_constraints) values ($1,$2,$3,'输出', '{}'::jsonb, '{}'::jsonb)`,
    [outputId, projectA, owner],
  );
  await client.query(
    `insert into output_blocks (id, project_id, owner_id, output_id, ordinal, block_type, content, plain_text, content_hash)
     values ($1,$2,$3,$4,1,'section',$5,$5,$6)`,
    [blockId, projectA, owner, outputId, '我喜欢动笔前先给作者看一版结构。', sha256Hex('我喜欢动笔前先给作者看一版结构。')],
  );

  // ① 旧候选（按 bodyV1 算的 offset）保存到新版正文：必须重新定位，不能套旧 offset。
  const staleCandidates = extractCandidates({ chapterId, title: '第一章', body: bodyV1, existingContents: [] });
  assert(staleCandidates.length >= 2, '旧正文抽到候选');
  const saved = await saveExtractionCandidates({
    ownerId: owner, projectId: projectA, chapterId, chapterTitle: '第一章',
    chapterBody: bodyV2, candidates: staleCandidates,
  });
  assert(saved === staleCandidates.length, '新版正文仍能定位并落库');
  const rows = await client.query(
    `select id, quote, "offset", length, content_hash, source_version_id, dedupe_hash, generation_source, status
     from asset_extraction_suggestions where project_id=$1 order by created_at`, [projectA],
  );
  assert(rows.rows.length === staleCandidates.length, '候选落库条数正确');
  for (const row of rows.rows) {
    assert(bodyV2.slice(row.offset, row.offset + row.length) === row.quote, '落库后 quote 与新正文位置严格一致');
    assert(row.content_hash === sha256Hex(bodyV2), 'content_hash 对应来源版本正文');
    assert(row.source_version_id, '候选回指来源版本 id');
    assert(row.dedupe_hash && row.dedupe_hash.length === 64, 'dedupe_hash 为 SHA-256');
    assert(row.generation_source === 'rule' && row.status === 'pending', '规则候选 pending');
  }
  const later = rows.rows.find((r) => r.quote === '我认为写作要先写清楚问题再动笔。');
  assert(later.offset > 0, '旧 offset(0) 没有套到新正文开头');

  // ② 写作输出块来源：content_hash / block_id 落库
  const blockSaved = await saveExtractionCandidates({
    ownerId: owner, projectId: projectA, chapterId, chapterTitle: '输出块',
    chapterBody: '我喜欢动笔前先给作者看一版结构。',
    candidates: [{
      objectType: 'preference', category: '表达偏好', quote: '我喜欢动笔前先给作者看一版结构。',
      offset: 0, length: 17, content: '我喜欢动笔前先给作者看一版结构。',
      dedupeKey: contentDedupeKey('我喜欢动笔前先给作者看一版结构。'), generationSource: 'rule',
    }],
    outputId, blockId, sourceKind: 'output_block',
  });
  assert(blockSaved === 1, '写作输出块也能沉淀候选');
  const blockRow = await client.query(
    `select block_id, output_id, source_kind, content_hash, source_version_id from asset_extraction_suggestions where block_id=$1`,
    [blockId],
  );
  assert(blockRow.rows.length === 1 && blockRow.rows[0].source_kind === 'output_block'
    && blockRow.rows[0].source_version_id === blockId, '输出块候选回指块版本与 content_hash');

  // ③ AI 建议落库：generation_source=ai、pending，绝不自动落 idea_cards
  const aiOutcome = await suggestWithAi({
    title: '第一章', body: bodyV2, known: rows.rows.map((r) => r.quote),
    call: async () => [{ quote: '开头先放一句题外话。', objectType: 'claim' }],
  });
  const cardsBefore = (await client.query('select count(*)::int as n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  await saveExtractionCandidates({
    ownerId: owner, projectId: projectA, chapterId, chapterTitle: '第一章', chapterBody: bodyV2,
    candidates: aiOutcome.candidates,
  });
  const aiRow = await client.query(
    `select generation_source, status, content from asset_extraction_suggestions where owner_id=$1 and generation_source='ai'`,
    [owner],
  );
  assert(aiRow.rows.length === 1 && aiRow.rows[0].status === 'pending', 'AI 建议落库即 pending');
  assert(aiRow.rows[0].content.startsWith(AI_SUGGESTION_PREFIX), 'AI 建议内容带「AI 建议」标记');
  assert((await client.query('select count(*)::int as n from idea_cards where owner_id=$1', [owner])).rows[0].n === cardsBefore,
    'AI 建议不自动写 idea_cards');

  // ④ 并发确认只成功一次
  const target = rows.rows[0];
  const decisions = await Promise.all([
    decideExtractionCandidate({ ownerId: owner, candidateId: target.id, decision: 'confirmed' }),
    decideExtractionCandidate({ ownerId: owner, candidateId: target.id, decision: 'confirmed' }),
  ]);
  assert(decisions.filter(Boolean).length === 1, '并发确认同一候选只成功一次');
  const cardCount = await client.query('select count(*)::int as n from idea_cards where owner_id=$1', [owner]);
  assert(cardCount.rows[0].n === cardsBefore + 1, '只落一条思想资产');
  assert((await decideExtractionCandidate({ ownerId: attacker, candidateId: rows.rows[1].id, decision: 'confirmed' })) === null,
    '他人不能确认我的候选');

  // ⑤ 项目范围校验
  let crossProject = false;
  try {
    await saveExtractionCandidates({
      ownerId: attacker, projectId: projectA, chapterId, chapterTitle: '第一章', chapterBody: bodyV2, candidates: [],
    });
  } catch { crossProject = true; }
  assert(crossProject, '他人不能往我的项目写候选');
  ok('沉淀落库：真实定位 / 来源版本 hash / AI 一律 pending / 并发只成功一次');

  /* -------------------------- 偏好真库 -------------------------- */
  await setStylePreference({
    ownerId: owner, dimension: 'tone', mode: 'preferred', enabled: true, value: { text: '平实口吻' },
  });
  const channelPref = await setStylePreference({
    ownerId: owner, dimension: 'tone', mode: 'preferred', enabled: true, value: { text: '图文口吻' },
    scopeChannelFamily: 'article_platform',
  });
  const outputPref = await setStylePreference({
    ownerId: owner, dimension: 'tone', mode: 'preferred', enabled: true, value: { text: '这一篇的口吻' },
    projectId: projectA, scopeOutputId: outputId, scopeForm: 'long_form',
  });
  const [p1, p2] = await Promise.all([
    setStylePreference({ ownerId: owner, dimension: 'opening', mode: 'preferred', enabled: true, value: { text: '先抛问题' }, projectId: projectA }),
    setStylePreference({ ownerId: owner, dimension: 'opening', mode: 'preferred', enabled: true, value: { text: '先抛问题（改）' }, projectId: projectA }),
  ]);
  assert(p1.id === p2.id, '并发 upsert 同一维度/作用域只留一行');
  const openingRows = await client.query(
    'select count(*)::int as n from style_preferences where owner_id=$1 and dimension=$2', [owner, 'opening'],
  );
  assert(openingRows.rows[0].n === 1, '唯一索引兜住并发重复写入');

  const all = await listStylePreferences(owner, projectA);
  assert(all.length === 4, '全局/渠道/输出/项目四条作用域偏好并存');
  const applied = expressionForDraft(all, projectA, { outputId, form: 'long_form', channelFamily: 'article_platform' });
  assert(applied[0].text === '这一篇的口吻', '最具体作用域（单一输出）优先注入');
  assert(applied.some((p) => p.text.startsWith('先抛问题')), '另有维度的偏好也注入');
  assert(!applied.some((p) => p.text === '图文口吻'), '同维度只取最具体一条');

  assert(await disableStylePreference(owner, outputPref.id), '停用偏好成功');
  const afterDisable = await listStylePreferences(owner, projectA);
  assert(!expressionForDraft(afterDisable, projectA, { outputId, form: 'long_form', channelFamily: 'article_platform' })
    .some((p) => p.text === '这一篇的口吻'), '停用后立即不注入');
  assert(await enableStylePreference(owner, outputPref.id), '重新启用成功');
  assert(await archiveStylePreference(owner, channelPref.id), '归档成功');
  const afterArchive = await listStylePreferences(owner, projectA);
  assert(!afterArchive.some((p) => p.id === channelPref.id), '归档后不出现在默认管理列表');
  assert((await listStylePreferences(owner, projectA, { status: 'archived' })).some((p) => p.id === channelPref.id), '归档项可显式查看');
  assert(await disableStylePreference(attacker, outputPref.id) === false, '他人不能停用我的偏好');

  let badScope = false;
  try {
    await setStylePreference({
      ownerId: owner, dimension: 'tone', mode: 'preferred', enabled: true,
      value: { text: 'x' }, scopeForm: 'not-a-form',
    });
  } catch { badScope = true; }
  assert(badScope, '非法作用域拒绝落库');
  let foreignOutput = false;
  try {
    await setStylePreference({
      ownerId: attacker, dimension: 'tone', mode: 'preferred', enabled: true,
      value: { text: 'x' }, scopeOutputId: outputId,
    });
  } catch { foreignOutput = true; }
  assert(foreignOutput, '他人不能挂我的输出作用域');

  const before = (await client.query('select count(*)::int as n from style_preferences where owner_id=$1', [owner])).rows[0].n;
  const feedback = await recordStyleFeedback({
    ownerId: owner, projectId: projectA, action: 'modified', preferenceKey: 'tone',
    outputId, blockId, resolvedSnapshotId: crypto.randomUUID(), turnId: crypto.randomUUID(),
  });
  const refs = decodeFeedbackRefs(feedback.preferenceKey);
  assert(refs.outputId === outputId && refs.blockId === blockId && refs.key === 'tone' && feedback.turnId, '反馈带输出/块/快照/turn 引用');
  assert((await client.query('select count(*)::int as n from style_preferences where owner_id=$1', [owner])).rows[0].n === before,
    '反馈不自动生成偏好');
  ok('偏好真库：六维作用域 / 并发 upsert / 停用归档 / 反馈不固化');

  /* --------------------- 个人知识与写作上下文 --------------------- */
  await client.query(
    `insert into idea_cards (project_id, owner_id, tag, content, source, object_type, status)
     values ($1,$2,'claim','跨项目复用的论证结构','user','claim','confirmed')`, [projectB, owner],
  );
  await client.query(
    `insert into idea_cards (project_id, owner_id, tag, content, source, object_type, status)
     values ($1,$2,'claim','AI 猜的跨项目观点','ai','claim','pending')`, [projectB, owner],
  );
  const hits = await searchPersonalKnowledge(owner, { query: '跨项目复用的论证结构', kinds: ['idea'], limit: 5 });
  assert(hits.length >= 1 && hits[0].projectTitle === '沉淀项目B', 'BM25 命中带来源项目');
  assert(hits.every((h) => h.id !== undefined && h.timeliness), '每条带时效口径');
  assert((await searchPersonalKnowledge(owner, { query: '完全不相关的量子色动力学', kinds: ['idea'] })).length === 0,
    '不相关查询不返回命中');
  const batch = await collectPersonalKnowledge(owner, { query: '跨项目复用的论证结构', kinds: ['idea'], limit: 2, tokenBudget: 10 });
  assert(batch.count <= 2 && batch.tokens <= 60 && batch.tokenBudget === 10, '结果数与 token 预算可控');

  const ctx = await buildWritingContext({
    ownerId: owner, projectId: projectA, stage: 'draft', personal: { query: '跨项目复用的论证结构' },
  });
  const personal = ctx.personalKnowledge;
  assert(personal.length >= 1 && personal.some((p) => p.value.includes('沉淀项目B')), '起草上下文注入跨项目个人知识并标来源项目');
  assert(personal.every((p) => p.source.startsWith('personal:')), '个人知识命中带 personal: 来源类型');
  assert(!personal.some((p) => p.value.includes('AI 猜的跨项目观点')), '未确认 AI 资产不进作者观点上下文');
  assert(ctx.personalKnowledgeMeta.count === personal.length && ctx.personalKnowledgeMeta.tokenBudget > 0, '上下文带命中数与 token 预算');

  const offCtx = await buildWritingContext({ ownerId: owner, projectId: projectA, stage: 'draft', personal: { enabled: false } });
  assert(offCtx.personalKnowledge.length === 0 && offCtx.personalKnowledgeMeta.skipped.length > 0, '可显式关闭个人知识注入');
  const unrelated = await buildWritingContext({
    ownerId: owner, projectId: projectA, stage: 'draft', personal: { query: '完全不相关的量子色动力学' },
  });
  assert(unrelated.personalKnowledge.length === 0, '不相关时不注入');
  ok('个人知识进上下文：按需注入 / 不相关不注入 / 不冒充作者观点 / 预算可控');

  /* ------------------------ 项目删除生命周期 ------------------------ */
  const projectC = crypto.randomUUID();
  const outputC = crypto.randomUUID();
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [projectC, owner, '待删项目C']);
  await client.query(
    `insert into writing_outputs (id, project_id, owner_id, title, audience, task_constraints)
     values ($1,$2,$3,'C 输出','{}'::jsonb,'{}'::jsonb)`, [outputC, projectC, owner],
  );
  const scopedToOutput = await setStylePreference({
    ownerId: owner, dimension: 'structure', mode: 'preferred', enabled: true,
    value: { text: 'C 专属结构' }, projectId: projectC, scopeOutputId: outputC,
  });
  const deleted = await deleteProjectCascade(owner, projectC);
  assert(deleted.ok, '删除项目成功');
  const afterDelete = await client.query('select enabled, status, scope_project_id from style_preferences where id=$1', [scopedToOutput.id]);
  assert(afterDelete.rows.length === 1 && afterDelete.rows[0].status === 'archived' && afterDelete.rows[0].enabled === false,
    '删项目后绑定被删输出的偏好归档停用，不悬空生效');
  assert(afterDelete.rows[0].scope_project_id === null, '删项目只清项目级 scope，不删作者偏好');
  ok('生命周期：删项目归档输出作用域偏好并清项目 scope');

  console.log('ALL PASS: P11.4b 反向沉淀 + 作者偏好 + 跨项目个人知识回归通过');
} finally {
  await client.query('delete from style_feedback where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from style_preferences where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from asset_extraction_suggestions where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from idea_cards where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from chapter_versions where owner_id=$1', [owner]);
  await client.query('delete from output_blocks where owner_id=$1', [owner]);
  await client.query('delete from writing_outputs where owner_id=$1', [owner]);
  await client.query('delete from chapters where project_id in (select id from projects where owner_id=$1)', [owner]);
  await client.query('delete from writing_context_snapshots where owner_id=$1', [owner]);
  await client.query('delete from project_revisions where owner_id=$1', [owner]);
  await client.query('delete from knowledge_sources where owner_id=$1', [owner]);
  await client.query('delete from idea_relations where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from messages where owner_id=$1 or owner_id=$2', [owner, attacker]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
