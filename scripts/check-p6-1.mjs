/**
 * P6-1 确定性缺陷回归：先锁住问题再修，修完必须用同一脚本转绿。
 * 覆盖：章节导航、旧定位文案、复盘退款、env 说明、404、Action 反馈、
 * DNA 错误色、移动导航。HTTP 部分需要本地服务（默认 http://127.0.0.1:3000）。
 *
 * 注意（深审 Should Fix）：静态断言只锁「接线是否存在」，真功能由 check:polish /
 * check:growth 的真实调用回归保证。这里不再把 `throw new Error` 当作「有反馈」
 * ——抛错会走 500，不是给用户的提示。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3000';
let failed = 0;
function ok(label) { console.log(`PASS: ${label}`); }
function check(cond, label) {
  if (cond) ok(label);
  else { console.error(`FAIL: ${label}`); failed += 1; }
}
const read = (p) => readFileSync(path.resolve(p), 'utf8');

// 1) 工作台章节入口必须指向对应章节，而不是章纲
const shell = read('components/features/WorkbenchShell.tsx');
check(shell.includes('/chapter/${chapter.id}'), '工作台章节导航指向章节编辑页');
check(!/\/outline["'`]/.test(shell.slice(shell.indexOf('chapters.map'), shell.indexOf('chapters.map') + 600)), '章节项不再统一跳章纲');
check(read('components/features/workbench-view.ts').includes('id: string;'), 'ViewChapter 带真实 id');
check(/id: c\.id/.test(read('app/studio/[id]/workbench/page.tsx')), '工作台构造章节时透传 id');

// 2) 公开文案清理
const publicFiles = [
  'app/page.tsx',
  'public/manifest.webmanifest',
  'app/standards/page.tsx',
  'app/api/export/[id]/route.ts',
];
for (const file of publicFiles) {
  const text = read(file);
  check(!/不代写|NO GHOSTWRITING|未代写任何一句/.test(text), `${file} 无旧定位文案`);
}

// 3) P6.1：复盘占额/退款统一走 invokeModel；路由只在落库失败时调用幂等 refund。
// 这里是接线静态检查（防止回退到旧双扣路径），不是退款行为断言——退款行为并未放宽，
// 而是由 check:p6-1-3 的「复盘统一 invokeModel」用例以真配额验证：
// 先记 beforeQuota，模型给出编造数字（business_invalid）后断言
// quotaStatus(owner,'keyless').used === beforeQuota.used + 1（本次占用被退还）且留下审计行。
const retrospectiveRoute = read('app/api/works/[workId]/retrospective/route.ts');
const retrospectiveEngine = read('lib/agent/retrospective.ts');
const p613 = read('scripts/check-p6-1-3.mjs');
check(retrospectiveRoute.includes('generateRetrospective({') && retrospectiveRoute.includes('ownerId,'), '复盘路由传归属给引擎');
check(!retrospectiveRoute.includes('consumeQuota'), '复盘路由不再自行占额（避免双扣）');
check(retrospectiveRoute.includes('result.refund?.()'), '复盘落库失败调用幂等退款');
check(/console\.error\([^\n]*退款异常/.test(retrospectiveRoute), '退款失败留痕，不静默吞掉');
check(retrospectiveEngine.includes('invokeModel({') && retrospectiveEngine.includes('purpose: \'retrospective\''), '复盘引擎统一走 invokeModel');
check(retrospectiveEngine.includes('refund: invoked.refund'), '复盘引擎回传幂等退款');
// 锁住退款行为断言确实存在，防止某天把它删掉而本脚本仍全绿（不放宽既有测试）。
check(p613.includes('beforeQuota') && /refundedQuota\.used === beforeQuota\.used \+ 1/.test(p613), 'check:p6-1-3 仍断言真实配额退还');

// 4) env 示例必须声明 LLM 变量且不含真实值
const envExample = read('.env.example');
check(envExample.includes('LLM_KEYLESS_ENDPOINT=') && envExample.includes('LLM_KEYLESS_TOKEN='), '.env.example 声明 LLM 免密钥变量');
check(!/sk-[A-Za-z0-9]{8,}/.test(envExample), '.env.example 不含真实 Key');

// 5) 不存在项目必须 404，不再空白
const nullReturning = [
  'app/studio/[id]/page.tsx',
  'app/studio/[id]/export/page.tsx',
  'app/studio/[id]/outline/page.tsx',
  'app/studio/[id]/setup/page.tsx',
  'app/studio/[id]/interview/page.tsx',
  'app/studio/[id]/audit/page.tsx',
];
for (const file of nullReturning) {
  check(!/if \(!book\) return null|if \(!project\) return null/.test(read(file)), `${file} 不再返回空白页`);
  check(/notFound\(\)/.test(read(file)), `${file} 不存在时走 notFound`);
}

// 6) 重要 Server Action 失败不能静默；只认 redirectWithNotice，不认 throw
const actions = read('app/studio/actions.ts');
const feedbackActions = [
  'saveProjectAction', 'addChapterFormAction', 'saveOutlineAction',
  'saveProjectRulesAction', 'runAuditFormAction', 'deleteChapterAction',
  'saveRuleJudgmentAction', 'saveRuleMetaAction', 'createRuleAction',
  'updateRuleAction', 'deleteRuleAction', 'deleteProjectAction',
];
for (const name of feedbackActions) {
  const start = actions.indexOf(`export async function ${name}`);
  check(start >= 0, `${name} 存在`);
  if (start < 0) continue;
  // 截到下一个 export 之前，避免误读相邻函数。
  const next = actions.indexOf('\nexport async function ', start + 10);
  const chunk = actions.slice(start, next < 0 ? actions.length : next);
  check(chunk.includes('redirectWithNotice('), `${name} 用统一反馈助手（非静默 return / throw）`);
}
// 开放重定向防护：returnTo 只接受站内绝对路径，禁止 // 协议相对 URL；且只回 pathname+search，不回原始外部 host。
check(actions.includes("raw.startsWith('/') && !raw.startsWith('//')"), 'redirectWithNotice 拒绝协议相对外链');
check(/redirect\(url\.pathname \+ url\.search\)/.test(actions), 'redirectWithNotice 只回 pathname+search，丢弃外部 host');

// 7) 页面必须接 ActionNotice，表单必须带 returnTo（否则反馈回不到来源页）
const noticePages = [
  ['app/studio/page.tsx', null],
  ['app/studio/new/page.tsx', null],
  ['app/studio/[id]/setup/page.tsx', null],
  ['app/studio/[id]/rules/page.tsx', '/studio/${id}/rules'],
  ['app/studio/[id]/audit/page.tsx', '/studio/${project.id}/audit'],
  ['app/studio/[id]/outline/page.tsx', '/studio/${project.id}/outline'],
];
for (const [file, returnTo] of noticePages) {
  const text = read(file);
  check(text.includes('<ActionNotice'), `${file} 接 ActionNotice`);
  if (returnTo) check(text.includes(`name="returnTo" value={\`${returnTo}\`}`), `${file} 表单带 returnTo`);
}
// setup 页的 returnTo 经 ProjectForm 组件透传（不是页面内联 input），单独锁这条链。
check(read('app/studio/[id]/setup/page.tsx').includes('returnTo={`/studio/${id}/setup`}'), 'setup 页向 ProjectForm 透传 returnTo');
check(read('components/features/ProjectForm.tsx').includes('name="returnTo"'), 'ProjectForm 渲染 returnTo 隐藏字段');

// 8) DNA 错误提示用珊瑚色，成功提示不用错误色
const dna = read('components/features/DnaPanel.tsx');
check(/noticeError \? 'var\(--inst-coral\)'/.test(dna), 'DNA 错误提示使用珊瑚色');
check(!/notice[\s\S]{0,160}--inst-green/.test(dna), 'DNA 错误提示不使用绿色');
check(dna.includes('setNoticeError(true)'), 'DNA 失败态被显式标记');

// 9) 移动端主导航不能被整组隐藏，且 header 高度随换行放开
const css = read('app/globals.css');
check(!/\.nav \.nav-hide\s*\{\s*display:\s*none/.test(css), '移动端不再整组隐藏主导航');
check(/@media \(max-width: 720px\)[\s\S]{0,600}nav-hide/.test(css), '移动端保留可见导航入口');
check(/@media \(max-width: 720px\)[\s\S]{0,320}height: auto/.test(css), '移动端页头高度放开，两行导航不溢出');

// 10) HTTP：首页无旧文案；不存在项目（含子路由）返回 404
try {
  const home = await fetch(`${base}/`, { redirect: 'manual' });
  const html = await home.text();
  check(home.status === 200, '首页 HTTP 200');
  check(!/不代写|NO GHOSTWRITING/.test(html), '首页渲染结果无旧定位文案');
  const setCookie = home.headers.get('set-cookie') ?? '';
  const cookie = setCookie.match(/(?:^|,)\s*(wg_author=[^;,]+)/)?.[1] ?? '';
  const headers = cookie ? { cookie } : {};
  const missingId = crypto.randomUUID();
  for (const suffix of ['', '/rules', '/outline', '/audit']) {
    const missing = await fetch(`${base}/studio/${missingId}${suffix}`, { headers, redirect: 'manual' });
    check(missing.status === 404, `不存在项目 ${suffix || '/概览'} 返回 404（实测 ${missing.status}）`);
  }
  // 开放重定向：带协议相对 returnTo 的请求不得回显外链（静态助手已拦，这里做端到端兜底）。
  const evil = await fetch(`${base}/?error=${encodeURIComponent('//evil.com')}`);
  const evilHtml = await evil.text();
  check(!/href=["']\/\/[a-z]/i.test(evilHtml), '错误提示不渲染外链跳转');
} catch (err) {
  console.error(`FAIL: HTTP 巡检失败：${err instanceof Error ? err.message : String(err)}`);
  failed += 1;
}

if (failed) {
  console.error(`check:p6-1 失败 ${failed} 项`);
  process.exit(1);
}
console.log('check:p6-1 全部通过');
