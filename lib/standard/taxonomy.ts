/**
 * 知识模型分类：六族十五类。
 *
 * 与知一编辑部 `references/knowledge-model-taxonomy.md` 同源，用途只有一个：
 * 在立项阶段逼作者先选「这本书用哪一类模型」，再给模型起名字。
 * 一本主书只用一个主类；其他类型只能服务个别章。
 */

export type ModelFamilyId =
  | 'time'
  | 'structure'
  | 'drive'
  | 'proof'
  | 'system'
  | 'judgment';

export type ModelType = {
  id: string;
  family: ModelFamilyId;
  name: string;
  /** 这个模型在解释什么 */
  definition: string;
  /** 读者真实的问题，立项时用来对号入座 */
  readerQuestion: string;
  /** 提炼模板 */
  template: string;
  /** 什么时候会失灵 */
  boundary: string;
};

export type ModelFamily = {
  id: ModelFamilyId;
  name: string;
  /** 这一族共同解释什么 */
  idea: string;
};

export const MODEL_FAMILIES: ModelFamily[] = [
  { id: 'time', name: '时间与演化', idea: '事情随时间怎么变：分阶段、按顺序、绕回来、还是复利放大。' },
  { id: 'structure', name: '结构与选择', idea: '外部力量、两个维度的取舍、上下支撑的分解。' },
  { id: 'drive', name: '动力与认知', idea: '两股力量怎么校准，以及人怎么先改变自我叙事。' },
  { id: 'proof', name: '防错与验收', idea: '把容易漏的项变成逐条判据，防止聪明人犯低级错。' },
  { id: 'system', name: '系统与复杂', idea: '把问题看成结构：存量、流量、回路、延迟与杠杆点。' },
  { id: 'judgment', name: '判断与风险', idea: '直觉与审慎、多模型交叉、以及面对波动的形状。' },
];

export const MODEL_TYPES: ModelType[] = [
  {
    id: 'ladder',
    family: 'time',
    name: '阶梯 / 成熟度',
    definition: '把对象分成由低到高的阶段，阶段之间不可跳级，升级有判据。',
    readerQuestion: '我现在在哪、下一步去哪？',
    template: '阶段 0 → 阶段 1 → 阶段 2 → 阶段 3；每阶段写清判据、典型错误、跃迁动作、回退信号。',
    boundary: '阶段不等于年龄或年限；有人长期停在某一阶段，写成时间表就会失灵。',
  },
  {
    id: 'process',
    family: 'time',
    name: '流程 / 序列',
    definition: '固定顺序的步骤，前一步的输出是后一步的输入，跳过会返工。',
    readerQuestion: '按什么顺序做？',
    template: '输入 → 步骤 1 → 步骤 2 → 步骤 3 → 输出 → 检查点；每步写失败回退点。',
    boundary: '顺序不是仪式。没有输入就硬走下一步，流程会变成填空。',
  },
  {
    id: 'loop',
    family: 'time',
    name: '循环 / 飞轮',
    definition: '末端结果回流到起点，强化或削弱下一次循环；找干预点比找起点更重要。',
    readerQuestion: '为什么做了又回到原点？',
    template: '触发 → 动机 → 行动 → 回报 → 再触发；标出正循环、负循环与最小干预点。',
    boundary: '只画环不给干预点等于没给方法；反馈有延迟时，短期观察会误判循环失效。',
  },
  {
    id: 'compound',
    family: 'time',
    name: '复利 / 杠杆',
    definition: '小输入经重复与时间放大成大结果；关键是找到最小可持续动作。',
    readerQuestion: '为什么小努力看不见效果、怎么积累？',
    template: '最小动作 → 重复频率 → 放大机制 → 时间窗 → 失效条件。',
    boundary: '不能承诺固定倍数；反馈慢的领域要先解决门槛，不能只靠小步试错。',
  },
  {
    id: 'structure',
    family: 'structure',
    name: '结构 / 力量',
    definition: '把外部环境拆成几种稳定力量，解释为什么个体努力不改变结果。',
    readerQuestion: '为什么个人努力在环境里没用？',
    template: '列出力量 → 逐项评估强弱 → 找最弱约束 → 选择位置或改造结构。',
    boundary: '假设信息完整、只有竞争；现实中合作会改变结构，也不能把一切归因于环境。',
  },
  {
    id: 'matrix',
    family: 'structure',
    name: '矩阵 / 坐标选择',
    definition: '用两个独立维度切出可选位置，逼迫做取舍，而不是列一张「什么都好」的清单。',
    readerQuestion: '几个选项里该选哪个？',
    template: '维度 A × 维度 B → 四个位置 → 每个位置的收益、代价、适用条件。',
    boundary: '两个维度必须独立且覆盖主要选项；维度选错，整张矩阵只是装饰。',
  },
  {
    id: 'hierarchy',
    family: 'structure',
    name: '层级 / 要素分解',
    definition: '纵向做上下支撑，横向做不重叠、无遗漏的分组，把复杂对象拆成部件。',
    readerQuestion: '信息或论证怎么组织才清楚？',
    template: '顶层主张 → 2–4 个同层论据或要素 → 每个下面的证据；横查重叠，纵查支撑。',
    boundary: '同层重叠或漏项时模型失效；要素清单没有机制说明，只是名词堆叠。',
  },
  {
    id: 'tension',
    family: 'drive',
    name: '张力 / 平衡',
    definition: '两个都重要、此消彼长的量，目标是动态校准，不是选一个或取平均。',
    readerQuestion: '两个都想要，怎么不失衡？',
    template: '两端定义 → 失衡症状 → 校准动作 → 预警信号。',
    boundary: '不是折中主义；要写清哪一端在什么条件下优先，否则只剩一句「要平衡」。',
  },
  {
    id: 'identity',
    family: 'drive',
    name: '身份 / 心智',
    definition: '先改变自我叙事或认知地图，行为才会稳定；外部改变从内部开始。',
    readerQuestion: '知道该做但就是做不到？',
    template: '旧身份 → 反证 → 新身份 → 小行动投票 → 证据累积。',
    boundary: '只喊口号没有行为证据，身份就是自我催眠；身份必须能被现实检验。',
  },
  {
    id: 'checklist',
    family: 'proof',
    name: '核对清单 / 审计',
    definition: '把容易漏掉的项目变成逐条判据，防止聪明人犯低级错；通常作保障层。',
    readerQuestion: '怎么不出错、怎么验收？',
    template: '条目 → 判据 → 证据 → 未过怎么办；必须允许判 false。',
    boundary: '清单不能替代判断；为了全过而补证据、降阈值，是把防错变成表演。',
  },
  {
    id: 'system-dynamics',
    family: 'system',
    name: '系统动力学',
    definition: '用存量、流量、反馈与延迟解释行为，用杠杆点排序决定干预位置。',
    readerQuestion: '为什么局部优化、整体变差？',
    template: '目标/要素/连接 → 存量与流量 → 增强与调节回路 → 延迟 → 杠杆点 → 干预动作。',
    boundary: '定性为主，建模质量取决于领域知识；杠杆点用错方向会加速崩溃。',
  },
  {
    id: 'archetype',
    family: 'system',
    name: '系统基模诊断',
    definition: '把五花八门的困局还原成有限几种反复出现的深层结构，每种对应一个杠杆解。',
    readerQuestion: '这个老问题属于哪类困局？',
    template: '症状 → 判断基模 → 画回路 → 找杠杆解 → 设预警信号。',
    boundary: '基模是诊断清单不是答案；容易强行套模，先从回路画起。',
  },
  {
    id: 'bias',
    family: 'judgment',
    name: '双系统与偏差',
    definition: '把判断拆成快速直觉与慢速审慎，识别系统性偏差，给高风险决策加外部复核。',
    readerQuestion: '我这个判断是直觉还是审慎推理？',
    template: '直觉结论 → 偏差清单逐项核对 → 强制复核 → 外部视角 → 事前验尸。',
    boundary: '主要解释机制，不是操作手册；部分经典效应有重复实验争议。',
  },
  {
    id: 'lattice',
    family: 'judgment',
    name: '多元格栅 / 交叉验证',
    definition: '用多个独立学科模型交叉验证同一判断；少于两个模型支持就归入「太难篮子」。',
    readerQuestion: '重大决策怎么避免单一视角？',
    template: '列 ≥3 个学科模型 → 各自独立结论 → 标一致与冲突 → 能力圈 → 安全边际 → 清单复核。',
    boundary: '容易导致决策瘫痪；偏重避免大错，对结构性变化不如系统派适用。',
  },
  {
    id: 'fragility',
    family: 'judgment',
    name: '脆弱性判别 / 凸性',
    definition: '不先预测概率，而先问对象在波动下的形状：会碎、能扛，还是因乱而强。',
    readerQuestion: '面对波动会碎、会扛还是会变强？',
    template: '识别压力源 → 画收益曲线（凸/凹） → 判断三元状态 → 杠铃配置 → 去除脆弱源。',
    boundary: '反脆弱有阈值与范围；健康与训练场景必须写明专业边界。',
  },
];

/** 按 id 取知识模型；找不到返回 undefined，调用方自己决定怎么提示。 */
export function modelTypeById(id: string): ModelType | undefined {
  return MODEL_TYPES.find((t) => t.id === id);
}

/** 按 id 取族；模型类型只填了族时也能显示中文名。 */
export function familyById(id: string): ModelFamily | undefined {
  return MODEL_FAMILIES.find((f) => f.id === id);
}

/** 框架名的机械要求：3–5 个汉字，带名词感，不叫「方法论」「体系」。 */
export function checkFrameworkName(name: string): { ok: boolean; message: string } {
  const trimmed = name.trim();
  const han = (trimmed.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  if (!trimmed) return { ok: false, message: '还没有名字' };
  if (han < 3) return { ok: false, message: `${han} 字，太短，起一个 3–5 字的名字` };
  if (han > 5) return { ok: false, message: `${han} 字，太长，砍到 5 字以内` };
  if (/方法论|体系|模型|框架/.test(trimmed)) {
    return { ok: false, message: '别叫「方法论」「体系」这类空名，起一个有名词感的名字' };
  }
  return { ok: true, message: `${han} 字` };
}
