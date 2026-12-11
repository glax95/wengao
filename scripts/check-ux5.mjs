/**
 * UX-5 专项回归：真调审校呈现纯函数 + 实验状态/来源提示 + 静态断言呈现层与工具页头。
 *
 * 覆盖：①证据定位到具体章（含未定位/重复章号边界）；②六段编辑意见映射与依据类型；
 *      ③实验状态中文解释；④四种评价来源提示不混；⑤审校三态不改判定、工具页头统一。
 * 纯函数直调 + 源码断言，不依赖外部服务。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const { locateAuditEvidence, toEditorialIssue, isCoreRule, basisKindOf, BASIS_LABELS, ruleTierOf } =
  await import('../lib/audit-view.ts');
const { experimentStatus, evaluationSourceHint } =
  await import('../components/features/ablation-view.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

try {
  const chapters = [
    { id: 'c1', idx: 1, title: '起点' },
    { id: 'c2', idx: 2, title: '机制' },
  ];

  // ---------- 1. 原文定位 ----------
  assert(
    locateAuditEvidence('第 2 章「机制」因果词不足 2 处', chapters)?.chapterId === 'c2',
    '证据里的「第 N 章」应定位到正确章节',
  );
  assert(locateAuditEvidence('立项页还没有框架名', chapters) === null, '无章号时如实返回 null');
  assert(locateAuditEvidence('第 9 章不存在', chapters) === null, '章号无匹配时不乱指一章');
  assert(
    locateAuditEvidence('第 1 章', [...chapters, { id: 'dup', idx: 1, title: '重复' }]) === null,
    '重复章号不猜，返回 null',
  );
  ok('原文定位：正确命中/无章号/无匹配/重复章号');

  // ---------- 2. 六段编辑意见 ----------
  const coreRule = {
    id: 'mechanism', name: '因果链', rule: '每章至少两处因果', plain: '讲清为什么',
    check: '数因果词', origin: 'default:硬标准', stage: 'draft', ask: ['缺在哪一句？'],
  };
  const issue = toEditorialIssue(
    { id: 'mechanism', pass: false, evidence: '第 1 章「起点」因果词不足 2 处' },
    coreRule,
    chapters,
  );
  assert(issue.location?.chapterId === 'c1', '意见带定位');
  assert(issue.problem.includes('因果词不足'), '问题=证据原文');
  assert(issue.why === coreRule.rule, '为什么重要=规则要求');
  assert(issue.basis === coreRule.check, '依据=怎么验');
  assert(issue.suggestions.length === 1, '修改建议=教练会问');
  assert(issue.pass === false, '呈现层不改判定');
  assert(isCoreRule('mechanism') && basisKindOf(coreRule) === 'mechanical', '核心规则=机械检测');
  assert(BASIS_LABELS.mechanical.includes('机械检测'), '依据档位有中文标签');
  const unknown = toEditorialIssue({ id: 'x', pass: false, evidence: '无定位' }, undefined, chapters);
  assert(unknown.basisKind === 'editorial' && unknown.location === null, '未知规则=编辑建议且未定位');
  assert(unknown.suggestions.length === 0, '缺教练问题不编造');
  const bookRule = {
    ...coreRule, id: 'book-aim', origin: '《写作是门手艺（修订版）》第3章·练习',
  };
  assert(basisKindOf(bookRule) === 'author', '书中规则=人工证据（按 id 前缀，不看 origin）');
  assert(ruleTierOf(bookRule) === '书中', '书中规则档位=书中，不误标自定义');
  assert(ruleTierOf(coreRule) === '预置' && ruleTierOf({ ...coreRule, id: 'custom-x' }) === '自定义', '预置/自定义档位正确');
  ok('六段编辑意见：映射完整/依据分档/档位标注/缺项不编造/判定不变');

  // ---------- 3. 实验状态 ----------
  assert(experimentStatus('planned').label === '计划中', 'planned→计划中');
  assert(experimentStatus('done').label === '已完成', 'done→已完成');
  assert(experimentStatus('weird').hint.includes('未识别'), '未知状态如实标注');
  ok('实验状态：中文解释与未知兜底');

  // ---------- 4. 来源提示 ----------
  assert(evaluationSourceHint('ai').includes('模型意见'), 'AI=模型意见');
  assert(evaluationSourceHint('ai').includes('不构成读者数据'), 'AI 不当成读者数据');
  assert(evaluationSourceHint('platform').includes('不会自动抓取'), '平台数据不冒充自动采集');
  assert(evaluationSourceHint('system').includes('机械测量'), '系统测量说清是本地统计');
  ok('来源提示：四来源分开，AI≠作者≠读者数据');

  // ---------- 5. 静态断言 ----------
  const auditPage = readFileSync(path.resolve('app/studio/[id]/audit/page.tsx'), 'utf8');
  const issueList = readFileSync(path.resolve('components/features/AuditIssueList.tsx'), 'utf8');
  const header = readFileSync(path.resolve('components/features/ToolPageHeader.tsx'), 'utf8');
  const evals = readFileSync(path.resolve('components/features/AblationEvaluations.tsx'), 'utf8');
  const list = readFileSync(path.resolve('components/features/AblationList.tsx'), 'utf8');
  const detail = readFileSync(path.resolve('app/studio/[id]/ablation/[experimentId]/page.tsx'), 'utf8');
  const css = readFileSync(path.resolve('app/globals.css'), 'utf8');
  const tools = ['knowledge', 'rules', 'dna', 'growth', 'ablation'];
  for (const tool of tools) {
    const src = readFileSync(path.resolve(`app/studio/[id]/${tool}/page.tsx`), 'utf8');
    assert(/ToolPageHeader/.test(src), `${tool} 页已统一 ToolPageHeader`);
  }
  assert(/返回工作台/.test(header), '统一页头含返回工作台入口');
  assert(/问题位置/.test(issueList) && /发现的问题/.test(issueList), '六段含位置与问题');
  assert(/为什么重要/.test(issueList) && /依据/.test(issueList) && /修改建议/.test(issueList), '六段含重要性/依据/建议');
  assert(/'later'[\s\S]*'ignored'/.test(issueList), '三态处理标记存在');
  assert(/不写进稿件/.test(issueList) && /不改变规则判定/.test(issueList), '本机标记明示不改判定');
  assert(/useState/.test(issueList) && !/localStorage|writeJudgment|addAudit/.test(issueList), '三态只在内存，不落库');
  assert(/AuditIssueList/.test(auditPage), '审校页接入编辑意见列表');
  assert(/模型意见 ≠ 作者评价 ≠ 真实读者数据/.test(evals), '评价来源常驻口径说明');
  assert(/evaluationSourceHint/.test(evals), '评价逐条带来源提示');
  assert(/experimentStatus/.test(list) && /experimentStatus/.test(detail), '列表与详情显示中文状态');
  assert(/本次改变了什么/.test(detail), '详情页明示本次改动');
  assert(/audit-issue-grid/.test(css) && /tool-page-head/.test(css), 'UX-5 样式令牌落地');
  ok('审校六段/三态不落库/五工具统一页头/来源口径');

  console.log('=== UX-5 专项回归全部通过 ===');
} catch {
  // assert 已打印 FAIL 并置 exitCode
}
