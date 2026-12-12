import { z } from 'zod';
import { invokeModel } from '@/lib/llm/invoke';
import { systemPromptFor } from '@/lib/agent/roles';
import type { LLMConfig } from '@/lib/llm/client';

/**
 * P9.5 模型审查（批判编辑）：发现确定性门禁覆盖不到的隐含假设、论证跳跃、
 * 反方遗漏、偷换概念、证据不足与结构失衡。每条意见必须引用原文具体句段，
 * 并区分事实/证据/逻辑/表达/偏好；个人审美不得伪装成客观错误。
 * 与确定性门禁分别保存，互不覆盖。
 */

export type ModelReviewInput = {
  ownerId: string;
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  chapterBody: string;
  level: string;
  config: LLMConfig;
  signal?: AbortSignal | undefined;
  fetchImpl?: typeof fetch | undefined;
  turnId?: string | undefined;
};

const OpinionSchema = z.object({
  quote: z.string().min(2),
  category: z.enum(['fact', 'evidence', 'logic', 'expression', 'preference']),
  text: z.string().min(2).max(500),
});
const ReviewSchema = z.object({ opinions: z.array(OpinionSchema).max(10) });

export type ModelOpinion = z.infer<typeof OpinionSchema>;

/** 调模型审一章，返回经校验且能在正文定位的意见；失败返回空数组，调用方如实降级。 */
export async function modelReviewChapter(input: ModelReviewInput): Promise<ModelOpinion[]> {
  const invoked = await invokeModel({
    ownerId: input.ownerId,
    projectId: input.projectId,
    purpose: 'review-model',
    promptVersion: 'review-v1-p9',
    config: input.config,
    messages: [
      {
        role: 'system',
        content: [
          systemPromptFor('critical-editor', input.level as never),
          '额外要求：只输出 JSON {opinions:[{quote,category,text}]}。quote 必须是下面正文里逐字出现的一句话，不能改写；',
          'category 只能是 fact(事实错误)/evidence(证据不足)/logic(逻辑问题)/expression(表达建议)/preference(作者风格偏好)；',
          '个人审美偏好必须标 preference，不得伪装成客观事实或逻辑错误；每条意见指向 quote 那一句；没有问题就输出 {"opinions":[]}。',
        ].join('\n'),
      },
      { role: 'user', content: `章节：${input.chapterTitle}\n正文：\n${input.chapterBody}` },
    ],
    signal: input.signal,
    fetchImpl: input.fetchImpl,
    ...(input.turnId ? { turnId: input.turnId } : {}),
  });
  if (invoked.kind !== 'success') return [];
  const cleaned = invoked.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return [];
  const parsed = ReviewSchema.safeParse(JSON.parse(cleaned.slice(start, end + 1)));
  if (!parsed.success) return [];
  // 服务端二次校验：quote 必须在正文逐字出现，杜绝模型编造定位。
  return parsed.data.opinions.filter((o) => input.chapterBody.includes(o.quote));
}
