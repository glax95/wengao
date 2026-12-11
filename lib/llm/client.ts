import 'server-only';
import {
  checkStaticEndpoint,
  endpointOfShared,
  pinnedFetch,
  resolveSafeEndpoint,
} from '@/lib/llm/endpoint-security';

/**
 * LLM 统一接口（P0，决策 Q2）。
 *
 * 两条通道：
 * - keyless（默认）：走服务端环境变量配置的免密钥网关；网关地址与凭据只从环境读，
 *   绝不在代码或前端出现。未配置时 isConfigured() 返回 false，调用方必须降级，
 *   不得拿预设文本冒充 AI 输出。
 * - custom（可选）：设置页填 Base URL / Key / Model，走 OpenAI 兼容接口；不限额。
 *
 * 错误分类沿用成熟约定，便于上层精确降级，不把「没开通」误报成「网络不通」。
 */

export const DEFAULT_MODEL = 'deepseek-v4-flash';

export type Provider = 'keyless' | 'custom';

export type LLMConfig = {
  provider: Provider;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
};

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };

export type ChatResult = {
  text: string;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number } | undefined;
};

export type LLMErrorKind =
  | 'unconfigured'
  | 'config'
  | 'auth'
  | 'network'
  | 'rate'
  | 'server'
  | 'empty'
  | 'aborted';

export class LLMError extends Error {
  kind: LLMErrorKind;
  status?: number | undefined;
  detail?: string | undefined;
  constructor(kind: LLMErrorKind, message: string, detail?: string, status?: number) {
    super(message);
    this.kind = kind;
    this.detail = detail;
    this.status = status;
  }
}

/**
 * 解析配置：只填了模型名或什么都没填 → keyless；Base URL + Key 齐全 → custom。
 * keyless 的网关地址来自 LLM_KEYLESS_ENDPOINT，凭据来自 LLM_KEYLESS_TOKEN，
 * 二者缺任一即视为未配置（isConfigured=false），上层走人工草稿模式。
 */
export function resolveConfig(input?: {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  env?: Record<string, string | undefined>;
}): LLMConfig | null {
  const env = input?.env ?? {
    LLM_KEYLESS_ENDPOINT: process.env.LLM_KEYLESS_ENDPOINT,
    LLM_KEYLESS_TOKEN: process.env.LLM_KEYLESS_TOKEN,
  };
  const customUrl = input?.baseUrl?.trim() ?? '';
  const customKey = input?.apiKey?.trim() ?? '';
  const model = input?.model?.trim() || DEFAULT_MODEL;
  const temperature = typeof input?.temperature === 'number' ? input.temperature : 0.8;
  const maxTokens = input?.maxTokens || 4096;

  if (customUrl && customKey) {
    return { provider: 'custom', baseUrl: customUrl, apiKey: customKey, model, temperature, maxTokens };
  }
  const endpoint = env.LLM_KEYLESS_ENDPOINT?.trim() ?? '';
  const token = env.LLM_KEYLESS_TOKEN?.trim() ?? '';
  if (!endpoint || !token) return null;
  return {
    provider: 'keyless',
    baseUrl: endpoint,
    apiKey: token,
    model,
    temperature,
    maxTokens,
  };
}

/** 是否有可用配置；未配置时调用方必须降级，不得返回预设文本冒充 AI 输出。 */
export function isConfigured(config: LLMConfig | null): boolean {
  return config !== null;
}

/** 把 Base URL 归一到 chat/completions；归一规则与安全校验共用同一实现。 */
export const endpointOf = endpointOfShared;

function friendly(status: number, body: string): LLMError {
  const short = String(body).slice(0, 300);
  if (status === 401 || status === 403) {
    return new LLMError('auth', '模型鉴权失败，请检查密钥或确认应用已开通 AI 能力。', short, status);
  }
  if (status === 404) return new LLMError('config', '接口地址或模型名不正确（404）。', short, status);
  if (status === 429) return new LLMError('rate', '触发限流或额度不足，请稍后重试。', short, status);
  if (status >= 500) return new LLMError('server', '模型服务暂时不可用，请稍后重试。', short, status);
  return new LLMError('config', `请求失败（${status}）：${short}`, short, status);
}

function contentOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    return v
      .map((p) => {
        if (typeof p === 'string') return p;
        if (p && typeof p === 'object') {
          const rec = p as Record<string, unknown>;
          // 只认正文片段；thinking/reasoning 不是正文，不得混入发布内容。
          if (rec.type === 'reasoning' || rec.type === 'thinking') return '';
          return String(rec.text ?? rec.content ?? '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

export type ChatOptions = {
  messages: ChatMessage[];
  config: LLMConfig;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 注入 fetch，便于测试时不打真实网络 */
  fetchImpl?: typeof fetch;
};

/**
 * 发起一次非流式对话。正文为空一律抛 LLMError('empty')，绝不返回空串冒充成功。
 * 思考过程（reasoning_content）不当作正文发布。
 */
export async function chat(options: ChatOptions): Promise<ChatResult> {
  const { config } = options;
  if (!isConfigured(config)) throw new LLMError('unconfigured', '模型未配置，请用人工草稿模式。');
  // 调用前已取消就不要发请求，避免把取消当成一次成功调用。
  if (options.signal?.aborted) throw new LLMError('aborted', '本次调用已取消。');
  // P6.1：静态规则一定检查；真实请求还要 DNS 校验并钉住已验证 IP。
  // 注入 fetch 的测试不打真实网络，可跳过 DNS，但静态规则与重定向检查仍然生效。
  const checked = checkStaticEndpoint(config.baseUrl, { env: process.env });
  if (!checked.ok) throw new LLMError('config', checked.reason);
  let fetchImpl: typeof fetch;
  if (options.fetchImpl) {
    fetchImpl = options.fetchImpl;
  } else {
    const safe = await resolveSafeEndpoint(config.baseUrl, { env: process.env });
    if (!safe.ok || !safe.pinnedIp) {
      throw new LLMError('config', safe.reason || '模型地址未通过安全检查');
    }
    const pinned = safe.pinnedIp;
    fetchImpl = (input: RequestInfo | URL, init?: RequestInit) =>
      pinnedFetch(typeof input === 'string' ? input : String(input), init ?? {}, pinned);
  }
  const endpoint = checked.endpoint;
  const controller = new AbortController();
  const timeout = options.timeoutMs ?? 30000;
  const timer = setTimeout(() => controller.abort(), timeout);
  const relayAbort = () => controller.abort();
  options.signal?.addEventListener('abort', relayAbort);

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: options.messages,
        temperature: config.temperature,
        max_tokens: config.maxTokens,
        stream: false,
      }),
      signal: controller.signal,
      // 禁跟随跳转：一个看似公网的端点不能把密钥带到内网地址。
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      throw new LLMError('config', '模型地址发生跳转，已拒绝（禁止跟随重定向）');
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw friendly(res.status, body);
    }
    const json = (await res.json()) as Record<string, unknown>;
    const choices = json.choices as Array<Record<string, unknown>> | undefined;
    const first = choices?.[0];
    const message = (first?.message ?? {}) as Record<string, unknown>;
    // 超时/取消后即使 fetch 碰巧返回，也不当成成功结果发出去。
    if (controller.signal.aborted) throw new LLMError('aborted', '本次调用已超时或取消。');
    const text = contentOf(message.content).trim();
    if (!text) throw new LLMError('empty', '模型没有返回正文，请用人工草稿模式。');
    const u = json.usage as Record<string, number> | undefined;
    return {
      text,
      usage: u
        ? {
            promptTokens: u.prompt_tokens ?? 0,
            completionTokens: u.completion_tokens ?? 0,
            totalTokens: u.total_tokens ?? 0,
          }
        : undefined,
    };
  } catch (err) {
    if (err instanceof LLMError) throw err;
    if (options.signal?.aborted || controller.signal.aborted) {
      throw new LLMError('aborted', '本次调用已取消。');
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new LLMError('network', `无法连接模型服务：${message}`);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', relayAbort);
  }
}

/** 是否可重试的临时故障：限流/服务端错误/网络；鉴权和空结果重试无意义。 */
export function isRetryable(kind: LLMErrorKind): boolean {
  return kind === 'rate' || kind === 'server' || kind === 'network';
}
