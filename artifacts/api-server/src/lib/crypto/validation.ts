/** Chronological walk-forward evaluation. Modeled results stay separate from
 * blockchain-confirmed production records. Passing software tests is not
 * evidence of profitability. */

export interface WalkForwardReport {
  samples: number;
  trades: number;
  netExpectancyMicros: string;
  winRateBps: number;
  maxDrawdownBps: number;
  turnover: number;
  buyAndHoldMicros: string;
  noTradeMicros: '0';
  lookaheadPrevented: true;
  profitabilityClaimed: false;
}

export function walkForwardMomentum(prices: bigint[], feeBps = 15): WalkForwardReport {
  if (prices.length < 12 || prices.some((price) => price <= 0n) || !Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    return { samples: prices.length, trades: 0, netExpectancyMicros: '0', winRateBps: 0, maxDrawdownBps: 0, turnover: 0, buyAndHoldMicros: '0', noTradeMicros: '0', lookaheadPrevented: true, profitabilityClaimed: false };
  }
  let equity = 1_000_000n;
  let peak = equity;
  let maxDd = 0;
  let wins = 0;
  let trades = 0;
  let pnl = 0n;
  for (let i = 8; i < prices.length - 1; i += 1) {
    const window = prices.slice(i - 8, i);
    const first = window[0]!;
    const last = window[window.length - 1]!;
    const change = Number(((last - first) * 10_000n) / first);
    if (Math.abs(change) <= 25) continue;
    const next = prices[i + 1]!;
    const current = prices[i]!;
    const direction = change > 0 ? 1n : -1n;
    const raw = direction * ((next - current) * 10_000n) / current;
    const net = raw - BigInt(feeBps);
    trades += 1;
    pnl += net;
    if (net > 0n) wins += 1;
    equity += (equity * net) / 10_000n;
    if (equity > peak) peak = equity;
    const dd = Number(((peak - equity) * 10_000n) / peak);
    if (dd > maxDd) maxDd = dd;
  }
  const hold = prices[0] === 0n ? 0n : ((prices[prices.length - 1]! - prices[0]!) * 1_000_000n) / prices[0]!;
  return {
    samples: prices.length,
    trades,
    netExpectancyMicros: trades === 0 ? '0' : (pnl / BigInt(trades)).toString(),
    winRateBps: trades === 0 ? 0 : Math.round((wins * 10_000) / trades),
    maxDrawdownBps: maxDd,
    turnover: trades,
    buyAndHoldMicros: hold.toString(),
    noTradeMicros: '0',
    lookaheadPrevented: true,
    profitabilityClaimed: false,
  };
}
