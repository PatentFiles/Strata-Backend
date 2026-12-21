import { parseUint } from './amounts';
import { activatedChains } from './chains';
import { jsonRpc } from './rpc';

export interface PriceObservation {
  asset: string;
  chainId: number | null;
  priceUsdMicros: bigint | null;
  source: string;
  observedAt: number;
  stale: boolean;
  executable: boolean;
}

export interface GasObservation {
  chainId: number;
  baseFeeWei: bigint | null;
  priorityFeeWei: bigint | null;
  observedAt: number;
  stale: boolean;
  source: string;
}

export interface IntelligenceSnapshot {
  observedAt: number;
  prices: PriceObservation[];
  gas: GasObservation[];
  health: 'ok' | 'degraded' | 'unavailable';
  missing: string[];
}

const STALE_MS = 30_000;
let latest: IntelligenceSnapshot | null = null;

function usdMicros(amount: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 1_000_000n + BigInt((fraction + '000000').slice(0, 6));
}

async function coinbaseSpot(pair: string, fetchImpl: typeof fetch, now: number): Promise<PriceObservation> {
  try {
    const response = await fetchImpl(`https://api.coinbase.com/v2/prices/${pair}/spot`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('coinbase_unavailable');
    const body = await response.json() as { data?: { amount?: string } };
    const micros = body.data?.amount ? usdMicros(body.data.amount) : null;
    return { asset: pair, chainId: null, priceUsdMicros: micros, source: 'coinbase-public-spot', observedAt: now, stale: micros === null, executable: false };
  } catch {
    return { asset: pair, chainId: null, priceUsdMicros: null, source: 'coinbase-public-spot', observedAt: now, stale: true, executable: false };
  }
}

async function gasFor(chainId: number, now: number): Promise<GasObservation> {
  const block = await jsonRpc<{ baseFeePerGas?: string }>(chainId, 'eth_getBlockByNumber', ['latest', false], { now, maxAgeMs: 4000 });
  const priority = await jsonRpc<string>(chainId, 'eth_maxPriorityFeePerGas', [], { now, maxAgeMs: 4000 });
  const base = block.ok && block.value?.baseFeePerGas ? parseUint(block.value.baseFeePerGas) : null;
  const tip = priority.ok && priority.value ? parseUint(priority.value) : null;
  return {
    chainId,
    baseFeeWei: base,
    priorityFeeWei: tip,
    observedAt: now,
    stale: base === null,
    source: block.source,
  };
}

export async function collectIntelligence(opts?: { fetchImpl?: typeof fetch; now?: number }): Promise<IntelligenceSnapshot> {
  const now = opts?.now ?? Date.now();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const prices = await Promise.all([
    coinbaseSpot('ETH-USD', fetchImpl, now),
    coinbaseSpot('BTC-USD', fetchImpl, now),
    coinbaseSpot('USDC-USD', fetchImpl, now),
  ]);
  const gas = await Promise.all(activatedChains().map((chain) => gasFor(chain.chainId, now)));
  const missing = [
    ...prices.filter((row) => row.priceUsdMicros === null).map((row) => row.asset),
    ...gas.filter((row) => row.baseFeeWei === null).map((row) => `gas:${row.chainId}`),
  ];
  latest = {
    observedAt: now,
    prices,
    gas,
    health: missing.length === 0 ? 'ok' : missing.length < 4 ? 'degraded' : 'unavailable',
    missing,
  };
  return latest;
}

export function currentIntelligence(now = Date.now()): IntelligenceSnapshot {
  if (!latest) {
    return { observedAt: 0, prices: [], gas: [], health: 'unavailable', missing: ['not_collected'] };
  }
  const stale = now - latest.observedAt > STALE_MS;
  return stale ? { ...latest, health: 'degraded', prices: latest.prices.map((row) => ({ ...row, stale: true, executable: false })) } : latest;
}

export function replaceIntelligence(snapshot: IntelligenceSnapshot): void {
  latest = snapshot;
}

export function executablePrice(observation: PriceObservation, now = Date.now()): boolean {
  return observation.executable && !observation.stale && observation.priceUsdMicros !== null && now - observation.observedAt <= STALE_MS;
}
