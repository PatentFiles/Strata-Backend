import { reversalEdge, EXTREME_REVERSAL as reversal } from '../../artifacts/api-server/src/lib/strike/v5/extremeReversal.ts';
// No network, account state, clock, or future prices allowed in this module.
// All monetary amounts are integer microdollars. A return value is research only.
export const ONE = 1_000_000;
export const SIDES = ['YES', 'NO'];
export const BANDS = Object.freeze({
  Core: [350000, 650000], Momentum: [50000, 350000], Reversal: [reversal.minAsk, reversal.maxAskExclusive],
});
export const strategies = [...Object.keys(BANDS), '4.1.1', '4.6.0', '4.6.0-fractional'];
const ioc = { fillPpm: 900000, queueHaircutPpm: 0, adverseMicros: 1000,
  latencyMicros: 1000, cancellationRiskMicros: 0 };
const friction = { IOC: ioc, POST_ONLY_GTC: {...ioc, fillPpm: 0} };
export const costs = {
  fees: { takerRatePpm: 70000, makerRatePpm: 0, settlementFeeMicrosPerHundredth: '0', precision: 'DIRECT_0_0001' },
  friction: { YES: friction, NO: friction },
};
export const sidePrice = (q, side) => q[side === 'YES' ? 0 : 1];
export const bid = (q, side) => ONE - q[side === 'YES' ? 1 : 0];
const mid = (q, side) => (sidePrice(q, side) + bid(q, side)) / 2;
export const charge = (api, action, px, n) => api.fillCash(costs.fees, 'IOC', action, px, n*100);

export function frame([ms, prices, , [p, uncertainty, distance, last, continuation], volume, depth], end, capacity) {
  const level = (px, size) => [{priceMicros: ONE - px, quantityHundredths: Math.min(capacity*100, size ?? capacity*100)}];
  return { ms, distance, prices, volume, remainingMs: end - ms, uncertainty, yesProbability: p,
    noProbability: 1-p, lastTickYesDelta: last, continuationYesDelta: continuation,
    book: {yesBids: level(prices[1], depth?.[1]), noBids: level(prices[0], depth?.[0])} };
}

export function budget(api, px, limit, depth) {
  // Same worst-case fee fragmentation and complete exit reserve as production.
  const reserve = Number(api.cashReservation(costs.fees, 'IOC', px, 100).allInMicros);
  return Math.min(Math.floor(limit/reserve), Math.floor(depth/100));
}

// At a common price and size, ten winning settlements must earn at least
// twice the cost of two total losses. This is a payout check only. The
// replay separately compares actual heterogeneous twelve-trade windows.
export function payoutPass(debit) {
  return Number.isSafeInteger(debit) && debit > 0 && 10*(ONE-debit) >= 4*debit;
}

export function decide(name, engines, window, funds) {
  const m = window.at(-1);
  if (!m || m.remainingMs <= 20000) return null;
  const [y, n] = m.prices;
  if (!(y > 0 && y < ONE && n > 0 && n < ONE && y+n > ONE)) return null;
  if (!Object.hasOwn(BANDS, name)) {
    if (!strategies.includes(name)) throw Error('unrecognized baseline');
    const api = engines[name === '4.1.1' ? name : '4.6.0'];
    const side = m.yesProbability >= .5 ? 'YES' : 'NO';
    if (Math.max(m.yesProbability, m.noProbability) < .67) return null;
    const risk = { held: null, previousSale: null, stop: false, exchangeRemaining: 10000,
      sizing: name === '4.6.0' ? 'SAVED_ALLOCATION' : undefined };
    const selected = api.entries(m, costs, risk, funds, side).best;
    return selected && { side, px: selected.priceMicros, size: selected.quantity };
  }

  const prior = window.at(-2), older = window.at(-3);
  const [low, high] = BANDS[name];
  const api = engines['4.6.0'];
  let best = null;
  for (const side of SIDES) {
    const px = sidePrice(m.prices, side);
    if (px < low || px > high || (name !== 'Core' && px === high)) continue;
    const spread = y+n-ONE;
    if (spread > (name === 'Reversal' ? 5000 : 20000)) continue;
    const depth = (side === 'YES' ? m.book.noBids : m.book.yesBids)[0].quantityHundredths;
    const size = budget(api, px, Number(funds.limit), depth);
    if (!size) continue;
    const debit = Number(charge(api, 'BUY', px, 1).cashMicros);
    if (!payoutPass(debit)) continue;
    const prob = side === 'YES' ? m.yesProbability : m.noProbability;
    const net = Math.floor((prob - .25*m.uncertainty)*ONE) - debit - 4500;
    const sign = side === 'YES' ? 1 : -1;
    if (name === 'Core') {
      if (net < 40000) continue;
    } else {
      if (!prior || !older) continue;
      const change = (m.distance - prior.distance) * sign;
      const previous = (prior.distance - older.distance) * sign;
      const lift = mid(m.prices, side) - mid(prior.prices, side);
      // Require corroboration from the underlying and the contract quote.
      if (name === 'Momentum') {
        if (change <= Math.max(0, previous) || lift < 10000 || net < 15000) continue;
      } else {
        if (reversalEdge(window, side, debit) === null) continue;
      }
    }
    if (!best || net > best.net) best = {side, px, size, net};
  }
  return best;
}
