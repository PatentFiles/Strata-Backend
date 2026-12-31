/**
 * Price research only. This pure classifier cannot create a live intent,
 * grant account consent, alter the approved V5 release, or call a venue.
 * Numeric prices are microdollars. Callers supply a continuous same-market
 * sequence and the fee-inclusive cost for one whole contract.
 */
type Observation = Readonly<{
  ms: number;
  remainingMs: number;
  distance: number;
  prices: readonly [number, number]; // YES and NO asks
  yesProbability: number;
  noProbability: number;
  uncertainty: number;
}>;

export const EXTREME_REVERSAL = Object.freeze({
  id: 'strike-v5-extreme-reversal-1',
  minAsk: 1_000, maxAskExclusive: 50_000, maxSpread: 5_000,
  minMidpointChange: 1_000, minRemainingMs: 20_000, executionAuthority: 'NONE',
});

const unit = 1_000_000;

function valid(x: Observation) {
  const [yes,no] = x.prices;
  return Number.isSafeInteger(x.ms) && x.ms > 0 &&
    Number.isSafeInteger(x.remainingMs) && x.remainingMs > 0 && x.remainingMs <= 900_000 &&
    [yes,no].every(p => Number.isSafeInteger(p) && p > 0 && p < unit) && yes + no > unit &&
    Number.isFinite(x.distance) &&
    [x.yesProbability,x.noProbability,x.uncertainty].every(p => p >= 0 && p <= 1) &&
    Math.abs(x.yesProbability + x.noProbability - 1) < 1e-9;
}

/** Return only a diagnostic score. Never infer an execution from a quote. */
export function reversalEdge(frames: readonly Observation[], side: 'YES'|'NO', debit: number) {
  if (frames.length !== 3 || !frames.every(valid) || !Number.isSafeInteger(debit) ||
      (side !== 'YES' && side !== 'NO')) return null;
  const [old,prior,now] = frames as [Observation,Observation,Observation];
  for (const [a,b] of [[old,prior],[prior,now]] as const) {
    if (b.ms <= a.ms || b.ms-a.ms > 60_000 || a.ms+a.remainingMs !== b.ms+b.remainingMs) return null;
  }
  const sign = side === 'YES' ? 1 : -1;
  const ask = now.prices[side === 'YES' ? 0 : 1];
  const c = EXTREME_REVERSAL;
  if (ask < c.minAsk || ask >= c.maxAskExclusive || debit < ask ||
      now.remainingMs <= c.minRemainingMs || now.prices[0]+now.prices[1]-unit > c.maxSpread) return null;
  const lift = sign*((now.prices[0]-now.prices[1]) - (prior.prices[0]-prior.prices[1])) / 2;
  if ((prior.distance-old.distance)*sign >= 0 || (now.distance-prior.distance)*sign <= 0 ||
      lift < c.minMidpointChange) return null;
  const p = side === 'YES' ? now.yesProbability : now.noProbability;
  const net = Math.floor((p - 0.25 * now.uncertainty)*unit) - debit - 4_500;
  return net > 0 ? net : null;
}
