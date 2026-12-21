const LAGS_MS = [-5_000, -2_000, -1_000, 0, 1_000, 2_000, 5_000];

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

function returns(series) {
  const times = [...series.keys()].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < times.length; i++) {
    if (times[i] - times[i - 1] !== 1_000) continue;
    const prev = series.get(times[i - 1]);
    const next = series.get(times[i]);
    if (!(prev > 0) || !(next > 0)) continue;
    out.push({ at: times[i], value: Math.log(next / prev) });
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

/** Timestamp-aligned Coinbase vs BRTI lead-lag. Coinbase is read-only
 * intelligence. A feature is not adopted without chronological holdout gain. */
export function discoveryReport({ brti = [], coinbase = [] } = {}) {
  const brtiSeries = bucket(brti, 'observedMs', 'priceUsd');
  const coinbaseSeries = bucket(coinbase.filter(row => !row.missing), 'observedMs', 'priceUsd');
  const brtiReturns = returns(brtiSeries);
  const coinbaseReturns = returns(coinbaseSeries);
  const lags = Object.fromEntries(LAGS_MS.map(lag => {
    const scored = correlate(coinbaseReturns, brtiReturns, lag);
    return [String(lag), scored];
  }));
  const ranked = Object.entries(lags)
    .filter(([, row]) => Number.isFinite(row.correlation))
    .sort((a, b) => Math.abs(b[1].correlation) - Math.abs(a[1].correlation));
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
    strongestLagMs: ranked[0] ? Number(ranked[0][0]) : null,
    strongestCorrelation: ranked[0]?.[1].correlation ?? null,
    note: 'Positive lag means Coinbase returns are compared with later BRTI returns. Correlations are descriptive and are not a trading signal.',
  };
}
