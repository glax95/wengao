/**
 * P11.1 稳定分类目录：内容形态 / 写作目的 / 渠道族三个独立维度。
 * 纯常量与纯函数，不读数据库、不调模型；P11.2+ 的规则解析不得在这里塞硬编码规则。
 */

export const CONTENT_FORM_IDS = ['long_form', 'spoken_script', 'course', 'research_document'] as const;
export const PURPOSE_IDS = ['share', 'explain', 'persuade', 'teach', 'convert', 'research'] as const;
export const CHANNEL_FAMILY_IDS = [
  'article_platform',
  'short_video',
  'long_video_audio',
  'book_publishing',
  'course_delivery',
  'academic_publishing',
  'general',
] as const;

export type ContentForm = (typeof CONTENT_FORM_IDS)[number];
export type WritingPurpose = (typeof PURPOSE_IDS)[number];
export type ChannelFamily = (typeof CHANNEL_FAMILY_IDS)[number];

/** 分类目录的展示文案与校验规则同源：文档 P11-PROFILE-CATALOG.md §1 是文案真源。 */
type Category<T extends string> = { id: T; label: string; description: string };

export const CONTENT_FORMS: ReadonlyArray<Category<ContentForm> & { blockTypes: readonly string[] }> = [
  {
    id: 'long_form',
    label: '长篇文本',
    description: '公众号文章、博客、专栏、电子书与书籍章节。块结构：章节 / 论点 / 论据 / 过渡。',
    blockTypes: ['section', 'claim', 'evidence', 'transition'],
  },
  {
    id: 'spoken_script',
    label: '口播与视听脚本',
    description: '抖音、视频号、小红书视频、B站、YouTube、播客。块结构：节拍 / 口播 / 画面 / 字幕 / CTA，可设时长。',
    blockTypes: ['beat', 'spoken', 'visual', 'caption', 'cta'],
  },
  {
    id: 'course',
    label: '课程与教学',
    description: '课程大纲、模块、课时、教案、讲稿、练习与测评。块结构：目标 / 模块 / 课时 / 活动 / 测评，目标需与测评对齐。',
    blockTypes: ['objective', 'module', 'lesson', 'activity', 'assessment'],
  },
  {
    id: 'research_document',
    label: '研究与专业论证',
    description: '论文、研究报告、综述与白皮书。块结构：问题 / 方法 / 证据 / 论点 / 引用 / 局限。',
    blockTypes: ['question', 'method', 'evidence', 'claim', 'citation', 'limitation'],
  },
];

export const PURPOSES: ReadonlyArray<Category<WritingPurpose>> = [
  { id: 'share', label: '分享与记录', description: '分享经历、观察与思考，不强行改成说服。' },
  { id: 'explain', label: '解释与科普', description: '让受众理解概念或机制，不编造来源。' },
  { id: 'persuade', label: '观点与说服', description: '让受众理解或重新考虑，必须给理由与反例边界。' },
  { id: 'teach', label: '教学与指导', description: '让受众掌握知识或技能，目标—教学—评价需对齐。' },
  { id: 'convert', label: '获客与转化', description: '推动明确的下一步；必须写清受众、价值承诺与行动路径（CTA）。' },
  { id: 'research', label: '研究论证（专用）', description: '回答研究问题并给有边界的结论；仅用于研究文稿，不是泛化风格标签。' },
];

export const CHANNEL_FAMILIES: ReadonlyArray<Category<ChannelFamily>> = [
  { id: 'article_platform', label: '图文平台', description: '微信公众号、通用博客 / 专栏：长文、解释、观点、获客。' },
  { id: 'short_video', label: '短视频', description: '抖音、小红书视频、微信视频号：口播与短视频脚本。' },
  { id: 'long_video_audio', label: '中长视频与音频', description: 'B站、YouTube、播客：中长视频或音频。' },
  { id: 'book_publishing', label: '图书出版', description: '电子书、纸书、专栏出版：书籍与长篇文本。' },
  { id: 'course_delivery', label: '课程交付', description: '在线课程、直播课程、线下课程：课程与教学材料。' },
  { id: 'academic_publishing', label: '学术出版', description: '学位论文、期刊、会议论文：研究文稿。' },
  { id: 'general', label: '通用（不指定）', description: '暂不指定渠道，不阻断写作。' },
];

/** 块类型中文标签：目录展示与创作面板共用，避免两处字面量漂移。 */
export const BLOCK_TYPE_LABELS: Readonly<Record<string, string>> = {
  section: '章节', claim: '论点', evidence: '论据', transition: '过渡',
  beat: '节拍', spoken: '口播', visual: '画面', caption: '字幕', cta: '行动号召',
  objective: '目标', module: '模块', lesson: '课时', activity: '活动', assessment: '测评',
  question: '问题', method: '方法', citation: '引用', limitation: '局限',
};

/** 取块类型中文名；未知 id 原样返回，便于审计。 */
export function blockTypeLabel(id: string): string {
  return BLOCK_TYPE_LABELS[id] ?? id;
}

export const DEFAULT_CONTENT_FORM: ContentForm = 'long_form';
export const DEFAULT_CHANNEL_FAMILY: ChannelFamily = 'general';

const contentFormSet = new Set<string>(CONTENT_FORM_IDS);
const purposeSet = new Set<string>(PURPOSE_IDS);
const channelSet = new Set<string>(CHANNEL_FAMILY_IDS);

/** 判定字符串是否为四种内容形态之一。 */
export function isContentForm(value: string): value is ContentForm {
  return contentFormSet.has(value);
}
/** 判定字符串是否为六种写作目的之一。 */
export function isWritingPurpose(value: string): value is WritingPurpose {
  return purposeSet.has(value);
}
/** 判定字符串是否为七种渠道族之一。 */
export function isChannelFamily(value: string): value is ChannelFamily {
  return channelSet.has(value);
}

/** 取内容形态中文名；未知 id 原样返回，便于审计。 */
export function contentFormLabel(id: string): string {
  return CONTENT_FORMS.find((item) => item.id === id)?.label ?? id;
}
/** 取写作目的中文名；未知 id 原样返回。 */
export function purposeLabel(id: string): string {
  return PURPOSES.find((item) => item.id === id)?.label ?? id;
}
/** 取渠道族中文名；未知 id 原样返回。 */
export function channelFamilyLabel(id: string): string {
  return CHANNEL_FAMILIES.find((item) => item.id === id)?.label ?? id;
}

/** 取该形态允许的输出块类型列表。 */
export function blockTypesFor(contentForm: ContentForm): readonly string[] {
  return CONTENT_FORMS.find((item) => item.id === contentForm)?.blockTypes ?? [];
}

/** 形态→块类型的唯一校验入口；未知形态一律拒绝，不把空列表当放行。 */
export function validateBlockType(
  contentForm: string,
  blockType: string,
): { ok: true } | { ok: false; reason: string } {
  if (!isContentForm(contentForm)) {
    return { ok: false, reason: `未知内容形态 ${contentForm}` };
  }
  const allowed = blockTypesFor(contentForm);
  if (!allowed.includes(blockType)) {
    return {
      ok: false,
      reason: `blockType ${blockType} 不属于 ${contentForm} 的块类型（允许：${allowed.join('、')}）`,
    };
  }
  return { ok: true };
}

export type ClassificationInput = {
  contentForm: string;
  primaryPurpose: string;
  secondaryPurpose?: string | null | undefined;
};

export type ClassificationResult = { ok: true } | { ok: false; reason: string };

/**
 * 通用分类约束：一个主目的 + 可选一个不同次目的；research 只属于研究文稿。
 * course 主目的通常 teach，但作者可以显式选 share/persuade，这里只建议不强制。
 * 转化所需的受众与价值承诺/CTA 属于任务约束，由 profile schema 校验。
 */
export function validateClassification(input: ClassificationInput): ClassificationResult {
  if (!isContentForm(input.contentForm)) {
    return { ok: false, reason: '内容形态必须是四种之一' };
  }
  if (!isWritingPurpose(input.primaryPurpose)) {
    return { ok: false, reason: '主目的必须是六种之一' };
  }
  if (input.secondaryPurpose !== undefined && input.secondaryPurpose !== null) {
    if (!isWritingPurpose(input.secondaryPurpose)) {
      return { ok: false, reason: '次目的必须是六种之一' };
    }
    if (input.secondaryPurpose === input.primaryPurpose) {
      return { ok: false, reason: '主目的与次目的不能相同' };
    }
  }
  for (const purpose of [input.primaryPurpose, input.secondaryPurpose]) {
    if (purpose === 'research' && input.contentForm !== 'research_document') {
      return { ok: false, reason: 'research 目的仅允许 research_document 形态' };
    }
  }
  return { ok: true };
}
