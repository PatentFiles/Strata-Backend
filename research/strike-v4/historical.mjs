const BASE = 'https://external-api-read.kalshi.com/trade-api/v2';

async function read(url) {
  const response = await fetch(url, { method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`http_${response.status}`);
  return response.json();
}

/** Public historical availability only. Never invent books, fills or BRTI. */
export async function survey(ticker) {
  const cutoff = await read(`${BASE}/historical/cutoff`);
  if (ticker && !/^KXBTC15M-[A-Z0-9-]+$/.test(ticker)) throw new Error('invalid_ticker');
  let market = null, candles = null;
  if (ticker) {
    let archived = false;
    try { market = await read(BASE + '/markets/' + ticker); }
    catch (e) {
      if (e.message !== 'http_404') throw e;
      market = await read(BASE + '/historical/markets/' + ticker);
      archived = true;
    }
    const m = market.market;
    const start = Date.parse(m.open_time) / 1000, end = Date.parse(m.close_time) / 1000;
    if (m.ticker !== ticker || !Number.isInteger(start) || end - start !== 900)
      throw new Error('invalid_market');
    const path = archived ? '/historical' : '/series/KXBTC15M';
    candles = await read(BASE + path + '/markets/' + ticker +
      '/candlesticks?period_interval=1&start_ts=' + start + '&end_ts=' + end);
    if (candles.ticker !== ticker || !Array.isArray(candles.candlesticks)) throw new Error('invalid_candles');
  }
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
