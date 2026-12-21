import { rpcUrlFor } from './chains';

export interface RpcResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
  source: string;
  observedAt: number;
  stale: boolean;
}

const cache = new Map<string, { expires: number; result: RpcResult<unknown> }>();

export async function jsonRpc<T>(chainId: number, method: string, params: unknown[], opts?: {
  timeoutMs?: number;
  maxAgeMs?: number;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<RpcResult<T>> {
  const url = rpcUrlFor(chainId);
  const now = opts?.now ?? Date.now();
  const key = `${chainId}:${method}:${JSON.stringify(params)}`;
  const cached = cache.get(key);
  if (cached && cached.expires > now) return cached.result as RpcResult<T>;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 8000);
  try {
    const response = await (opts?.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`rpc_http_${response.status}`);
    const body = await response.json() as { result?: T; error?: { message?: string } };
    if (body.error || body.result === undefined) throw new Error(body.error?.message ?? 'rpc_empty');
    const result: RpcResult<T> = { ok: true, value: body.result, source: url, observedAt: now, stale: false };
    cache.set(key, { expires: now + (opts?.maxAgeMs ?? 4000), result });
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'rpc_failed', source: url, observedAt: now, stale: true };
  } finally {
    clearTimeout(timer);
  }
}

export function resetRpcCache(): void {
  cache.clear();
}
