const KALSHI = 'https://external-api.kalshi.com/trade-api/v2';

/** Retry public finalized results for recorded markets. Never invents a result. */
export async function recoverSettlements(tickers, fetchImpl = fetch) {
  const recovered = [];
  for (const ticker of tickers) {
    if (typeof ticker !== 'string' || !/^KXBTC15M-/.test(ticker)) continue;
    try {
      const response = await fetchImpl(`${KALSHI}/markets/${encodeURIComponent(ticker)}`, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(4_000),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) continue;
      const body = await response.json();
      const market = body.market ?? body;
      if (market?.ticker === ticker && (market.result === 'yes' || market.result === 'no')) {
        recovered.push({
          ticker, result: market.result, closeTime: market.close_time ?? null,
          floorStrike: market.floor_strike ?? null, expirationValue: market.expiration_value ?? null,
        });
      }
    } catch { /* missing result stays missing */ }
  }
  return recovered;
}
