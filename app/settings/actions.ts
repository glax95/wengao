'use server';

import { requireOwnerId } from '@/lib/auth/session';
import {
  clearLlmSettings,
  getLlmSettingsView,
  saveLlmSettings,
  type LlmSettingsView,
} from '@/lib/repo/llm-settings';
import { visibleUsage } from '@/lib/llm/quota';
import { resolveSafeEndpoint } from '@/lib/llm/endpoint-security';

export type SettingsResult = { ok: boolean; message: string; view: LlmSettingsView };

/** 只读当前作者的设置安全视图（不含密钥）与用量。 */
export async function loadSettings(): Promise<{ view: LlmSettingsView; usage: string }> {
  const ownerId = await requireOwnerId();
  const view = await getLlmSettingsView(ownerId);
  const usage = await visibleUsage(ownerId, view.hasKey ? 'custom' : 'keyless');
  return { view, usage };
}

/**
 * 保存自备 Key：明文只经此 Server Action 入参进内存，落库即加密。
 * 返回给前端的是安全视图，不含密钥，也不含密文。
 */
export async function saveLlmKeyAction(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
}): Promise<SettingsResult> {
  const ownerId = await requireOwnerId();
  const baseUrl = input.baseUrl?.trim() ?? '';
  const model = input.model?.trim() ?? '';
  // 密钥会随每次请求发往这个地址：静态规则 + DNS 解析结果都要过安全校验。
  // 与 lib/llm/client.ts 共用同一套判定，不能只靠页面表单拦一层。
  const endpoint = await resolveSafeEndpoint(baseUrl, { env: process.env });
  if (!endpoint.ok) {
    return {
      ok: false,
      message: `Base URL 不安全：${endpoint.reason || '已拒绝'}`,
      view: await getLlmSettingsView(ownerId),
    };
  }
  try {
    const view = await saveLlmSettings(ownerId, {
      baseUrl,
      model,
      apiKey: input.apiKey?.trim() || undefined,
    });
    return { ok: true, message: '已保存自备 Key（服务端加密，页面不再显示明文）', view };
  } catch (err) {
    // 仓储层抛出的「换地址须重填 Key」要如实回给作者，不能笼统归因于密钥配置。
    const detail = err instanceof Error ? err.message : '未知错误';
    return {
      ok: false,
      message: detail.includes('SESSION_SECRET')
        ? '保存失败：服务端缺少 SESSION_SECRET，无法加密凭证'
        : `保存失败：${detail}`,
      view: await getLlmSettingsView(ownerId),
    };
  }
}

/** 清除自备 Key：退回免密钥通道，用量回到按日配额。 */
export async function clearLlmKeyAction(): Promise<SettingsResult> {
  const ownerId = await requireOwnerId();
  await clearLlmSettings(ownerId);
  return {
    ok: true,
    message: '已清除自备 Key，回到免密钥通道（每日配额）',
    view: { baseUrl: '', model: '', hasKey: false, updatedAt: null },
  };
}
