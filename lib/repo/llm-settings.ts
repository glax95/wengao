import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { llmSettings, type LlmSettingRow } from '@/lib/db/schema';
import { decryptSecret, encryptSecret } from '@/lib/crypto/secret';
import { resolveConfig, type LLMConfig } from '@/lib/llm/client';

/**
 * 自备 LLM Key（决策 Q2 / DEBT-005）。
 * ownerId 是主键，天然一人一行、越权无从谈起；密钥只以密文入库，
 * 任何视图与响应都不返回明文或密文字段，只给「是否配置」。
 */

export type LlmSettingsView = {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  updatedAt: string | null;
};

/** 安全视图：显式列字段，绝不带 apiKeyEncrypted。 */
export function viewOf(row: LlmSettingRow | undefined): LlmSettingsView {
  if (!row) return { baseUrl: '', model: '', hasKey: false, updatedAt: null };
  return {
    baseUrl: row.baseUrl,
    model: row.model,
    hasKey: Boolean(decryptSecret(row.apiKeyEncrypted)),
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

/** 读取当前作者的设置安全视图（不含密钥与密文字段）。 */
export async function getLlmSettingsView(ownerId: string): Promise<LlmSettingsView> {
  const rows = await db
    .select()
    .from(llmSettings)
    .where(eq(llmSettings.ownerId, ownerId))
    .limit(1);
  return viewOf(rows[0]);
}

/** 保存或更新：明文只存在于入参，落库前即加密；未提供 key 时保留原 key 不清空。 */
export async function saveLlmSettings(
  ownerId: string,
  input: { baseUrl: string; model: string; apiKey?: string | undefined },
): Promise<LlmSettingsView> {
  const existing = (
    await db.select().from(llmSettings).where(eq(llmSettings.ownerId, ownerId)).limit(1)
  )[0];
  const nextUrl = input.baseUrl.trim();
  const hasNewKey = Boolean(input.apiKey?.trim());
  // 安全硬闸门（深审 Must Fix）：换 Base URL 却留空 Key，会把旧凭证发往新端点。
  // 在仓储源头拒绝，不能只靠 UI 提示——直连 Server Action 同样被挡住。
  if (existing && existing.baseUrl !== nextUrl && !hasNewKey) {
    throw new Error('更换 Base URL 时必须重新填写 API Key，避免旧密钥被发往新地址');
  }
  const encrypted = hasNewKey
    ? encryptSecret(input.apiKey!.trim())
    : (existing?.apiKeyEncrypted ?? '');
  await db
    .insert(llmSettings)
    .values({
      ownerId,
      baseUrl: input.baseUrl.trim(),
      model: input.model.trim(),
      apiKeyEncrypted: encrypted,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: llmSettings.ownerId,
      set: {
        baseUrl: input.baseUrl.trim(),
        model: input.model.trim(),
        apiKeyEncrypted: encrypted,
        updatedAt: new Date(),
      },
    });
  return getLlmSettingsView(ownerId);
}

/** 清除自备配置：整行删除，退回免密钥通道。 */
export async function clearLlmSettings(ownerId: string): Promise<void> {
  await db.delete(llmSettings).where(eq(llmSettings.ownerId, ownerId));
}

/**
 * 为某个作者解析可用配置：设置页填了 Base URL + Key 就走 custom（不限额），
 * 否则回落到 keyless 环境变量；两者都没有返回 null，调用方按未配置降级。
 * 明文密钥只在内存里交给模型网关，绝不进日志或前端。
 */
export async function resolveOwnerConfig(ownerId: string): Promise<LLMConfig | null> {
  const rows = await db
    .select()
    .from(llmSettings)
    .where(eq(llmSettings.ownerId, ownerId))
    .limit(1);
  const row = rows[0];
  if (!row) return resolveConfig();
  const apiKey = decryptSecret(row.apiKeyEncrypted);
  if (!row.baseUrl.trim() || !apiKey) return resolveConfig();
  return resolveConfig({ baseUrl: row.baseUrl, apiKey, model: row.model });
}
