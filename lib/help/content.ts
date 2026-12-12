/**
 * P12.5 帮助中心内容：版本化、按用户任务组织。
 * 每条含标题/适用功能/内容版本/最后更新/相关页面；不依赖 CMS，改内容只改本文件。
 */

export type HelpTopic = {
  id: string;
  title: string;
  appliesTo: string;
  version: string;
  updatedAt: string;
  href: string;
  summary: string;
  sections: { heading: string; body: string }[];
};

export const HELP_VERSION = 'p12.5-v1';
export const HELP_UPDATED_AT = '2026-12-12';

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: 'what-is-wengao',
    title: '问稿是什么',
    appliesTo: '全部功能',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/',
    summary: '问稿是帮你把想法变成可核查稿子的写作工作台，不替你编正文，也不给总分。',
    sections: [
      { heading: '它做什么', body: '它按出版硬标准提问、质疑、量门禁与审校；把你说的话原样记下来，再帮你整理成选题和结构。' },
      { heading: '三条不变纪律', body: '没有依据不落库；不给一个总分；核心规则由作者签字。AI 的建议永远只是建议。' },
    ],
  },
  {
    id: 'idea-to-work',
    title: '从想法到作品',
    appliesTo: '选题库 · 写作任务',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/topics',
    summary: '完整路线是：轻量记录 → 发现与打磨 → 作者确认选题 → 创建写作任务 → 创作 → 思想沉淀。',
    sections: [
      { heading: '先记下来', body: '在选题库写一句话即可保存，不需要选形态、目的或读者。它不是作品，也随时可以删掉。' },
      { heading: '再决定写不写', body: '按规则整理时会追问最关键的一个问题。你认可了再标记为「已入选」，不认可就放着。' },
      { heading: '创建任务', body: '一个选题能派生多篇文章、口播、课程或研究文稿；各自有独立的正文和版本。' },
    ],
  },
  {
    id: 'topics',
    title: '选题库',
    appliesTo: '选题库',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/topics',
    summary: '记录、状态、AI 打磨和发现都在这里；归档可恢复，删除不会碰你的作品。',
    sections: [
      { heading: '五种状态', body: '待整理、打磨中、已入选、创作中、暂缓。归档默认不出现在主列表，可在筛选中查看并恢复。' },
      { heading: '原始想法不会被改写', body: '你最初那句话始终原样保留。结构化信息和 AI 建议只写在旁边的字段里。' },
    ],
  },
  {
    id: 'writing-task',
    title: '写作任务：形态、目的、渠道',
    appliesTo: '内容作品',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/topics',
    summary: '内容形态决定输出结构；写作目的决定策略；渠道族决定分发规则。三者独立组合。',
    sections: [
      { heading: '四形态', body: '长篇文本、口播与视听脚本、课程与教学、研究与专业论证。' },
      { heading: '六目的', body: '分享、解释、说服、教学、转化、研究。研究仅用于研究文稿；转化必须写清价值承诺与行动路径。' },
      { heading: '七渠道族', body: '图文平台、短视频、中长视频与音频、图书出版、课程交付、学术出版、通用。' },
    ],
  },
  {
    id: 'agents',
    title: 'AI 主编与 Agent 怎么协作',
    appliesTo: '工作台对话',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/studio',
    summary: '多个角色围绕你的原话工作：提问、质疑、结构、起草、审校。你随时可以纠正。',
    sections: [
      { heading: '谁说了什么', body: '每条内容都标作者原话还是 AI 生成；AI 不能把推断写成你的观点。' },
      { heading: '怎么纠正', body: '直接指出不对的地方，或把来源补上。没有依据的内容不会保留在稿子里。' },
    ],
  },
  {
    id: 'drive-levels',
    title: '自动驾驶等级',
    appliesTo: '工作台 · 设置',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/settings',
    summary: '等级越高，AI 越主动；但核心规则的签字权始终在你手里。',
    sections: [
      { heading: '确认机制', body: '涉及你的观点、证据和核心规则的动作需要你确认；低风险整理可以直接进行。' },
    ],
  },
  {
    id: 'rules',
    title: '规则库',
    appliesTo: '规则库 · 选题打磨',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/standards',
    summary: '规则按阶段加载：选题发现、选题评估、选题打磨、研究、章纲、起草、审校。',
    sections: [
      { heading: '规则从哪来', body: '预置规则、书中规则、作者自己的规则和渠道规则；每条都写清怎么验。' },
      { heading: '底线不可关', body: '来源真实、作者原话保留、核心规则签字这三条系统硬规则，任何偏好都不能覆盖。' },
    ],
  },
  {
    id: 'ablation',
    title: '消融实验',
    appliesTo: '消融实验',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/studio',
    summary: '同一篇稿子在不同规则/工具组合下的对比；结论只说差异，不宣称因果。',
    sections: [
      { heading: '怎么看结果', body: '逐条判定哪条规则没过、差在哪一句；没有总分，也不替你下结论。' },
    ],
  },
  {
    id: 'knowledge',
    title: '思想资产与个人知识',
    appliesTo: '知识库 · 选题发现',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/topics',
    summary: '观点、经历、证据、知识源和它们之间的关系都属于你；选题发现只从这里找材料。',
    sections: [
      { heading: '来源可追溯', body: '每条推荐都指向真实的思想卡或资料；系统不会声称「你多次提到」而没有记录。' },
      { heading: '反向沉淀', body: '文章里值得留下的推论会先成为待确认候选，你确认后才成为你的思想资产。' },
    ],
  },
  {
    id: 'dna',
    title: '写作 DNA',
    appliesTo: '写作 DNA',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/studio',
    summary: '作者偏好只影响表达方式，不会被当成事实依据，也不会替你确认观点。',
    sections: [
      { heading: '作用域', body: '偏好按输出、渠道、目的、形态、项目、全局六层生效，越具体的越优先。' },
    ],
  },
  {
    id: 'data',
    title: '导入、导出与数据保护',
    appliesTo: '导出 · 资产包',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/studio',
    summary: '资产包可完整迁移项目；密钥永不导出；导入报告逐条说明哪些引用没恢复。',
    sections: [
      { heading: '导出包含什么', body: '选题、任务、Profile、正文版本、关系与来源引用；不同文章不会互相覆盖。' },
      { heading: '失败怎么办', body: '导入失败会整体回滚，不会留下半包数据；先用备份恢复。' },
    ],
  },
  {
    id: 'faq',
    title: '常见问题与故障',
    appliesTo: '全部功能',
    version: HELP_VERSION,
    updatedAt: HELP_UPDATED_AT,
    href: '/help',
    summary: '页面没样式、接口报错、模型未配置时的处理办法。',
    sections: [
      { heading: '页面只有文字', body: '说明本机没有运行服务或构建产物过期：重启本地服务后再访问。' },
      { heading: '模型相关功能不可用', body: '到设置页配置模型；未配置时系统会明确降级，不会拿预设文本冒充 AI。' },
    ],
  },
];
