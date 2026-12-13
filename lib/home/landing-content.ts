/** 落地页文案常量：只描述产品做法，不含任何用户数据或状态。 */

export const LANDING_MODES = [
  {
    idx: '01',
    name: '提问',
    check: '按缺口出题，不问已经答过的。答得太短就追问细节。',
    href: '/studio/new',
    status: 'QUESTION ONLY',
    wait: false,
  },
  {
    idx: '02',
    name: '质疑',
    check: '从你的原句反问：这一段只有结论没有因果，凭什么？',
    href: '/standards',
    status: 'EVIDENCE REQUIRED',
    wait: false,
  },
  {
    idx: '03',
    name: '量门禁',
    check: '字数、小节、因果词、失效条件、AI 腔，逐项实测并给阈值。',
    href: '/standards#gates',
    status: 'PASS / FAIL',
    wait: false,
  },
  {
    idx: '04',
    name: '审校',
    check: '按你启用的规则逐条判定，通过必须指到具体句子；依据不足就判未过。',
    href: '/standards',
    status: 'IN AUDIT',
    wait: true,
  },
];

export const LANDING_STEPS = [
  { n: '01', name: '立项', text: '定命题、读者、承诺与框架名。框架选错，后面每一章都会歪。' },
  { n: '02', name: '访谈', text: '你的回答原话入库，不改写、不润色、不扩写。' },
  { n: '03', name: '章纲', text: '每章一句 30–60 字的结论，再写清「删掉这章会缺什么」。' },
  { n: '04', name: '成稿', text: '你在稿纸上写；右边实时量字数、因果链、失效条件、AI 腔。' },
  { n: '05', name: '审校', text: '逐条判定，通过要给证据；没过就照写进报告，不替你遮。' },
];

export const LANDING_NOT_DOING = [
  { title: '不生成正文', text: '没有「一键成章」。任何能被直接粘进书稿的话，都不会由这个工具给出。' },
  { title: '不打分', text: '不报一个总分。只报启用的规则里哪几条没过、差在哪一句。' },
  { title: '不替你判断', text: '它问「你凭什么知道」，答案只能是你自己的经历、数据或判断。' },
];
