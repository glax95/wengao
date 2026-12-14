/**
 * P14.1 主编意图理解与消息分流（确定性优先）。
 *
 * 纪律：
 * - 原始消息永远完整保留；本模块只产出派生分类，不改写、不删除原文。
 * - 明确控制指令用确定性规则处理，不为了「更智能」把命令交给模型猜。
 * - 支持一条消息多意图并存，并保留 textSpan，混合消息只提取内容片段。
 * - 纯指令/控制命令 shouldExtractContent=false，绝不产生思想资产候选。
 * - 模型返回的任意字符串不得直接变成 action；这里全部走服务端白名单枚举。
 *
 * 本模块是纯函数，无数据库/模型依赖，便于固定回归脚本直接导入。
 */

import { detectIntent, type TurnIntent } from '@/lib/agent/intents';

export const MESSAGE_INTENTS = [
  'content_contribution',
  'task_instruction',
  'conversation_control',
  'interview_answer',
  'correction',
  'clarification_request',
  'creation_request',
  'feedback',
] as const;
export type MessageIntentType = (typeof MESSAGE_INTENTS)[number];

export const CONTROL_ACTIONS = [
  'start_interview',
  'continue_interview',
  'next_question',
  'skip_question',
  'pause_interview',
  'resume_interview',
  'end_interview',
  'summarize_interview',
] as const;
export type ControlAction = (typeof CONTROL_ACTIONS)[number];

export const INTENT_LABELS: Record<MessageIntentType, string> = {
  content_contribution: '补充内容',
  task_instruction: '任务指令',
  conversation_control: '对话控制',
  interview_answer: '采访回答',
  correction: '修正此前表达',
  clarification_request: '要求澄清',
  creation_request: '请求结构/起草/审校',
  feedback: '对 AI 输出的反馈',
};

export const CONTROL_ACTION_LABELS: Record<ControlAction, string> = {
  start_interview: '开始素材积累',
  continue_interview: '继续采访',
  next_question: '换一个问题',
  skip_question: '跳过当前问题',
  pause_interview: '暂停采访',
  resume_interview: '恢复采访',
  end_interview: '结束采访',
  summarize_interview: '总结已收集素材',
};

export type IntentSpan = {
  type: MessageIntentType;
  textSpan: { start: number; end: number };
  normalizedInstruction?: string;
  confidence?: number;
  controlAction?: ControlAction;
  focusDirection?: string;
  /** 仅 creation_request 使用：兼容既有 6 类路由 */
  creationIntent?: TurnIntent;
};

export type MessageIntentResult = {
  primaryIntent: MessageIntentType;
  intents: IntentSpan[];
  controlAction?: ControlAction;
  shouldExtractContent: boolean;
  shouldCreateIdeaCandidate: boolean;
  /** 内容贡献/采访回答的原文片段，按原消息顺序拼接；纯指令为空串 */
  contentText: string;
  /** 兼容既有编排层：映射到旧的 6 类 TurnIntent */
  legacyIntent: TurnIntent;
  /** 纯控制消息（无任何实质内容片段） */
  controlOnly: boolean;
  focusDirection?: string;
};

export type ClassifyContext = {
  /** 当前 scope 是否存在活动采访 session；P14.2 接入真实状态后传入 */
  interviewActive?: boolean;
  /** 当前问题文本；用于识别「对/不是」这类短回答，P14.5 深度绑定 */
  lastQuestion?: string;
};

type Segment = { text: string; start: number; end: number };

/** 按常见中文标点切分，保留原始 offset；不把标点吞进任何片段。 */
function splitSegments(text: string): Segment[] {
  const out: Segment[] = [];
  const separator = /[，,。！？!?；;、\n]+/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = separator.exec(text)) !== null) {
    if (match.index > cursor) {
      out.push({ text: text.slice(cursor, match.index), start: cursor, end: match.index });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), start: cursor, end: text.length });
  if (out.length === 0 && text.trim()) out.push({ text: text.trim(), start: 0, end: text.length });
  return out.map((segment) => {
    const leading = segment.text.length - segment.text.trimStart().length;
    const trailing = segment.text.length - segment.text.trimEnd().length;
    return {
      text: segment.text.trim(),
      start: segment.start + leading,
      end: segment.end - trailing,
    };
  }).filter((segment) => segment.text.length > 0);
}

const BARE_ANSWER = /^(对|是|嗯|好|可以|确认|没错|就是这个|不是|不完全是|有一点|不一定)[，。！\s]*$/;

const CONTROL_RULES: ReadonlyArray<{
  action: ControlAction;
  type: MessageIntentType;
  re: RegExp;
  normalized?: string;
}> = [
  { action: 'next_question', type: 'conversation_control', re: /^(换个问题|换一个问题|下一个问题|换一题|换题|再换一个|换一个问题来问|换一个角度)/, normalized: 'next_question' },
  { action: 'skip_question', type: 'conversation_control', re: /^(跳过|先跳过|这题跳过|这个问题跳过|先不答|还没想清楚|没有想清楚|这部分.*先跳过|这个.*先跳过)/, normalized: 'skip_question' },
  { action: 'pause_interview', type: 'conversation_control', re: /^(先到这里|暂停|暂停一下|先停一停|停一下|今天先这样|暂时到这里)/, normalized: 'pause_interview' },
  { action: 'end_interview', type: 'conversation_control', re: /^(结束采访|停止采访|不采访了|采访结束|采访到此结束)/, normalized: 'end_interview' },
  { action: 'resume_interview', type: 'conversation_control', re: /^(继续刚才的?采访|继续之前的?采访|恢复采访|接着采访|继续采访)/, normalized: 'resume_interview' },
  { action: 'summarize_interview', type: 'task_instruction', re: /^(总结|总结一下|汇总|梳理一下).{0,10}(素材|采访|挖掘)/, normalized: 'summarize_interview' },
  { action: 'start_interview', type: 'task_instruction', re: /^(你|请|能不能|可以)?(再问我一些?个?问题|问我一些?个?问题|帮我深入挖掘|深入挖掘|积累更多素材|想为这个主题积累|帮我把这个想法想清楚|把这个想法想清楚|帮我想想清楚|帮我挖掘)/, normalized: 'start_interview' },
  { action: 'continue_interview', type: 'task_instruction', re: /^(你|请|能不能|可以)?(继续问我|继续追问|接着问|再问一个问题|再问我一个)/, normalized: 'continue_interview' },
];

const FOCUS_RE = /^(从|围绕|按|换个|偏).{0,12}(经历|案例|反例|原因|机制|证据|数据|读者|边界|做法|行动|动机).{0,8}(角度|方面|方向)?(继续问|问我|追问|问)?/;
const CORRECTION_RE = /(刚才|之前|上面).{0,20}(不准确|不对|错了|不是这个意思)|我的意思是|不是.*而是|更正一下|纠正一下|我想修正/;
const CLARIFICATION_RE = /(你说的|你提到).{0,20}(具体指什么|是什么意思|什么含义)|解释一下|这是什么意思|能不能说清楚/;
const FEEDBACK_RE = /(这个问题|你问的|刚才那个问题).{0,12}(太泛|不好|没用|太空|太宽)|太泛了|问得不好|换个问法/;

const PRIORITY: Record<MessageIntentType, number> = {
  conversation_control: 8,
  task_instruction: 7,
  correction: 6,
  creation_request: 5,
  clarification_request: 4,
  feedback: 3,
  interview_answer: 2,
  content_contribution: 1,
};

function directionOf(text: string): string | undefined {
  const match = FOCUS_RE.exec(text);
  if (!match) return undefined;
  const hit = match[2];
  return typeof hit === 'string' && hit.trim() ? hit.trim() : undefined;
}

function classifySegment(segment: Segment, ctx: ClassifyContext): Omit<IntentSpan, 'textSpan'> {
  const text = segment.text;

  for (const rule of CONTROL_RULES) {
    if (rule.re.test(text)) {
      return {
        type: rule.type,
        ...(rule.normalized ? { normalizedInstruction: rule.normalized } : {}),
        confidence: 1,
        controlAction: rule.action,
      };
    }
  }

  // 指定追问角度：即使没有明确的「继续采访」四字，也是任务指令。
  const focus = directionOf(text);
  if (focus && /(问|采访|追问|挖掘)/.test(text)) {
    return {
      type: 'task_instruction',
      normalizedInstruction: 'continue_interview',
      confidence: 0.95,
      controlAction: 'continue_interview',
      focusDirection: focus,
    };
  }

  // 既有六类确定性指令保持原路由，新增意图不覆盖它们的语义。
  const creation = detectIntent(text);
  if (creation !== 'capture') {
    return {
      type: 'creation_request',
      normalizedInstruction: creation,
      confidence: 0.9,
      creationIntent: creation,
    };
  }

  if (CORRECTION_RE.test(text)) return { type: 'correction', confidence: 0.85 };
  if (CLARIFICATION_RE.test(text)) return { type: 'clarification_request', confidence: 0.85 };
  if (FEEDBACK_RE.test(text)) return { type: 'feedback', confidence: 0.85 };

  // 短回答必须结合上一问，不能脱离上下文独立成观点卡。
  if (BARE_ANSWER.test(text)) {
    return { type: 'interview_answer', normalizedInstruction: 'short_answer', confidence: 0.9 };
  }
  // 活动采访中的普通文本一律先当回答，结合当前问题处理；纯指令已在上面优先识别。
  if (ctx.interviewActive === true) {
    return { type: 'interview_answer', confidence: 0.7 };
  }
  return { type: 'content_contribution', confidence: 0.8 };
}

/**
 * 对一条用户消息做多意图分类。所有控制动作来自白名单，模型无关。
 * `legacyIntent` 保证既有编排/回归的 6 类语义不中断。
 */
export function classifyMessage(text: string, context: ClassifyContext = {}): MessageIntentResult {
  const segments = splitSegments(text);
  const intents: IntentSpan[] = segments.map((segment) => ({
    ...classifySegment(segment, context),
    textSpan: { start: segment.start, end: segment.end },
  }));

  if (intents.length === 0) {
    return {
      primaryIntent: 'content_contribution',
      intents: [],
      shouldExtractContent: false,
      shouldCreateIdeaCandidate: false,
      contentText: '',
      legacyIntent: 'capture',
      controlOnly: false,
    };
  }

  const primary = intents.reduce((best, item) =>
    PRIORITY[item.type] > PRIORITY[best.type] ? item : best,
  );

  const contentSegments = segments.filter((_, idx) => {
    const type = intents[idx]?.type;
    // 纠正是对既有表达的实质修正，属于内容贡献；编排层据此走 supersedes 链。
    if (type !== 'content_contribution' && type !== 'interview_answer' && type !== 'correction') return false;
    if (BARE_ANSWER.test(segments[idx]?.text ?? '')) return false;
    return true;
  });
  const contentText = contentSegments.map((segment) => segment.text).join('；');
  const shouldCreateIdeaCandidate = contentText.length > 0;
  const controlAction = intents.find((item) => item.controlAction !== undefined)?.controlAction;
  const focusDirection = intents.find((item) => item.focusDirection !== undefined)?.focusDirection;
  const creation = intents.find((item) => item.creationIntent !== undefined)?.creationIntent;

  return {
    primaryIntent: primary.type,
    intents,
    ...(controlAction ? { controlAction } : {}),
    ...(focusDirection ? { focusDirection } : {}),
    shouldExtractContent: shouldCreateIdeaCandidate,
    shouldCreateIdeaCandidate,
    contentText,
    legacyIntent: creation ?? 'capture',
    controlOnly: !shouldCreateIdeaCandidate,
  };
}
