import { createHash } from 'node:crypto';

const endpoint = 'https://external-api-read.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=settled&limit=';
const byteLimit = 2 * 1024 * 1024;

export const isTicker = value => typeof value === 'string' && /^KXBTC15M-[A-Z0-9-]{1,90}$/.test(value);
export const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isTime = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function url(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be 1..100');
  return endpoint + limit;
}

export function checkOutcome(row) {
  if (!row || !isTicker(row.ticker) || row.status !== 'finalized' ||
      !['yes', 'no'].includes(row.result) || !isDigest(row.sha256) ||
      typeof row.url !== 'string' || !row.url.startsWith(endpoint) ||
      url(Number(row.url.slice(endpoint.length))) !== row.url ||
      ![row.closeMs, row.settledMs, row.receivedMs].every(isTime) ||
      row.closeMs > row.settledMs || row.settledMs > row.receivedMs) {
    throw new Error('invalid official outcome');
  }
}

function timestamp(value) {
  return typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}

// One public page. No authentication, cookies, redirects, pagination or user-supplied hosts.
export async function collectOutcomes(limit = 25) {
  const source = url(limit);
  const response = await fetch(source, {
    method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok || !response.body) throw new Error(`Kalshi HTTP ${response.status}`);
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > byteLimit) throw new Error('oversized Kalshi response');
    chunks.push(chunk);
  }
  const receivedMs = Date.now();
  const bytes = Buffer.concat(chunks);
  const digest = sha256(bytes);
  const { markets } = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(markets) || markets.length > limit) throw new Error('invalid Kalshi page');
  const outcomes = [];
  const seen = new Set();
  for (const market of markets) {
    if (market.status !== 'finalized' || market.market_type !== 'binary' ||
        !['yes', 'no'].includes(market.result)) continue;
    const row = {
      ticker: market.ticker, status: market.status, result: market.result,
      closeMs: timestamp(market.close_time), settledMs: timestamp(market.settlement_ts),
      receivedMs, sha256: digest, url: source,
    };
    checkOutcome(row);
    if (seen.has(row.ticker)) throw new Error('duplicate official outcome');
    seen.add(row.ticker);
    outcomes.push(row);
  }
  if (!outcomes.length) throw new Error('no finalized binary outcomes returned');
  return { outcomes, skipped: markets.length - outcomes.length };
}
