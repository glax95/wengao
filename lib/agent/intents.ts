/**
 * 用户意图识别（P1）。本地确定性规则，不依赖 LLM。
 *
 * 文档二第五节要求「用户不需要知道该用什么功能，只表达意图」：
 * 主编先听懂这句话要干什么，再把活派给对应角色。用本地规则而非模型分类，
 * 是为了降级时仍能路由（模型没接入也要能追问、审查、捕捉观点），
 * 也为了意图判定本身可回归、不随模型漂移。
 *
 * 顺序即优先级：审查/框架/起草是明确指令，优先于默认的观点捕捉。
 */

export type TurnIntent = 'capture' | 'outline' | 'draft' | 'review' | 'research' | 'resume';

export const INTENT_LABELS: Record<TurnIntent, string> = {
  capture: '捕捉观点',
  outline: '搭框架',
  draft: '起草正文',
  review: '质量审查',
  research: '找素材',
  resume: '接着上次写',
};

const PATTERNS: ReadonlyArray<{ intent: TurnIntent; re: RegExp }> = [
  // P6-2：「继续刚才的文章」先于 draft 的「接着写」匹配，恢复项目与阶段而不是重新起草。
  { intent: 'resume', re: /继续刚才|接着刚才|继续上次|接着上次|回到刚才|继续之前|上次写到|刚才那篇|继续写刚才/ },
  { intent: 'review', re: /审查|检查|门禁|漏洞|哪里不对|找问题|挑刺|批判|质量|有没有问题/ },
  { intent: 'outline', re: /框架|结构|大纲|章节|目录|分几章|怎么安排|怎么组织|列个纲/ },
  { intent: 'draft', re: /起草|写成|初稿|扩写|写一段|帮我写|生成正文|写正文|成文|接着写/ },
  { intent: 'research', re: /找素材|找资料|查资料|知识库|检索|有没有.*(案例|笔记|资料|素材)|推荐素材/ },
];

/** 判断这句话该派给谁。空串按观点捕捉处理（调用方已拒空）。 */
export function detectIntent(text: string): TurnIntent {
  for (const { intent, re } of PATTERNS) {
    if (re.test(text)) return intent;
  }
  return 'capture';
}

/** 观点类别的轻量推断，决定素材卡的 tag；只从文本取，不编造。 */
export function inferTag(text: string): string {
  if (/因为|所以|原因在于|机制|为什么会|导致/.test(text)) return 'mechanism';
  if (/比如|例子|我见过|有一次|当时|现场|亲眼/.test(text)) return 'evidence';
  if (/什么时候不|前提是|边界|不适用|除非|失效/.test(text)) return 'boundary';
  if (/应该|必须|建议|做法是|第一步|先.*再/.test(text)) return 'action';
  if (/读者|用户|谁会读|受众/.test(text)) return 'reader';
  return 'scene';
}
