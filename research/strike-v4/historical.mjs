const BASE = 'https://external-api.kalshi.com/trade-api/v2';

async function read(url) {
  const response = await fetch(url, { method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response.json();
}

/** Public historical availability only. Never invent books, fills or BRTI. */
export async function survey(ticker) {
  const cutoff = await read(`${BASE}/historical/cutoff`);
  const market = ticker ? await read(`${BASE}/markets/${encodeURIComponent(ticker)}`).catch(() => null) : null;
  const candles = ticker ? await read(`${BASE}/series/KXBTC15M/markets/${encodeURIComponent(ticker)}/candlesticks?period_interval=1&start_ts=${Math.floor(Date.now() / 1000) - 900}&end_ts=${Math.floor(Date.now() / 1000)}`).catch(() => null) : null;
  return {
    cutoff,
    market: market?.market ? { ticker: market.market.ticker, status: market.market.status, result: market.market.result ?? null } : null,
    candlesticks: Array.isArray(candles?.candlesticks) ? candles.candlesticks.length : 0,
    orderBookHistory: 'UNAVAILABLE',
    brtiHistory: 'UNAVAILABLE_WITHOUT_LICENSED_ARCHIVE',
    executableValidation: false,
    note: 'Candles and trades are not a substitute for contemporaneous executable depth.',
  };
}

if (process.argv[1]?.endsWith('historical.mjs')) {
  process.stdout.write(`${JSON.stringify(await survey(process.argv[2]))}\n`);
}
