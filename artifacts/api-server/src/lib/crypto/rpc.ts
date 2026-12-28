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

// Block ranges and wallet addresses create new keys over time. Expiring a
// single matching key leaves earlier ranges reachable for the whole process.
const MAX_ENTRIES = 128;
const MAX_KEY_BYTES = 4096;
const MAX_VALUE_BYTES = 64 * 1024;

function pruneExpired(now: number): void {
  for (const [key, item] of cache) {
    if (item.expires <= now) cache.delete(key);
  }
}

function cacheableValue(value: unknown): boolean {
  // Bound optional retention without altering or truncating a provider reply.
  try {
    const encoded = typeof value === 'string' ? value : JSON.stringify(value);
    return encoded !== undefined && Buffer.byteLength(encoded) <= MAX_VALUE_BYTES;
  } catch {
    return false;
  }
}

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
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) {
      // A failed response may still own a streaming body on the pooled socket.
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`rpc_http_${response.status}`);
    }
    const body = await response.json() as { result?: T; error?: { message?: string } };
    if (body.error || body.result === undefined) throw new Error(body.error?.message ?? 'rpc_empty');
    return { ok: true, value: body.result, source: url, observedAt: now, stale: false };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'rpc_failed', source: url, observedAt: now, stale: true };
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
  const maxAge = opts?.maxAgeMs ?? 4000;
  pruneExpired(now);
  // Log windows move every cycle. Return the full result to the consumer,
  // but never keep an entire block range in the process-wide cache.
  const key = method === 'eth_getLogs' ? '' : `${chainId}:${method}:${JSON.stringify(params)}`;
  const eligible = key !== '' && Buffer.byteLength(key) <= MAX_KEY_BYTES
    && Number.isFinite(now) && Number.isFinite(maxAge) && maxAge > 0;
  const cached = eligible ? cache.get(key) : undefined;
  if (cached && cached.expires > now && cached.result.observedAt <= now
      && now - cached.result.observedAt < maxAge) return cached.result as RpcResult<T>;
  let last: RpcResult<T> | undefined;
  for (const url of rpcUrlsFor(chainId)) {
    const result = await jsonRpcOnce<T>(url, method, params, opts);
    if (result.ok) {
      const existing = cache.get(key);
      if (eligible && (!existing || existing.result.observedAt <= result.observedAt)
          && cacheableValue(result.value)) {
        cache.delete(key);
        if (cache.size >= MAX_ENTRIES) {
          const oldest = cache.keys().next();
          if (!oldest.done) cache.delete(oldest.value);
        }
        cache.set(key, { expires: now + maxAge, result });
      }
      return result;
    }
    last = result;
  }
  return last ?? { ok: false, error: 'rpc_unavailable', source: rpcUrlsFor(chainId)[0] ?? '', observedAt: now, stale: true };
}

export function resetRpcCache(): void {
  cache.clear();
}
