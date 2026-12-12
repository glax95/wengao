import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { parseWritingTaskProfile, ProfileValidationError } from '@/lib/p11/profile';
import { getLatestProfile, WritingOutputAccessError, getWritingOutput } from '@/lib/repo/writing-outputs';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  resolveRules,
  resolveWorkflow,
  toSnapshotRules,
} from '@/lib/p11/rule-resolver';
import {
  ensureP11Catalog,
  selectTools,
  toSnapshotTools,
} from '@/lib/p11/tool-registry';
import { listEnabledRules } from '@/lib/repo/rules';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * P11.2 解析摘要：按当前 Profile/阶段返回真实生效规则、工具与冲突。
 * 只做幂等的系统目录种子初始化（不触碰用户正文/Profile/快照），不调用模型；
 * 真正的规则/工具落库只发生在快照创建流程。owner 校验在所有路径之前完成。
 */

const querySchema = z.object({
  outputId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  profile: z.string().optional(),
  stage: z.enum(['setup', 'interview', 'outline', 'draft', 'audit']).optional(),
});

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  const parsed = querySchema.safeParse(params);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '参数不对' }, { status: 400 });
  }
  const { outputId, projectId, profile: rawProfile, stage } = parsed.data;
  try {
    let targetProjectId = projectId;
    let profileValue: unknown = rawProfile ? JSON.parse(rawProfile) : undefined;
    if (outputId) {
      const output = await getWritingOutput(ownerId, outputId);
      if (!output) throw new WritingOutputAccessError();
      targetProjectId = output.projectId;
      const latest = await getLatestProfile(ownerId, outputId);
      profileValue = latest?.profileJson ?? profileValue;
    }
    if (!targetProjectId || !profileValue) {
      return NextResponse.json({ error: '需要 outputId 或 projectId + profile' }, { status: 400 });
    }
    if (!(await assertOwnsProject(ownerId, targetProjectId))) {
      return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
    }
    // 临时预览允许传未落库的 Profile；解析前仍校验 project 归属（通过 listEnabledRules 的仓储入口）。
    const profile = parseWritingTaskProfile(profileValue);
    await listEnabledRules(ownerId, targetProjectId);
    await ensureP11Catalog(ownerId);
    const stagePart = stage ? { stage } : {};
    const [rules, tools, workflow] = await Promise.all([
      resolveRules({ ownerId, projectId: targetProjectId, profile, ...stagePart }),
      selectTools({ ownerId, profile, ...stagePart }),
      resolveWorkflow(ownerId, profile.contentForm),
    ]);
    return NextResponse.json({
      rules: toSnapshotRules(rules),
      tools: toSnapshotTools(tools),
      conflicts: rules.conflicts.map((c) => ({ ruleId: c.ruleId, note: c.note })),
      counts: {
        rules: rules.counts.effective,
        tools: tools.counts.selected,
        skippedTools: tools.counts.skipped,
      },
      workflowVersion: workflow.workflowVersion,
      outputSchemaVersion: workflow.outputSchemaVersion,
    });
  } catch (error) {
    if (error instanceof ProfileValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof WritingOutputAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: 'profile JSON 格式不对' }, { status: 400 });
    }
    throw error;
  }
}
