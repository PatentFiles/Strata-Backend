/** Fixed remaining-time horizons. A decision scores a horizon only when its
 * remaining time is inside that horizon's tolerance. Adjacent horizons are
 * never substituted. Missing evidence stays missing. */
export const HORIZONS = Object.freeze([
  { id: '15m', remainingMs: 900_000, toleranceMs: 20_000 },
  { id: '10m', remainingMs: 600_000, toleranceMs: 15_000 },
  { id: '5m', remainingMs: 300_000, toleranceMs: 12_000 },
  { id: '3m', remainingMs: 180_000, toleranceMs: 10_000 },
  { id: '2m', remainingMs: 120_000, toleranceMs: 10_000 },
  { id: '60s', remainingMs: 60_000, toleranceMs: 8_000 },
  { id: '30s', remainingMs: 30_000, toleranceMs: 6_000 },
  { id: '15s', remainingMs: 15_000, toleranceMs: 5_000 },
]);

export function remainingOf(decision, closeMs) {
  if (Number.isFinite(decision?.remainingMs)) return decision.remainingMs;
  if (Number.isFinite(closeMs) && Number.isFinite(decision?.observedMs)) return closeMs - decision.observedMs;
  return null;
}

export function selectHorizon(decisions, closeMs, horizon) {
  const target = horizon.remainingMs;
  const tolerance = horizon.toleranceMs;
  let best = null;
  let bestDelta = Infinity;
  for (const decision of decisions ?? []) {
    if (!decision || decision.missing || !Number.isFinite(decision.yesProbability)) continue;
    if (!Number.isFinite(decision.observedMs) || decision.observedMs >= closeMs) continue;
    const remaining = remainingOf(decision, closeMs);
    if (!Number.isFinite(remaining)) continue;
    const delta = Math.abs(remaining - target);
    if (delta > tolerance) continue;
    if (delta < bestDelta || (delta === bestDelta && (best == null || decision.observedMs < best.observedMs))) {
      best = decision;
      bestDelta = delta;
    }
  }
  if (!best) {
    return {
      id: horizon.id,
      status: 'MISSING',
      reason: 'NO_OBSERVATION_IN_TOLERANCE',
      targetRemainingMs: target,
      toleranceMs: tolerance,
      observedMs: null,
      actualRemainingMs: null,
      p: null,
    };
  }
  return {
    id: horizon.id,
    status: 'SCORED',
    reason: null,
    targetRemainingMs: target,
    toleranceMs: tolerance,
    observedMs: best.observedMs,
    actualRemainingMs: remainingOf(best, closeMs),
    p: best.yesProbability,
    marketImplied: Number.isFinite(best.marketImplied) ? best.marketImplied : null,
    yesAsk: Number.isFinite(best.yesAsk) ? best.yesAsk : (Number.isFinite(best.yesAskMicros) ? best.yesAskMicros / 1_000_000 : null),
    noAsk: Number.isFinite(best.noAsk) ? best.noAsk : (Number.isFinite(best.noAskMicros) ? best.noAskMicros / 1_000_000 : null),
  };
}

export function evaluateHorizons(decisions, closeMs) {
  return Object.fromEntries(HORIZONS.map(horizon => [horizon.id, selectHorizon(decisions, closeMs, horizon)]));
}
