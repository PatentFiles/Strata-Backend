import { rpcUrlsFor } from './chains';

export interface RpcResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
  source: string;
  observedAt: number;
  stale: boolean;
}

const cache = new Map<string, { expires: number; result: RpcResult<unknown> }>();

async function jsonRpcOnce<T>(url: string, method: string, params: unknown[], opts?: {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<RpcResult<T>> {
  const now = opts?.now ?? Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 8000);
  try {
    const response = await (opts?.fetchImpl ?? fetch)(url, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`rpc_http_${response.status}`);
    const body = await response.json() as { result?: T; error?: { message?: string } };
    if (body.error || body.result === undefined) throw new Error(body.error?.message ?? 'rpc_empty');
    return { ok: true, value: body.result, source: new URL(url).origin, observedAt: now, stale: false };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'rpc_failed', source: new URL(url).origin, observedAt: now, stale: true };
  } finally {
    clearTimeout(timer);
  }
}

export async function jsonRpc<T>(chainId: number, method: string, params: unknown[], opts?: {
  timeoutMs?: number;
  maxAgeMs?: number;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<RpcResult<T>> {
  const now = opts?.now ?? Date.now();
  const key = `${chainId}:${method}:${JSON.stringify(params)}`;
  const cached = cache.get(key);
  if (cached && cached.expires > now && now >= cached.result.observedAt && now - cached.result.observedAt < (opts?.maxAgeMs ?? 4000)) return cached.result as RpcResult<T>;
  let last: RpcResult<T> | undefined;
  for (const url of rpcUrlsFor(chainId)) {
    const result = await jsonRpcOnce<T>(url, method, params, opts);
    if (result.ok) {
      if(cache.size>=1024)cache.delete(cache.keys().next().value!);
      if((opts?.maxAgeMs??4000)>0)cache.set(key, { expires: now + (opts?.maxAgeMs ?? 4000), result });
      return result;
    }
    last = result;
  }
  return last ?? { ok: false, error: 'rpc_unavailable', source: 'unavailable', observedAt: now, stale: true };
}

export function resetRpcCache(): void {
  cache.clear();
}
