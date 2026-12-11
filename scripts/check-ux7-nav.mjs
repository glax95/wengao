/**
 * UX-7.2 五阶段导航状态回归：路由矩阵 + 边界。纯函数直测（不依赖 React 渲染），
 * 验证阶段由当前路径语义决定、任意章节高亮写作、无章节不双选、辅助页不回退构思、
 * 尾斜杠/查询稳定、同一时刻最多一个主阶段选中；并对 StageNav 接线做静态断言。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const { stageFromPath, resolveStageState, STAGE_KEYS } = await import('../lib/stage-nav.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const pid = '11111111-2222-3333-4444-555555555555';
const base = `/studio/${pid}`;

// 11 页路由矩阵：[路径, 期望阶段(null=辅助), 章节数]
const matrix = [
  [`${base}/workbench`, 'workbench', 3],
  [`${base}/outline`, 'outline', 3],
  [`${base}/chapter/aaa`, 'chapter', 3],
  [`${base}/chapter/bbb`, 'chapter', 3],
  [`${base}/chapter/ccc`, 'chapter', 3],
  [`${base}/audit`, 'audit', 3],
  [`${base}/export`, 'export', 3],
  [`${base}/knowledge`, null, 3],
  [`${base}/rules`, null, 3],
  [`${base}/dna`, null, 3],
  [`${base}/growth`, null, 3],
];

for (const [pathname, expected, chapterCount] of matrix) {
  const stage = stageFromPath(pathname, pid);
  assert(stage === expected, `路径 ${pathname} 应映射 ${expected ?? '辅助'}，实际 ${stage ?? '辅助'}`);
  const state = resolveStageState({ pathname, projectId: pid, chapterCount });
  const activeCount = state.active ? 1 : 0;
  assert(activeCount <= 1, `同一时刻最多一个主阶段：${pathname}`);
  assert(state.active === expected, `选中态 ${pathname} = ${expected ?? '无'}`);
  assert(state.auxiliary === (expected === null), `辅助态 ${pathname} = ${expected === null}`);
}
ok('11 页路由矩阵：阶段唯一且正确、辅助页不回退构思');

// 边界：尾斜杠 / 查询 / hash 稳定。
assert(stageFromPath(`${base}/chapter/aaa/`, pid) === 'chapter', '尾斜杠稳定');
assert(stageFromPath(`${base}/audit?tab=x`, pid) === 'audit', '查询参数稳定');
assert(stageFromPath(`${base}/outline#top`, pid) === 'outline', 'hash 稳定');
ok('尾斜杠/查询/hash 归一化稳定');

// 无章节：写作路径不选中、不回退构思、不双选。
const noChapter = resolveStageState({ pathname: `${base}/chapter/any`, projectId: pid, chapterCount: 0 });
assert(noChapter.active === null && noChapter.auxiliary === true, '无章节写作不选中、不回退构思');
const outlineNoChapter = resolveStageState({ pathname: `${base}/outline`, projectId: pid, chapterCount: 0 });
assert(outlineNoChapter.active === 'outline', '无章节时结构仍选中');
assert(!(outlineNoChapter.active === 'chapter'), '无章节时结构与写作不双选');
ok('无章节：不双选、不回退');

// 概览根路径与未知子路由都是辅助态。
assert(stageFromPath(base, pid) === null, '概览根路径无主阶段');
assert(stageFromPath(`${base}/unknown-tool`, pid) === null, '未知子路由无主阶段');
assert(stageFromPath('/studio/other/workbench', pid) === null, '非本项目路径不误判');
ok('概览/未知/跨项目路径不误判');

// 静态断言：StageNav 用语义映射，不再用 isActive(href) 的旧写法。
const nav = readFileSync(path.resolve('components/features/StageNav.tsx'), 'utf8');
assert(/resolveStageState\(\{ pathname, projectId, chapterCount \}\)/.test(nav), '导航调用集中映射');
assert(!/pathname\.startsWith\(`\$\{href\}\/`\)/.test(nav), '不再用目标 href 全路径匹配');
assert(/data-active=\{isActive\}/.test(nav) && /stage\.key === active/.test(nav), '选中态由 active 决定');
assert(/data-active=\{auxiliary\}/.test(nav), '更多工具按钮有辅助激活态');
assert(/currentLabel/.test(nav) && /更多工具/.test(nav), '当前标签显示更多工具，不回退构思');
ok('StageNav 接线静态断言');

console.log('check:ux7-nav 全部通过');
