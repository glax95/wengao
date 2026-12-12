import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { assertOwnsProject, getChapter } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { listIdeaCards } from '@/lib/repo/conversation';
import { getWork } from '@/lib/repo/growth';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
import {
  addExperiment,
  addVersion,
  listExperiments,
  setExperimentStatus,
} from '@/lib/repo/ablation';
import { addTypedExperiment } from '@/lib/repo/evaluation';
import { getWritingOutput } from '@/lib/repo/writing-outputs';
import { EXPERIMENT_TYPES, validateExperimentType } from '@/lib/p11/ablation-types';
import { CHANNEL_FAMILY_IDS, CONTENT_FORM_IDS, PURPOSE_IDS } from '@/lib/p11/taxonomy';
import { designExperiment, generateVariant, type ChapterSource } from '@/lib/agent/ablation';
import { putProvenance } from '@/lib/repo/ablation-evidence';

/**
 * 消融实验入口（P5，Q12=A 用户主动触发、Q14=A 确定性提示）。
 * 用户主动触发在所有驾驶等级可用——不走 runTurn 的 availableAgents 等级闸。
 * 路由内 requireOwnerId；仓储逐次校验归属。
 *
 * P11.5：新增 experimentType / condition / snapshotId / pairedGroupId 可选扩列，
 * 走 addTypedExperiment 时强制写快照、rubric 版本与生成条件；
 * 跨内容形态只允许 multi_factor，标成 channel/purpose/rule 一律 400。旧调用保持不变。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const conditionSchema = z.object({
  form: z.enum(CONTENT_FORM_IDS),
  purpose: z.enum(PURPOSE_IDS),
  channelFamily: z.enum(CHANNEL_FAMILY_IDS),
  ruleSetHash: z.string().min(1, '实验条件缺规则集指纹'),
  model: z.string().min(1, '实验条件缺模型名'),
  baselineForm: z.enum(CONTENT_FORM_IDS).optional(),
  baselinePurpose: z.enum(PURPOSE_IDS).optional(),
  baselineChannelFamily: z.enum(CHANNEL_FAMILY_IDS).optional(),
});

const createSchema = z.object({
  projectId: z.string().uuid('projectId 格式不对'),
  chapterId: z.string().uuid('chapterId 格式不对'),
  ruleId: z.string().min(1, '请选择一条规则'),
  /** P6.1：可选关联作品；传播维度只读这件作品的真实指标 */
  workId: z.string().uuid('workId 格式不对').optional(),
  /** P11.5 多维消融扩列：四种实验类型，跨形态只能是 multi_factor */
  experimentType: z.enum(EXPERIMENT_TYPES).optional(),
  /** P11.5：对照输出；用于校验快照归属与推导基线形态/目的/渠道 */
  outputId: z.string().uuid('outputId 格式不对').optional(),
  snapshotId: z.string().uuid('snapshotId 格式不对').optional(),
  condition: conditionSchema.optional(),
  rubricVersion: z.string().min(1).max(40).optional(),
  pairedGroupId: z.string().uuid('pairedGroupId 格式不对').optional(),
});

const listSchema = z.object({
  projectId: z.string().uuid('projectId 格式不对'),
  ruleId: z.string().optional(),
});

/** 列出某本书的实验历史（规则页「历史实验」区用）。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const url = new URL(request.url);
  const parsed = listSchema.safeParse({
    projectId: url.searchParams.get('projectId'),
    ruleId: url.searchParams.get('ruleId') ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: 'projectId 格式不对' }, { status: 400 });
  }
  try {
    const rows = await listExperiments(ownerId, parsed.data.projectId, parsed.data.ruleId);
    return NextResponse.json({ experiments: rows });
  } catch {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }
}

/** 建实验 + 生成对照版。实验版只写 ablation_versions，绝不写 chapters。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  const { projectId, chapterId, ruleId, workId, experimentType, outputId, snapshotId, condition, rubricVersion, pairedGroupId } =
    parsed.data;
  try {
    if (workId) {
      const work = await getWork(ownerId, workId).catch(() => null);
      if (!work || work.projectId !== projectId) {
        return NextResponse.json({ error: '找不到这件作品' }, { status: 404 });
      }
    }
    if (!(await assertOwnsProject(ownerId, projectId))) {
      return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
    }
    const found = await getChapter(ownerId, chapterId);
    if (!found) return NextResponse.json({ error: '找不到这一章' }, { status: 404 });
    // 同一作者名下的跨书 chapterId 不能挂到本书实验：归属必须三元组一致。
    if (found.project.id !== projectId) {
      return NextResponse.json({ error: '找不到这一章' }, { status: 404 });
    }
    const chapter = found.chapter;
    if (!chapter.body.trim()) {
      return NextResponse.json({ error: '先写一段正文再实验' }, { status: 400 });
    }
    const rules = await listEnabledRules(ownerId, projectId);
    const rule = rules.find((r) => (r.uuid ?? r.id) === ruleId || r.id === ruleId);
    if (!rule) {
      return NextResponse.json({ error: '这条规则未启用或不存在' }, { status: 400 });
    }

    const source: ChapterSource = {
      idx: chapter.idx,
      title: chapter.title,
      claim: chapter.claim,
      body: chapter.body,
    };
    const design = designExperiment({ ...rule, enabled: true }, source);

    // P11.5：多维消融扩列。只在新字段出现时走严格路径，旧 A/B 请求行为完全不变。
    let exp;
    if (experimentType || condition || snapshotId) {
      if (!experimentType || !condition) {
        return NextResponse.json({ error: '多维消融必须同时给出实验类型与生成条件' }, { status: 400 });
      }
      if (!snapshotId) {
        return NextResponse.json({ error: '多维消融必须绑定本次生成的快照' }, { status: 400 });
      }
      let baselineForm = condition.baselineForm;
      let baselinePurpose = condition.baselinePurpose;
      let baselineChannelFamily = condition.baselineChannelFamily;
      if (outputId) {
        const output = await getWritingOutput(ownerId, outputId);
        if (!output || output.projectId !== projectId) {
          return NextResponse.json({ error: '找不到这个写作输出' }, { status: 404 });
        }
        // 输出本身是基线：没显式给基线时用输出的形态/目的/渠道，跨形态就一定能被识别。
        baselineForm = baselineForm ?? (output.contentForm as (typeof CONTENT_FORM_IDS)[number]);
        baselinePurpose = baselinePurpose ?? (output.primaryPurpose as (typeof PURPOSE_IDS)[number]);
        baselineChannelFamily = baselineChannelFamily
          ?? (output.channelFamily as (typeof CHANNEL_FAMILY_IDS)[number]);
      }
      const mergedCondition = {
        ...condition,
        ...(baselineForm ? { baselineForm } : {}),
        ...(baselinePurpose ? { baselinePurpose } : {}),
        ...(baselineChannelFamily ? { baselineChannelFamily } : {}),
      };
      const typeError = validateExperimentType(experimentType, mergedCondition);
      if (typeError) return NextResponse.json({ error: typeError }, { status: 400 });
      exp = await addTypedExperiment({
        ownerId,
        projectId,
        chapterId,
        ruleId: rule.uuid ?? rule.id,
        workId,
        hypothesis: design.hypothesis,
        experimentType,
        condition: mergedCondition,
        snapshotId,
        ...(rubricVersion ? { rubricVersion } : {}),
        ...(pairedGroupId ? { pairedGroupId } : {}),
      });
    } else {
      exp = await addExperiment({
        ownerId,
        projectId,
        chapterId,
        ruleId: rule.uuid ?? rule.id,
        workId,
        hypothesis: design.hypothesis,
      });
    }

    // A 版快照：原稿原样入库，不改动 chapters。
    await addVersion({
      ownerId,
      projectId,
      experimentId: exp.id,
      variant: 'A',
      title: chapter.title,
      claim: chapter.claim,
      body: chapter.body,
      ruleChanges: [],
      trace: [],
    });

    const cards = await listIdeaCards(ownerId, projectId);
    const ideaIds = cards.map((c) => c.id);
    const config = await resolveOwnerConfig(ownerId).catch(() => resolveConfig());
    const result = await generateVariant({
      ownerId,
      projectId,
      config,
      design,
      chapter: source,
      ideaIds,
      ideas: cards.map((c) => ({ id: c.id, content: c.content, source: c.source, sourceRef: c.sourceRef })),
      workId,
    });

    // P6-3 溯源：无论成败都记录本次模型/Prompt哈希/生成条件/规则前后状态；
    // 只写审计表，不改变 P5 apply/restore 的 CAS 与偏好语义。
    const prov = result.provenance;
    await putProvenance({
      ownerId,
      projectId,
      experimentId: exp.id,
      ruleId: rule.uuid ?? rule.id,
      model: prov?.model ?? config?.model ?? '',
      provider: prov?.provider ?? config?.provider ?? '',
      promptHash: prov?.promptHash ?? '',
      params: prov?.params ?? {},
      ruleBefore: { ruleId: rule.uuid ?? rule.id, name: rule.name, enabled: true },
      // 只有真正生成了 B 版才记录「规则已关闭」；降级/失败不谎称改动。
      ruleAfter: result.ok
        ? { ruleId: rule.uuid ?? rule.id, name: rule.name, enabledForVariant: false, changes: [rule.name] }
        : { ruleId: rule.uuid ?? rule.id, name: rule.name, enabledForVariant: true, changes: [] },
      conditions: {
        ...(prov?.conditions ?? {}),
        multiVariable: result.multiVariable,
        chapterIdx: chapter.idx,
      },
      generationStatus: prov?.generationStatus ?? (result.ok ? 'ok' : 'failed'),
    }).catch((err) => {
      // 溯源失败不阻断实验主流程，但必须留痕，避免审计静默缺失。
      console.error('[ablation] 写溯源失败', { experimentId: exp.id, err });
    });

    if (!result.ok) {
      // 失败也保留实验与原稿快照，状态标 cancelled，不删除历史；不伪造 B 版。
      await setExperimentStatus(ownerId, projectId, exp.id, {
        status: 'cancelled',
        expectedVersion: exp.version,
      }).catch(() => undefined);
      return NextResponse.json({
        experimentId: exp.id,
        degraded: true,
        reason: result.reason,
      });
    }

    await addVersion({
      ownerId,
      projectId,
      experimentId: exp.id,
      variant: 'B',
      title: chapter.title,
      claim: chapter.claim,
      body: result.body,
      ruleChanges: [rule.name],
      trace: result.trace,
    });
    await setExperimentStatus(ownerId, projectId, exp.id, {
      status: 'running',
      multiVariable: result.multiVariable,
      expectedVersion: exp.version,
    });
    return NextResponse.json({
      experimentId: exp.id,
      experimentType: exp.experimentType,
      degraded: false,
      multiVariable: result.multiVariable,
      reason: result.multiVariable ? '检测到其他规则也发生了变化，本次不可归因于单条规则' : '',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '创建实验失败';
    const status = message === '找不到该实验' || message === '找不到这本稿子' ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
