/**
 * P11.5 评价体系纯逻辑：四层 Rubric 常量 + 逐项评价校验 + 盲评样本判定。
 *
 * 纪律（写作纪律与产品纪律同步）：
 * - 评价只逐项写 verdict 与证据，绝不出总分、平均分或「完成度百分比」；
 * - 来源必须区分 ai / author / reader / platform：模型只能标 ai，不得冒充读者或平台数据；
 * - 平台数据只能人工录入，且必须附来源；
 * - 盲评选对少于 MIN_BLIND_PAIRS 时只标「样本不足，仅参考」，不冒充显著结论。
 *
 * 纯常量与纯函数：不读数据库、不调模型。
 */

export const EVALUATION_LEVELS = ['universal', 'form', 'purpose', 'channel'] as const;
export type EvaluationLevel = (typeof EVALUATION_LEVELS)[number];

export const EVALUATION_LEVEL_LABELS: Record<EvaluationLevel, string> = {
  universal: '通用层',
  form: '形态层',
  purpose: '目的层',
  channel: '渠道层',
};

export const EVALUATION_SOURCES = ['ai', 'author', 'reader', 'platform'] as const;
export type EvaluationSource = (typeof EVALUATION_SOURCES)[number];

export const EVALUATION_SOURCE_LABELS: Record<EvaluationSource, string> = {
  ai: 'AI 评价',
  author: '作者自评',
  reader: '读者反馈',
  platform: '平台数据（人工录入）',
};

export const VERDICTS = ['pass', 'fail', 'warn', 'not_applicable'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const VERDICT_LABELS: Record<Verdict, string> = {
  pass: '达标',
  fail: '未达标',
  warn: '需注意',
  not_applicable: '不适用',
};

export type RubricCriterion = {
  key: string;
  label: string;
  description: string;
  /** 未达标/需注意时必须给证据；平台规格类准则尤其如此 */
  evidenceRequired: boolean;
};

export type RubricSeed = {
  level: EvaluationLevel;
  rubricKey: string;
  criteria: RubricCriterion[];
};

/** Rubric 版本号：写进快照与实验，便于回溯「当时按哪版准则评的」。 */
export const RUBRIC_VERSION = 'p11.5-v1';

/** 盲评结论的最低配对样本数；低于此数只作参考。 */
export const MIN_BLIND_PAIRS = 3;

const universal: RubricCriterion[] = [
  { key: 'fidelity', label: '忠实度', description: '是否忠实于作者观点与素材，不自作主张改立场', evidenceRequired: true },
  { key: 'source_coverage', label: '来源覆盖', description: '关键论断是否都有可核验来源', evidenceRequired: true },
  { key: 'omissions', label: '遗漏', description: '该讲的边界、反例、代价是否讲了', evidenceRequired: true },
  { key: 'fact_risk', label: '事实风险', description: '是否存在会被读者当场质疑的事实性断言', evidenceRequired: true },
  { key: 'logic', label: '逻辑', description: '论证链是否连贯，跳跃处是否补了桥', evidenceRequired: true },
  { key: 'expression', label: '表达', description: '句子是否好读，术语是否解释过', evidenceRequired: false },
];

/** 形态层：每种内容形态一条准则，避免用长文标准评口播。 */
export const FORM_RUBRIC_KEYS: Record<string, string> = {
  long_form: 'form:long_form',
  spoken_script: 'form:spoken_script',
  course: 'form:course',
  research_document: 'form:research_document',
};

const formSeeds: RubricSeed[] = [
  {
    level: 'form',
    rubricKey: 'form:long_form',
    criteria: [{ key: 'long_form_coherence', label: '长文连贯', description: '段落之间是否有承接，读者能否一路读下去', evidenceRequired: true }],
  },
  {
    level: 'form',
    rubricKey: 'form:spoken_script',
    criteria: [{ key: 'spoken_pacing', label: '口播时长节奏', description: '按真实语速是否超时，句子是否一口气说得完', evidenceRequired: true }],
  },
  {
    level: 'form',
    rubricKey: 'form:course',
    criteria: [{ key: 'course_objective_alignment', label: '课程目标对齐', description: '每一节是否服务于已声明的学习目标', evidenceRequired: true }],
  },
  {
    level: 'form',
    rubricKey: 'form:research_document',
    criteria: [{ key: 'research_evidence_chain', label: '研究证据链', description: '论断是否有方法、数据与定位支撑', evidenceRequired: true }],
  },
];

const purpose: RubricCriterion[] = [
  { key: 'explanation_clarity', label: '解释清晰', description: '解释类目的是否把机制讲透', evidenceRequired: true },
  { key: 'persuasion_argument', label: '说服论证', description: '说服类目的是否回应了反对意见', evidenceRequired: true },
  { key: 'teaching_attainment', label: '教学达成', description: '教学类目的是否可练、可检验', evidenceRequired: true },
  { key: 'conversion_path', label: '转化路径', description: '转化类目的是否给出明确的下一步', evidenceRequired: true },
];

const channel: RubricCriterion[] = [
  { key: 'platform_spec', label: '平台规格符合度', description: '字数/分辨率/规范是否满足平台硬要求', evidenceRequired: true },
  { key: 'title_fit', label: '标题', description: '标题是否在平台限制内仍能说清价值', evidenceRequired: false },
  { key: 'caption_fit', label: '字幕', description: '字幕是否完整、断句是否可读', evidenceRequired: false },
  { key: 'duration_fit', label: '时长', description: '总时长是否落在平台与目的允许区间', evidenceRequired: true },
];

/** 种子清单：首次按需种入；owner 级为空时回退系统级。 */
export const RUBRIC_SEEDS: readonly RubricSeed[] = [
  { level: 'universal', rubricKey: 'universal', criteria: universal },
  ...formSeeds,
  { level: 'purpose', rubricKey: 'purpose', criteria: purpose },
  { level: 'channel', rubricKey: 'channel', criteria: channel },
];

const seedByKey = new Map(RUBRIC_SEEDS.map((seed) => [`${seed.level}:${seed.rubricKey}`, seed]));

/** 取某层某 key 的种子准则；未注册返回空数组，绝不临时编准则。 */
export function rubricSeed(level: EvaluationLevel, rubricKey: string): RubricSeed | null {
  return seedByKey.get(`${level}:${rubricKey}`) ?? null;
}

/** 取某层全部种子（形态层有多条）。 */
export function seedsForLevel(level: EvaluationLevel): RubricSeed[] {
  return RUBRIC_SEEDS.filter((seed) => seed.level === level);
}

/** 取某条种子的准则 key 列表，用于拒绝「不存在的准则」。 */
export function criterionKeys(level: EvaluationLevel, rubricKey: string): string[] {
  return (rubricSeed(level, rubricKey)?.criteria ?? []).map((c) => c.key);
}

/** 取准则中文名；未知 key 原样返回，便于审计定位。 */
export function criterionLabel(level: EvaluationLevel, rubricKey: string, key: string): string {
  return rubricSeed(level, rubricKey)?.criteria.find((c) => c.key === key)?.label ?? key;
}

/** 形态到 rubricKey 的映射；未知形态返回 null，由调用方拒绝而不是猜。 */
export function formRubricKey(form: string): string | null {
  return FORM_RUBRIC_KEYS[form] ?? null;
}

/**
 * 总分/完成度探测：这些写法一旦落库就等于造了一个不存在的度量。
 * 返回具体原因，供仓储抛出人话错误。
 */
export function aggregateScoreError(text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (/(总分|综合得分|总评得分|平均分|总体得分|完成度|百分比|得分率)/.test(value)) {
    return '评价只逐项记录，不产生总分、平均分或完成度';
  }
  if (/\d\s*%/.test(value)) return '评价只逐项记录，不产生百分比完成度';
  if (/(^|\s)score\s*[:=]/i.test(value)) return '评价只逐项记录，不写合成分数';
  return null;
}

export type EvaluationInput = {
  level: EvaluationLevel;
  rubricKey: string;
  criterionKey: string;
  source: EvaluationSource;
  verdict: Verdict;
  resultText?: string | undefined;
  evidenceRefs?: string[] | undefined;
  /** agent = 系统/模型写入；author = 作者在界面录入 */
  enteredBy: 'agent' | 'author';
};

/** 逐项评价的准入校验；返回 null 表示可以落库。 */
export function validateEvaluationInput(input: EvaluationInput): string | null {
  if (!EVALUATION_LEVELS.includes(input.level)) return '未知的评价层级';
  if (!EVALUATION_SOURCES.includes(input.source)) return '未知的评价来源';
  if (!VERDICTS.includes(input.verdict)) return '未知的评价结论';
  if (!rubricSeed(input.level, input.rubricKey)) return '这条准则不在已登记的 Rubric 里';
  if (!criterionKeys(input.level, input.rubricKey).includes(input.criterionKey)) return '这条准则不在已登记的 Rubric 里';

  const evidence = input.evidenceRefs ?? [];
  if (input.source === 'ai' && input.enteredBy === 'author') {
    return 'AI 评价只能由系统写入，手工录入不得标成 ai';
  }
  if (input.enteredBy === 'agent' && input.source !== 'ai') {
    return '模型只能写 ai 评价，不得冒充作者、读者或平台数据';
  }
  if (input.source === 'platform') {
    if (input.enteredBy !== 'author') return '平台数据只能人工录入';
    if (evidence.length === 0) return '平台数据必须附来源（链接或后台截图定位）';
  }
  if ((input.verdict === 'fail' || input.verdict === 'warn') && evidence.length === 0) {
    return '未达标或需注意必须给出证据，不许只下判断';
  }
  const scoreError = aggregateScoreError(input.resultText ?? '');
  if (scoreError) return scoreError;
  if ((input.resultText ?? '').length > 2000) return '单条评价文字过长（上限 2000 字）';
  return null;
}

/** 盲评样本是否够下结论；不够就只说「样本不足，仅参考」。 */
export function isBlindSampleSufficient(pairCount: number): boolean {
  return pairCount >= MIN_BLIND_PAIRS;
}

/** 盲评结论提示语：永远不写「显著」「证明」。 */
export function blindReviewNote(pairCount: number): string {
  if (pairCount <= 0) return '还没有配对盲评记录，先攒样本再谈结论';
  if (!isBlindSampleSufficient(pairCount)) {
    return `仅 ${pairCount} 对配对样本，样本不足，仅参考，不作结论`;
  }
  return `已有 ${pairCount} 对配对样本，可作参考；结论仍需你结合写作意图判断`;
}
