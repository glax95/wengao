import type { DiscoverySource } from './sources';
import { clusterThemes, excerptOf, stableKey, themeKeyOf } from './text';
import type { DiscoveryCandidate, DiscoveryResult, MaterialLevel, OpportunityType } from './types';

/** 确定性选题发现：只基于真实来源共现与类型覆盖，不用模型，不冒充 AI。 */
export function ruleDiscover(sources: DiscoverySource[]): DiscoveryResult {
  if (sources.length < 2) {
    return {
      candidates: [], insufficient: true, reason: '内容资产不足，至少跨两条来源才做选题发现',
      scannedSources: sources.length, truncated: false,
      modelStatus: 'rule', degradedReason: '', scan: {
        scanCount: sources.length, truncatedTypes: [], hasMore: false, failedSources: [],
        modelStatus: 'rule', degradedReason: '', scope: {},
      },
    };
  }
  const themes = clusterThemes(sources);
  const drafts: DiscoveryCandidate[] = [];

  for (const theme of themes) {
    const hits = theme.hits;
    if (hits.length < 2) continue;
    const types = new Set(hits.map((h) => h.type));
    const anchor = hits.find((h) => /[?？]/.test(h.text)) ?? hits[0];
    if (!anchor) continue;
    const question = /[?？]/.test(anchor.text)
      ? excerptOf(anchor.text.split(/[?？]/)[0]!.trim(), 80) + '？'
      : `围绕「${theme.keyword}」还能怎样讲清楚？`;
    const typesList: OpportunityType[] = [];
    if (hits.some((h) => h.type === 'daily_entry' && /经历|实践|做过|试过|失败|用户反馈|决策/.test(h.text))) {
      typesList.push('personal_experience');
    }
    if (types.has('knowledge_source') && types.size >= 2) typesList.push('knowledge_link');
    if (types.has('writing_output')) typesList.push('content_extension');
    if (hits.some((h) => /但是|然而|矛盾|冲突|不再|原来|反过来/.test(h.text))) typesList.push('collision');
    if (typesList.length === 0) typesList.push('insight');

    const material: MaterialLevel = types.size >= 3 && hits.length >= 5 ? 'rich'
      : types.size >= 2 && hits.length >= 3 ? 'ready'
        : hits.length >= 2 ? 'developing' : 'thin';
    const gaps: string[] = [];
    if (!types.has('daily_entry')) gaps.push('缺少作者真实经历或实践反馈');
    if (!types.has('knowledge_source')) gaps.push('缺少可核验的外部资料或不同解释');
    if (!hits.some((h) => /但是|然而|反例|边界|不适用/.test(h.text))) gaps.push('缺少反例或适用边界');
    if (!types.has('writing_output')) gaps.push('尚无已有作品可作为延伸基础');

    const evidence = hits.slice(0, 6).map((h) => ({
      type: h.type,
      id: h.id,
      excerpt: excerptOf(h.text),
      relation: /但是|然而|矛盾|冲突/.test(h.text) ? '冲突'
        : h.type === 'writing_output' ? '演变'
          : types.size > 1 ? '互补' : '共同主题',
    }));
    const evidenceIds = evidence.map((e) => `${e.type}:${e.id}`).sort();
    drafts.push({
      title: `值得写：${excerptOf(question, 40)}`,
      oneLine: `「${theme.keyword}」跨 ${hits.length} 条来源反复出现，可从已有素材整理出具体角度。`,
      opportunityTypes: typesList,
      coreQuestion: question,
      angle: `先讲清「${theme.keyword}」在作者素材中反复出现的具体场景，再区分事实、解释与待验证假设。`,
      discoveryReason: `来源类型：${[...types].join('、')}；共 ${hits.length} 条，时间从 ${hits[hits.length - 1]!.at.slice(0, 10)} 到 ${hits[0]!.at.slice(0, 10)}。频次只说明反复出现，不等于重要性。`,
      evidence,
      materialSufficiency: material,
      gaps,
      quality: [
        { dimension: '素材支撑', reason: `${hits.length} 条真实来源、${types.size} 类来源`, evidenceIds },
        { dimension: '个人独特性', reason: types.has('daily_entry') ? '含作者原始记录' : '尚未见作者经历原文', evidenceIds: evidence.filter((e) => e.type === 'daily_entry').map((e) => e.id) },
        { dimension: '思想价值', reason: `围绕「${theme.keyword}」存在可展开的问题`, evidenceIds },
        { dimension: '可展开程度', reason: gaps.length === 0 ? '已有经历、资料与边界线索' : `仍需补充：${gaps.slice(0, 2).join('；')}`, evidenceIds },
        { dimension: '新颖程度', reason: '仅与本次扫描到的候选和正式选题比对，见后续去重结果', evidenceIds: [] },
      ],
      themeKey: themeKeyOf(question, `围绕「${theme.keyword}」`),
      dedupeKey: stableKey([question, ...evidenceIds]),
      origin: 'rule',
      addedValue: '规则层只报告共现、类型覆盖与证据缺口，不替作者判断观点。',
      modelStatus: 'rule',
      degradedReason: '',
      lineage: evidence.map((e) => ({ type: e.type, id: e.id, relation: e.relation })),
    });
  }

  // 同一组证据只保留一个候选；不同核心问题不会被合并。
  const seen = new Set<string>();
  const candidates = drafts.filter((c) => {
    const key = c.evidence.map((e) => `${e.type}:${e.id}`).sort().join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    candidates,
    insufficient: candidates.length === 0,
    reason: candidates.length === 0 ? '本轮没有达到质量门槛的新选题' : '',
    scannedSources: sources.length,
    truncated: false,
    modelStatus: 'rule',
    degradedReason: '',
    scan: {
      scanCount: sources.length, truncatedTypes: [], hasMore: false, failedSources: [],
      modelStatus: 'rule', degradedReason: '', scope: {},
    },
  };
}
