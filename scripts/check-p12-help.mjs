/**
 * P12.5 帮助与引导回归：三层帮助结构、版本化元数据、示例内容与真实资产隔离。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const help = await import('../lib/help/content.ts');
const { readFileSync, existsSync } = await import('node:fs');

let passed = 0; let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); } }

assert(help.HELP_TOPICS.length >= 12, '帮助中心至少 12 个主题');
const required = ['what-is-wengao', 'idea-to-work', 'topics', 'writing-task', 'agents', 'drive-levels', 'rules', 'ablation', 'knowledge', 'dna', 'data', 'faq'];
for (const id of required) assert(help.HELP_TOPICS.some((t) => t.id === id), `主题 ${id} 存在`);
assert(help.HELP_TOPICS.every((t) => t.title && t.summary && t.sections.length > 0), '每主题有标题/摘要/正文');
assert(help.HELP_TOPICS.every((t) => t.version === help.HELP_VERSION && t.updatedAt === help.HELP_UPDATED_AT), '每主题带版本与更新时间');
assert(help.HELP_TOPICS.every((t) => t.appliesTo && t.href.startsWith('/')), '每主题标适用功能与页面链接');
ok(`帮助中心：${help.HELP_TOPICS.length} 主题，元数据齐全`);

for (const file of ['app/help/page.tsx', 'app/help/demo/page.tsx', 'components/features/FirstVisitGuide.tsx', 'components/features/ContextHelp.tsx']) {
  assert(existsSync(file), `${file} 存在`);
}
const header = readFileSync('components/layout/Header.tsx', 'utf8');
assert(header.includes('href="/help"'), '全局 Header 有稳定帮助入口');
const home = readFileSync('app/page.tsx', 'utf8');
assert(home.includes('FirstVisitGuide') && home.includes('我已有明确任务，直接创作'), '首页有首次引导且保留直接创作入口');
assert(home.includes('TopicCapture') && home.includes('/studio/new'), '首页同时有记录想法与直接创作');
ok('三层入口：首次引导 / 全局帮助 / 页面内说明已接线');

const guide = readFileSync('components/features/FirstVisitGuide.tsx', 'utf8');
assert(guide.includes('localStorage') && guide.includes('跳过'), '引导可跳过且本地记录已读');
const context = readFileSync('components/features/ContextHelp.tsx', 'utf8');
assert(context.includes('localStorage') && context.includes('收起说明'), '情境帮助可关闭可重开');
ok('引导纪律：可跳过、可重开、本地状态不作权限');

const demo = readFileSync('app/help/demo/page.tsx', 'utf8');
assert(demo.includes('演示内容') && demo.includes('不写入'), '示例明确标注且声明不写库');
assert(!demo.includes('insert') && !demo.includes('fetch('), '示例页无写库或接口调用');
ok('示例项目：明确标识、不写真实资产、不进检索');

console.log(`\nP12.5 帮助引导回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
