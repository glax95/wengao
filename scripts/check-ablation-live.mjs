/**
 * P5 消融实验真实签名会话端到端抽验。
 * 用 lib/auth/token.ts 真签名发 cookie → 实验列表/对照页可达 →
 * POST 建实验（无模型降级仍留实验+原稿快照）→ GET 详情 →
 * 跨作者/跨项目 404 → apply CAS 回写 → restore 回滚 → 导出 JSON → 清理。
 * 只读写自己创建的数据，结束清理；不用测试后门、不硬编码密钥。
 *
 * 前置：服务已在 TEST_BASE_URL（默认 http://127.0.0.1:3100）启动。
 */
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { Client } = require('pg');

const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3100';
const env = readFileSync(path.resolve('.env.local'), 'utf8');
const dbUrl = env.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = env.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) { console.error('FAIL: 缺 DATABASE_URL/SESSION_SECRET'); process.exit(1); }

function fail(msg) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
function ok(msg) { console.log(`PASS: ${msg}`); }

const dir = mkdtempSync(path.join(tmpdir(), 'wg-p5-live-'));
const tokenFile = path.join(dir, 'token.mjs');
writeFileSync(tokenFile, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const otherOwner = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });
const project = crypto.randomUUID();
const chapterId = crypto.randomUUID();
let experimentId = '';
const foreignProjectId = crypto.randomUUID();
const foreignChapterId = crypto.randomUUID();

async function signCookie(ownerId) {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(tokenFile).href + `?v=${Math.random()}`);
  const value = await token.signOwnerId(ownerId, secret);
  process.env.NODE_ENV = previousEnv;
  return `wg_author=${value}`;
}

async function api(pathname, cookie, init) {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: { cookie, 'content-type': 'application/json', ...(init?.headers ?? {}) },
    redirect: 'manual',
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

try {
  const cookie = await signCookie(owner);
  const otherCookie = await signCookie(otherOwner);
  await client.connect();
  for (const o of [owner, otherOwner]) await client.query('insert into users (id,created_at) values ($1,now())', [o]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P5消融抽验', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章', '核心观点', '原文正文第一段。原文正文第二段。', '删除会缺什么'],
  );
  // 建一条启用规则（核心 claim 已种子化，但这里自建一条自定义规则保证可控）
  const ruleId = crypto.randomUUID();
  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [ruleId, owner, `live-rule-${ruleId.slice(0, 8)}`, '论据充分', '每个观点要有证据', '说明白', '检查证据', 'general:argument', 'draft', JSON.stringify([])],
  );
  await client.query(
    'insert into project_rules (project_id,rule_id,enabled,position) values ($1,$2,true,0)',
    [project, ruleId],
  );

  // 同作者跨书章不能挂到本书实验
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [foreignProjectId, owner, 'P5跨书章', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [foreignChapterId, foreignProjectId, 1, '别书第一章', '别书观点', '别书正文。', '缺口'],
  );
  const crossChapterPost = await api('/api/ablation', cookie, {
    method: 'POST',
    body: JSON.stringify({ projectId: project, chapterId: foreignChapterId, ruleId }),
  });
  if (crossChapterPost.status !== 404) fail(`同作者跨书 chapterId 未被拒绝：${crossChapterPost.status}`);
  ok('同作者跨书章不能挂到本书实验');

  // 1) 实验列表页与规则页真实签名可达
  const page = await fetch(`${base}/studio/${project}/ablation`, { headers: { cookie }, redirect: 'manual' });
  const html = await page.text();
  if (page.status !== 200 || !html.includes('写作规则实验')) fail(`实验页不可达：${page.status}`);
  const rulesPage = await fetch(`${base}/studio/${project}/rules`, { headers: { cookie }, redirect: 'manual' });
  const rulesHtml = await rulesPage.text();
  if (rulesPage.status !== 200 || !rulesHtml.includes('规则消融实验')) fail('规则页实验入口缺失');
  ok('真实会话打开实验页与规则页入口');

  // 2) POST 建实验：模型未配置/无素材会降级，但实验与原稿快照仍落库
  const created = await api('/api/ablation', cookie, {
    method: 'POST',
    body: JSON.stringify({ projectId: project, chapterId, ruleId }),
  });
  if (created.status !== 200 || !created.data.experimentId) fail(`建实验失败：${created.status} ${JSON.stringify(created.data)}`);
  experimentId = created.data.experimentId;
  const versions = await client.query('select variant, body from ablation_versions where experiment_id=$1 order by created_at', [experimentId]);
  if (!versions.rows.some((v) => v.variant === 'A')) fail('A 版快照未落库');
  const chapterNow = await client.query('select body from chapters where id=$1', [chapterId]);
  if (chapterNow.rows[0].body !== '原文正文第一段。原文正文第二段。') fail('实验过程改动了原稿');
  ok('建实验留下原稿快照，原稿不改');

  // 3) GET 详情：四维与历史字段可达
  const detail = await api(`/api/ablation/${experimentId}?projectId=${project}`, cookie);
  if (detail.status !== 200 || !detail.data.experiment || !Array.isArray(detail.data.versions)) fail('详情接口异常');
  ok('真实会话读取实验详情与版本');

  // 4) 跨作者/跨项目一律 404，不泄漏存在性
  const crossUser = await api(`/api/ablation/${experimentId}?projectId=${project}`, otherCookie);
  const crossProject = await api(`/api/ablation/${experimentId}?projectId=${crypto.randomUUID()}`, cookie);
  if (crossUser.status !== 404 || crossProject.status !== 404) fail(`越权未拒绝：${crossUser.status}/${crossProject.status}`);
  ok('跨作者与跨项目访问实验统一 404');

  // 5) apply CAS：错 expectedBody 被拒，正确则回写并记录快照
  const wrong = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'apply', projectId: project, expectedBody: '错误原文', expectedClaim: '核心观点', variant: 'A' }),
  });
  if (wrong.status === 200) fail('错误 expectedBody 不应应用成功');
  // 先补一个 B 版快照供应用
  await client.query(
    'insert into ablation_versions (id,experiment_id,project_id,owner_id,variant,title,claim,body,rule_changes,trace,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())',
    [crypto.randomUUID(), experimentId, project, owner, 'B', '第一章', '新要点', '实验版正文。', JSON.stringify(['论据充分']), JSON.stringify([])],
  );
  const applied = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'apply', projectId: project, expectedBody: '原文正文第一段。原文正文第二段。', expectedClaim: '核心观点', variant: 'B' }),
  });
  if (applied.status !== 200 || !applied.data.applied) fail(`应用回写失败：${applied.status} ${JSON.stringify(applied.data)}`);
  const afterApply = await client.query('select body from chapters where id=$1', [chapterId]);
  if (afterApply.rows[0].body !== '实验版正文。') fail('应用后正文未更新');
  const appliedState = await client.query('select applied_variant from ablation_experiments where id=$1', [experimentId]);
  if (appliedState.rows[0].applied_variant !== 'B') fail('应用状态未落库，刷新后无法回滚');
  ok('应用回写走 CAS，原文按 expectedBody 校验');

  // 6) restore 回滚原文
  const restored = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'restore', projectId: project, expectedBody: '实验版正文。', expectedClaim: '新要点' }),
  });
  if (restored.status !== 200 || !restored.data.restored) fail('回滚失败');
  const afterRestore = await client.query('select body from chapters where id=$1', [chapterId]);
  if (afterRestore.rows[0].body !== '原文正文第一段。原文正文第二段。') fail('回滚未恢复原文');
  const restoredState = await client.query('select applied_variant from ablation_experiments where id=$1', [experimentId]);
  if (restoredState.rows[0].applied_variant !== '') fail('回滚后应用状态未清空');
  ok('回滚恢复原文快照');

  // 7) P6.1 完整性闸门：降级建立、B 无 trace 的实验不能直接记偏好；
  // 补齐真实素材 trace + 溯源、标记完成后，偏好才落位。不靠放宽校验让旧用例变绿。
  const incompletePref = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'preference', projectId: project, variant: 'A' }),
  });
  if (incompletePref.status !== 400 || !/尚未完成|溯源|A\/B/.test(String(incompletePref.data.error))) {
    fail(`不完整实验应拒绝偏好：${incompletePref.status} ${JSON.stringify(incompletePref.data)}`);
  }
  ok('不完整实验不能记偏好');
  const ideaId = crypto.randomUUID();
  await client.query(
    'insert into idea_cards (id,owner_id,project_id,tag,content,source,created_at) values ($1,$2,$3,$4,$5,$6,now())',
    [ideaId, owner, project, 'evidence', '现场报修记录', 'user'],
  );
  await client.query('update ablation_versions set trace=$1 where experiment_id=$2 and variant=$3',
    [JSON.stringify([ideaId]), experimentId, 'B']);
  await client.query('update ablation_experiments set status=$1, version=version+1 where id=$2', ['done', experimentId]);
  await client.query(
    'insert into ablation_provenance (id,experiment_id,project_id,owner_id,rule_id,model,provider,prompt_hash,generation_status) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (experiment_id, owner_id) do update set prompt_hash=excluded.prompt_hash, generation_status=excluded.generation_status, model=excluded.model, provider=excluded.provider',
    [crypto.randomUUID(), experimentId, project, owner, ruleId, 'live-model', 'custom', 'a'.repeat(64), 'ok'],
  );
  // 7b) 偏好落位：规则页逐规则显示实验次数与当前偏好，不给"已验证有效"
  const pref = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'preference', projectId: project, variant: 'A' }),
  });
  if (pref.status !== 200 || pref.data.preference?.preference !== 'keep') fail('偏好未落库');
  if (pref.data.experiment?.decidedVariant !== 'A') fail('偏好未回写实验历史');
  const evaluated = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'evaluate', projectId: project }),
  });
  const dims = new Set((evaluated.data.evaluations ?? []).map((e) => e.dimension));
  if (evaluated.status !== 200 || !['writing', 'reading', 'author', 'reach'].every((d) => dims.has(d))) {
    fail(`四维评价不完整：${[...dims].join(',')}`);
  }
  ok('四维评价独立落库，作者偏好维度不缺失');
  const rulesAfter = await fetch(`${base}/studio/${project}/rules`, { headers: { cookie }, redirect: 'manual' });
  const rulesText = (await rulesAfter.text()).replace(/<!--.*?-->/g, '').replace(/<[^>]*>/g, '');
  if (!rulesText.includes('消融实验 1 次') || !rulesText.includes('当前偏好 留下') || !rulesText.includes('结论待验证')) {
    fail('规则页缺逐规则实验历史/偏好');
  }
  ok('规则页逐规则显示实验历史、偏好与待验证结论');

  // 8) 导出 JSON 含快照、用户选择与不确定性说明
  const exported = await fetch(`${base}/api/ablation/${experimentId}/export?projectId=${project}`, { headers: { cookie }, redirect: 'manual' });
  const json = await exported.json();
  if (exported.status !== 200 || !json.versions || !json.note?.includes('不构成客观实验结论')) fail('导出数据不完整');
  if (json.userPreference?.preference !== 'keep') fail('导出遗漏用户偏好');
  ok('实验数据导出含快照、用户选择与不确定性说明');

  // complete 只标完成，不覆盖 preference 记下的作者选择
  const completed = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'complete', projectId: project, variant: 'B' }),
  });
  const afterComplete = await client.query('select decided_variant, status from ablation_experiments where id=$1', [experimentId]);
  if (completed.status !== 200 || afterComplete.rows[0].decided_variant !== 'A' || afterComplete.rows[0].status !== 'done') {
    fail('complete 覆盖了作者偏好或未标记完成');
  }
  ok('complete 只标记完成，不回写作者偏好');

  // 同一规则后续实验的偏好不能污染旧实验导出
  const laterExperiment = crypto.randomUUID();
  await client.query(
    'insert into ablation_experiments (id,project_id,owner_id,chapter_id,rule_id,hypothesis,status,decided_variant,multi_variable,version,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,false,0,now(),now())',
    [laterExperiment, project, owner, chapterId, ruleId, '后续实验', 'planned', ''],
  );
  // 新完整性规则下，后续实验也要先有 A/B 与溯源才能记偏好。
  for (const variant of ['A', 'B']) {
    await client.query(
      'insert into ablation_versions (id,experiment_id,project_id,owner_id,variant,title,claim,body,rule_changes,trace,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())',
      [crypto.randomUUID(), laterExperiment, project, owner, variant, '第一章', '核心观点', `后续实验${variant}正文`, JSON.stringify([]), JSON.stringify(variant === 'B' ? [ideaId] : [])],
    );
  }
  await client.query('update ablation_experiments set status=$1 where id=$2', ['done', laterExperiment]);
  await client.query(
    'insert into ablation_provenance (id,experiment_id,project_id,owner_id,rule_id,model,provider,prompt_hash,generation_status) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [crypto.randomUUID(), laterExperiment, project, owner, ruleId, 'live-model', 'custom', 'b'.repeat(64), 'ok'],
  );
  const laterPref = await api(`/api/ablation/${laterExperiment}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'preference', projectId: project, variant: 'B' }),
  });
  if (laterPref.status !== 200) fail('后续实验偏好写入失败');
  const reExported = await fetch(`${base}/api/ablation/${experimentId}/export?projectId=${project}`, { headers: { cookie }, redirect: 'manual' });
  const reJson = await reExported.json();
  if (reJson.userPreference?.experimentId !== experimentId || reJson.userPreference?.preference !== 'keep') {
    fail('旧实验导出被后续同规则偏好污染');
  }
  ok('历史实验导出只含本次用户选择');

  // 9) 多变量实验不可归因：偏好入口必须拒绝，不污染个人方法论沉淀
  await client.query('update ablation_experiments set multi_variable=true where id=$1', [experimentId]);
  const multiPref = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'preference', projectId: project, variant: 'B' }),
  });
  if (multiPref.status !== 400) fail(`多变量实验仍可记录偏好：${multiPref.status}`);
  const multiComplete = await api(`/api/ablation/${experimentId}`, cookie, {
    method: 'POST',
    body: JSON.stringify({ action: 'complete', projectId: project, variant: 'B' }),
  });
  const multiState = await client.query('select decided_variant from ablation_experiments where id=$1', [experimentId]);
  // P6.1：多变量实验连 complete 也不能推进，只有明确拒绝才算守住不可归因结论。
  if (multiComplete.status !== 400 || multiState.rows[0].decided_variant !== 'A') {
    fail(`多变量实验不应 complete：${multiComplete.status} ${JSON.stringify(multiComplete.data)}`);
  }
  ok('多变量实验拒绝偏好与 complete，不写不可归因决策');

  console.log('check:ablation:live 全部通过');
} finally {
  await client.query('delete from rule_preferences where owner_id=$1 or owner_id=$2', [owner, otherOwner]).catch(() => {});
  await client.query('delete from ablation_evaluations where owner_id=$1 or owner_id=$2', [owner, otherOwner]).catch(() => {});
  await client.query('delete from ablation_versions where owner_id=$1 or owner_id=$2', [owner, otherOwner]).catch(() => {});
  await client.query('delete from ablation_experiments where owner_id=$1 or owner_id=$2', [owner, otherOwner]).catch(() => {});
  await client.query('delete from project_rules where project_id=$1', [project]).catch(() => {});
  await client.query('delete from rules where owner_id=$1 or owner_id=$2', [owner, otherOwner]).catch(() => {});
  await client.query('delete from chapters where id=$1 or id=$2', [chapterId, foreignChapterId]).catch(() => {});
  await client.query('delete from projects where id=$1 or id=$2', [project, foreignProjectId]).catch(() => {});
  await client.query('delete from users where id=$1 or id=$2', [owner, otherOwner]).catch(() => {});
  await client.end();
  rmSync(dir, { recursive: true, force: true });
}
