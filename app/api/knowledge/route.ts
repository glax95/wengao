import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ownsProject } from '@/lib/repo/conversation';
import {
  addKnowledgeSource,
  listKnowledgeSources,
  revokeKnowledgeSource,
} from '@/lib/repo/conversation';

/**
 * 知识源接口（P2，决策 Q8）。
 *
 * 安全：/api/knowledge 不在 middleware 的 /studio 保护前缀内，路由内自行
 * requireOwnerId()；归属校验走仓储层（传 projectId 必校验）。凭证只在服务端
 * 短暂存在，addKnowledgeSource 立即 AES-256-GCM 加密入库，任何响应都不含密文，
 * 前端只见 SafeKnowledgeSource。
 *
 * Q8 边界：P2 只做粘贴(paste)/文件(file)文本导入 + 最小 API(api)登记，
 * 不实际连接外部服务实时拉取（留 P3）；撤销即清凭证并禁用。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const KINDS = ['paste', 'file', 'api'] as const;

const addSchema = z.object({
  projectId: z.string().uuid().optional(),
  name: z.string().trim().min(1, '给它起个名字').max(80),
  kind: z.enum(KINDS),
  content: z.string().max(200_000, '单份资料最多 20 万字').default(''),
  /** 明文凭证，仅 api 类型需要；服务端加密后入库 */
  credential: z.string().max(4000).optional(),
});

const deleteSchema = z.object({ sourceId: z.string().uuid() });

function safeList(sources: Awaited<ReturnType<typeof listKnowledgeSources>>) {
  // 显式列字段，杜绝凭证密文随 JSON 意外下发
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    enabled: s.enabled,
    contentLength: s.content.length,
    createdAt: s.createdAt.toISOString(),
  }));
}

/** 列出知识源；传 projectId 校验归属，不传则该作者全部。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? undefined;
  if (projectId) {
    if (!(await ownsProject(ownerId, projectId))) {
      return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
    }
  }
  const sources = await listKnowledgeSources(ownerId, projectId);
  return NextResponse.json({ sources: safeList(sources) });
}

/** 新增知识源；凭证服务端加密，响应不含密文。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = addSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  const { projectId, name, kind, content, credential } = parsed.data;
  if (projectId && !(await ownsProject(ownerId, projectId))) {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }
  if (kind !== 'api' && !content.trim()) {
    return NextResponse.json({ error: '资料内容不能为空' }, { status: 400 });
  }
  // DEBT-008：API 层文本防护，与前端扩展名/MIME 校验双保险。
  // 直连 POST 可绕过前端，这里拒绝二进制残留（NUL / 非常规控制字符）与非 UTF-8 内容。
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(content)) {
    return NextResponse.json({ error: '资料含二进制字符或乱码，请只上传纯文本' }, { status: 400 });
  }
  if (new TextEncoder().encode(content).byteLength > 2_000_000) {
    return NextResponse.json({ error: '单份资料超过 2 MB，请拆分后再传' }, { status: 400 });
  }
  if (kind === 'api' && !credential?.trim()) {
    return NextResponse.json({ error: '连接需要填写凭证' }, { status: 400 });
  }

  try {
    const saved = await addKnowledgeSource({
      ownerId,
      projectId,
      name,
      kind,
      content,
      credential: credential?.trim(),
    });
    return NextResponse.json({
      source: {
        id: saved.id,
        name: saved.name,
        kind: saved.kind,
        enabled: saved.enabled,
        contentLength: saved.content.length,
        createdAt: saved.createdAt.toISOString(),
      },
    });
  } catch {
    return NextResponse.json({ error: '保存失败，请重试' }, { status: 500 });
  }
}

/** 撤销知识源：清凭证并禁用，不物理删历史内容。 */
export async function DELETE(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = deleteSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: 'sourceId 格式不对' }, { status: 400 });
  }
  try {
    await revokeKnowledgeSource(ownerId, parsed.data.sourceId);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: '撤销失败或无权操作' }, { status: 404 });
  }
}
