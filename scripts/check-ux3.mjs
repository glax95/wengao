/**
 * UX-3 专项回归：真调纯函数（未决问题提取）+ 静态断言呈现层与大纲持久化。
 *
 * 覆盖：①未回答追问提取；②作者确认关掉对应的那条追问；③被排除的确认目标不复活；
 *      ④思想区六类分组/未分类兜底/五来源三态标签/就地确认三按钮仍在；
 *      ⑤待解决区两类来源分开；⑥大纲可编辑持久化与 P7 确认链路未被改。
 * 纯函数直调，不需要数据库，不读写用户配置。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

// writing-context 顶部 import 仓储会触发 db client 初始化，先注入本机连接（不读写真实用户数据）。
const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (secret) process.env.SESSION_SECRET = secret;

register('./ts-test-loader.mjs', import.meta.url);
const { extractSignals, extractOpenQuestions } = await import('../lib/agent/writing-context.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

// 构造最小 MessageRow 形状（纯函数只用到 role/source/content/id/agentRole）
const msg = (id, role, content, opts = {}) => ({
  id, role, content, source: opts.source ?? (role === 'user' ? 'user' : 'ai'),
  agentRole: opts.agentRole ?? null, trace: [],
  createdAt: new Date(), projectId: 'p', ownerId: 'o', taskId: null,
});

try {
  // ---------- 1. 未回答追问提取 ----------
  const q1 = msg('a1', 'agent', '你刚才说的复盘，是没记录还是没提炼？');
  const q2 = msg('a2', 'agent', '那位同事后来怎么做的？');
  let { answeredAgentIds } = extractSignals([]);
  let open = extractOpenQuestions([q1, q2], answeredAgentIds);
  assert(open.length === 2 && open.some((x) => x.sourceId === 'a1'), '两条未回答追问都被提取');
  ok('未决问题：未回答追问全部提取');

  // ---------- 2. 作者确认只关掉对应那条（紧邻的是 q2/a2）----------
  const yes = msg('u1', 'user', '对', { source: 'user' });
  ({ answeredAgentIds } = extractSignals([q1, q2, yes]));
  open = extractOpenQuestions([q1, q2, yes], answeredAgentIds);
  assert(answeredAgentIds.has('a2'), '确认关掉紧邻的上一条 AI 追问 a2');
  assert(!answeredAgentIds.has('a1'), '更早的 a1 不被连带关掉');
  assert(open.some((x) => x.sourceId === 'a1') && !open.some((x) => x.sourceId === 'a2'), '未决只剩 a1');
  ok('未决问题：确认只关对应那条，不误关其他');

  // ---------- 3. 被排除的确认目标不复活 ----------
  ({ answeredAgentIds } = extractSignals([q1, q2, yes], new Set(['a2'])));
  open = extractOpenQuestions([q1, q2, yes], answeredAgentIds);
  assert(!answeredAgentIds.has('a2'), '被排除目标 a2 不计为已确认');
  assert(open.some((x) => x.sourceId === 'a2'), '被排除目标的追问仍在未决里，不复活为已确认');
  ok('未决问题：排除目标不复活（P7 纪律）');

  // ---------- 4-6. 静态断言呈现层与持久化 ----------
  const panel = readFileSync(path.resolve('components/features/WorkPanel.tsx'), 'utf8');
  const shell = readFileSync(path.resolve('components/features/WorkbenchShell.tsx'), 'utf8');
  const workbench = readFileSync(path.resolve('app/studio/[id]/workbench/page.tsx'), 'utf8');
  const outline = readFileSync(path.resolve('app/studio/[id]/outline/page.tsx'), 'utf8');
  const types = readFileSync(path.resolve('lib/agent/types.ts'), 'utf8');

  for (const label of ['核心观点', '个人经历', '支持论据', '反面观点', '待验证事实', '作者偏好', '未分类']) {
    assert(panel.includes(label), `六类分组+未分类含「${label}」`);
  }
  assert(/GROUP_ORDER/.test(panel), '按 GROUP_ORDER 分组渲染');
  assert(/待解决/.test(panel) && /主编还想问你/.test(panel), '待解决区显示未回答追问');
  assert(/还没核实的说法/.test(panel), '待解决区显示待验证事实（与追问来源分开）');
  assert(/文章结构/.test(panel) && /\/outline/.test(panel), '文章结构区带去结构页入口');
  assert(/confirmIdeaAction.bind\(null, projectId, idea.id, 'confirm'\)/.test(panel), '就地确认按钮仍在');
  assert(/confirmIdeaAction.bind\(null, projectId, idea.id, 'exclude'\)/.test(panel), '就地排除按钮仍在');
  assert(/confirmIdeaAction.bind\(null, projectId, idea.id, 'setType'\)/.test(panel), '标类别按钮仍在');
  assert(/SOURCE_LABELS/.test(panel) && /STATUS_LABELS/.test(panel), '五来源与三态标签保留');
  assert(/openQuestions/.test(shell) && /openQuestions/.test(workbench), '未决问题从服务端透传到工作区');
  assert(/extractSignals/.test(workbench) && /excludedTargets/.test(workbench), '服务端计算带排除目标防复活');
  ok('思想区：六类分组/待解决双来源/就地确认/来源状态标签');

  assert(/confirmOutlineAction/.test(outline), '大纲确认建章 action 未改');
  assert(/saveOutlineAction/.test(outline), '大纲保存 action 未改（可编辑持久化）');
  assert(/结构阶段/.test(outline), '大纲页阶段文案对齐五阶段');
  assert(/作者已确认/.test(types) && /AI 生成/.test(types), '来源标签语义未混淆');
  ok('大纲可编辑持久化 + 文案对齐 + 来源语义');

  console.log('=== UX-3 专项回归全部通过 ===');
} catch {
  // assert 已打印 FAIL 并置 exitCode
}
