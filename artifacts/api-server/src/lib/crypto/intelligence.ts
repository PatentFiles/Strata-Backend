import { parseUint } from './amounts';
import { activatedChains } from './chains';
import { collectExecutableQuotes, type ExecutableQuote } from './quotes';
import { jsonRpc } from './rpc';
import { collectSocialObservation } from './social';
import type { SocialObservation } from './strategies';
import { collectWhaleEvents, type WhaleObservation } from './whales';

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
  quotes: ExecutableQuote[];
  whales: WhaleObservation[];
  social: SocialObservation | null;
  history: string[];
  health: 'ok' | 'degraded' | 'unavailable';
  missing: string[];
}

const STALE_MS = 30_000;
const HISTORY_LIMIT = 64;
let latest: IntelligenceSnapshot | null = null;
const ethHistory: bigint[] = [];

export function ethPriceHistory(): bigint[] {
  return [...ethHistory];
}

function usdMicros(amount: string): bigint | null {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(amount)) return null;
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 1_000_000n + BigInt((fraction + '000000').slice(0, 6));
}

async function coinbaseSpot(pair: string, fetchImpl: typeof fetch, now: number): Promise<PriceObservation> {
  try {
    const response = await fetchImpl(`https://api.coinbase.com/v2/prices/${pair}/spot`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('coinbase_unavailable');
    }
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

let publicSweep: Promise<IntelligenceSnapshot> | undefined;
export function collectIntelligence(opts?: { fetchImpl?: typeof fetch; now?: number }): Promise<IntelligenceSnapshot> {
  // Only the default, public poll is common to the worker and cold HTTP reads.
  // Never mix injected providers or clocks with the shared poll.
  if (opts) return collectSnapshot(opts);
  if (!publicSweep) publicSweep = collectSnapshot()
    .then(() => currentIntelligence())
    .finally(() => { publicSweep = undefined; });
  return publicSweep;
}

async function collectSnapshot(opts?: { fetchImpl?: typeof fetch; now?: number }): Promise<IntelligenceSnapshot> {
  const now = opts?.now ?? Date.now();
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const prices = await Promise.all([
    coinbaseSpot('ETH-USD', fetchImpl, now),
    coinbaseSpot('BTC-USD', fetchImpl, now),
    coinbaseSpot('USDC-USD', fetchImpl, now),
  ]);
  const gas = await Promise.all(activatedChains().map((chain) => gasFor(chain.chainId, now)));
  const quotes = await collectExecutableQuotes(now);
  const whales = await collectWhaleEvents(now);
  const social = await collectSocialObservation({ fetchImpl, now });
  const eth = prices.find((row) => row.asset === 'ETH-USD' && row.priceUsdMicros !== null);
  if (eth?.priceUsdMicros) {
    ethHistory.push(eth.priceUsdMicros);
    if (ethHistory.length > HISTORY_LIMIT) ethHistory.shift();
  }
  const missing = [
    ...prices.filter((row) => row.priceUsdMicros === null).map((row) => row.asset),
    ...gas.filter((row) => row.baseFeeWei === null).map((row) => `gas:${row.chainId}`),
    ...quotes.filter((row) => !row.executable).length === quotes.length && quotes.length > 0 ? ['dex_quotes'] : [],
    ...whales.missing,
    ...social.missing,
  ];
  latest = {
    observedAt: now,
    prices,
    gas,
    quotes,
    whales: whales.events,
    social: social.observation,
    history: ethHistory.map((value) => value.toString()),
    health: missing.length === 0 ? 'ok' : missing.length < 6 ? 'degraded' : 'unavailable',
    missing,
  };
  return latest;
}

export function currentIntelligence(now = Date.now()): IntelligenceSnapshot {
  if (!latest) {
    return { observedAt: 0, prices: [], gas: [], quotes: [], whales: [], social: null, history: ethHistory.map((value) => value.toString()), health: 'unavailable', missing: ['not_collected'] };
  }
  const age = now - latest.observedAt;
  const stale = !Number.isFinite(age) || age < 0 || age > STALE_MS;
  return stale ? {
    ...latest,
    health: latest.health === 'unavailable' ? 'unavailable' : 'degraded',
    gas: latest.gas.map((row) => ({ ...row, stale: true })),
    prices: latest.prices.map((row) => ({ ...row, stale: true, executable: false })),
    quotes: latest.quotes.map((row) => ({ ...row, stale: true, executable: false })),
  } : latest;
}

export function replaceIntelligence(snapshot: IntelligenceSnapshot): void {
  latest = snapshot;
  ethHistory.length = 0;
  for (const value of snapshot.history ?? []) ethHistory.push(BigInt(value));
}

export function executablePrice(observation: PriceObservation, now = Date.now()): boolean {
  return observation.executable && !observation.stale && observation.priceUsdMicros !== null && now >= observation.observedAt && now - observation.observedAt <= STALE_MS;
}
