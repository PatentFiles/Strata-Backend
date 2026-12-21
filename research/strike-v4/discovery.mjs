import { bookTime, quoteBook } from './bookQuotes.mjs';

const LAGS_MS = [-5_000, -2_000, -1_000, 0, 1_000, 2_000, 5_000];
const CADENCE_LAGS_MS = [-10_000, -5_000, 0, 5_000, 10_000];

function bucket(rows, timeKey, priceKey) {
  const map = new Map();
  for (const row of rows ?? []) {
    const at = row?.[timeKey];
    const price = Number(row?.[priceKey]);
    if (!Number.isFinite(at) || !Number.isFinite(price) || price <= 0) continue;
    map.set(Math.floor(at / 1_000) * 1_000, price);
  }
  return map;
}

function cadenceBucket(rows, timeKey, priceKey, stepMs) {
  const map = new Map();
  for (const row of rows ?? []) {
    const at = row?.[timeKey];
    const price = Number(row?.[priceKey]);
    if (!Number.isFinite(at) || !Number.isFinite(price)) continue;
    map.set(Math.floor(at / stepMs) * stepMs, price);
  }
  return map;
}

function returns(series, stepMs = 1_000, log = true) {
  const times = [...series.keys()].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] !== stepMs) continue;
    const prev = series.get(times[i - 1]);
    const next = series.get(times[i]);
    if (log) {
      if (!(prev > 0) || !(next > 0)) continue;
      out.push({ at: times[i], value: Math.log(next / prev) });
    } else if (Number.isFinite(prev) && Number.isFinite(next)) {
      out.push({ at: times[i], value: next - prev });
    }
  }
  return out;
}

function correlate(left, right, lagMs) {
  const rightByTime = new Map(right.map(row => [row.at, row.value]));
  const pairs = [];
  for (const row of left) {
    const other = rightByTime.get(row.at + lagMs);
    if (Number.isFinite(other)) pairs.push([row.value, other]);
  }
  if (pairs.length < 30) return { pairs: pairs.length, correlation: null };
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const lx = mean(pairs.map(row => row[0]));
  const ly = mean(pairs.map(row => row[1]));
  let num = 0, dx = 0, dy = 0;
  for (const [x, y] of pairs) {
    num += (x - lx) * (y - ly);
    dx += (x - lx) ** 2;
    dy += (y - ly) ** 2;
  }
  const denom = Math.sqrt(dx * dy);
  return { pairs: pairs.length, correlation: denom > 0 ? num / denom : null };
}

function lagSet(left, right, lags) {
  return Object.fromEntries(lags.map(lag => [String(lag), correlate(left, right, lag)]));
}

function strongest(lags) {
  const ranked = Object.entries(lags)
    .filter(([, row]) => Number.isFinite(row.correlation))
    .sort((a, b) => Math.abs(b[1].correlation) - Math.abs(a[1].correlation));
  return {
    strongestLagMs: ranked[0] ? Number(ranked[0][0]) : null,
    strongestCorrelation: ranked[0]?.[1].correlation ?? null,
  };
}

function freshness(rows) {
  const delays = (rows ?? [])
    .filter(row => Number.isFinite(row?.observedMs) && Number.isFinite(row?.receivedMs))
    .map(row => row.receivedMs - row.observedMs)
    .filter(value => Number.isFinite(value) && value >= 0)
    .sort((a, b) => a - b);
  if (!delays.length) return { samples: 0, medianDelayMs: null };
  return { samples: delays.length, medianDelayMs: delays[Math.floor(delays.length / 2)] };
}

/** Timestamp-aligned Coinbase vs BRTI vs Kalshi quotes. Coinbase is read-only
 * intelligence. A feature is not adopted without chronological holdout gain. */
export function discoveryReport({ brti = [], coinbase = [], books = [] } = {}) {
  const brtiSeries = bucket(brti, 'observedMs', 'priceUsd');
  const coinbaseSeries = bucket(coinbase.filter(row => !row.missing), 'observedMs', 'priceUsd');
  const brtiReturns = returns(brtiSeries);
  const coinbaseReturns = returns(coinbaseSeries);
  const lags = lagSet(coinbaseReturns, brtiReturns, LAGS_MS);
  const peak = strongest(lags);
  const kalshiQuotes = (books ?? []).map(book => {
    const quotes = quoteBook(book);
    const at = bookTime(book);
    return quotes.marketImplied == null || !Number.isFinite(at)
      ? null
      : { observedMs: at, implied: quotes.marketImplied, receivedMs: book.receivedMs ?? at };
  }).filter(Boolean);
  const coinbase5 = cadenceBucket(coinbase.filter(row => !row.missing), 'observedMs', 'priceUsd', 5_000);
  const brti5 = cadenceBucket(brti, 'observedMs', 'priceUsd', 5_000);
  const kalshi5 = cadenceBucket(kalshiQuotes, 'observedMs', 'implied', 5_000);
  const coinbaseBrti5 = lagSet(returns(coinbase5, 5_000), returns(brti5, 5_000), CADENCE_LAGS_MS);
  const coinbaseKalshi = lagSet(returns(coinbase5, 5_000), returns(kalshi5, 5_000, false), CADENCE_LAGS_MS);
  const brtiKalshi = lagSet(returns(brti5, 5_000), returns(kalshi5, 5_000, false), CADENCE_LAGS_MS);
  return {
    venue: 'COINBASE_BTC_USD',
    role: 'READ_ONLY_MARKET_INTELLIGENCE',
    adopted: false,
    reason: 'NO_CHRONOLOGICAL_HOLDOUT_GAIN',
    alignedBrtiSeconds: brtiSeries.size,
    alignedCoinbaseSeconds: coinbaseSeries.size,
    coinbaseReturnSamples: coinbaseReturns.length,
    brtiReturnSamples: brtiReturns.length,
    lags,
    ...peak,
    coinbaseFreshness: freshness(coinbase.filter(row => !row.missing)),
    kalshiQuoteFreshness: freshness(kalshiQuotes),
    kalshiCadenceMs: 5_000,
    kalshiQuotes: kalshiQuotes.length,
    coinbaseVsBrtiCadence: { lags: coinbaseBrti5, ...strongest(coinbaseBrti5), cadenceMs: 5_000 },
    coinbaseVsKalshi: { lags: coinbaseKalshi, ...strongest(coinbaseKalshi) },
    brtiVsKalshi: { lags: brtiKalshi, ...strongest(brtiKalshi) },
    note: 'Positive lag means the left series is compared with a later right series. Coinbase and Kalshi are sampled on the recorder cadence, so 1-second Coinbase returns are usually unavailable. Correlations are descriptive and are not a trading signal.',
  };
}
