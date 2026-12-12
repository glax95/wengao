/**
 * 前端读接口的统一兜底：接口可能在多种情况下返回 HTML（部署后旧 chunk、404 页面、
 * 网关错误页），直接 res.json() 会抛 SyntaxError，被 Next 当作客户端异常整页崩掉。
 *
 * 这里只在「响应可能不是 JSON」时安全降级：解析失败返回 null，由调用方展示人话提示，
 * 不吞掉真正的网络错误，也不伪造数据。
 */
export type SafeJsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; reason: 'network' | 'not-json' | 'http' };

/** 安全解析 JSON 响应；非 2xx 或非 JSON 一律转为可展示的失败结果。 */
export async function readJsonSafe<T>(res: Response): Promise<SafeJsonResult<T>> {
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    return { ok: false, status: res.status, reason: contentType.includes('application/json') ? 'http' : 'http' };
  }
  if (!contentType.includes('application/json')) {
    return { ok: false, status: res.status, reason: 'not-json' };
  }
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: res.status, reason: 'not-json' };
  }
}

/** 把失败结果转成给作者看的一句话，不暴露堆栈与内部细节。 */
export function describeFailure(result: Extract<SafeJsonResult<unknown>, { ok: false }>): string {
  if (result.reason === 'network') return '网络中断，请稍后重试';
  if (result.reason === 'not-json') return '接口返回异常（可能服务刚更新），请刷新页面后重试';
  return `接口返回 ${result.status}，请刷新后重试`;
}
