import { normalCdf } from "../../warren-value/v3/model";
import type { Intelligence } from "./market";

const clip = (p: number) => Math.min(0.999999, Math.max(0.000001, p));
const tilt = (base: number, delta: number) => clip(base + Math.max(-0.08, Math.min(0.08, delta)));

/** Independently scored research candidates. None of these replace the
 * settlement baseline until chronological out-of-sample evidence supports it. */
export function candidates(m: Intelligence) {
  const z = m.normalizedDistance;
  const vol = clip(normalCdf(z / Math.max(1, m.shortSigma / Math.max(m.sigma, 1e-9))));
  const horizon = Math.max(1, m.remainingMs / 1000);
  const drift = m.momentum * Math.min(horizon, 30) / Math.max(m.std, 1e-9);
  const revert = -m.meanReversionGap / Math.max(m.std, 1e-9);
  const book = (m.micropriceMicros - 500_000) / 1_000_000 + m.imbalance * 0.05;
  const discovery = m.basis === null ? m.yesProbability : clip(normalCdf(z + m.basis / Math.max(m.std, 1e-9)));
  const window = m.observedSamples > 0
    ? clip(normalCdf((m.forecastUsd - m.requiredRemainingAverageUsd) / Math.max(m.std, 1e-9)))
    : m.yesProbability;
  const models = {
    A_SETTLEMENT: m.yesProbability,
    B_VOLATILITY: vol,
    C_MOMENTUM: tilt(m.yesProbability, drift * 0.15),
    D_MEAN_REVERSION: tilt(m.yesProbability, revert * 0.1),
    E_BOOK: tilt(m.yesProbability, book),
    F_DISCOVERY: discovery,
    G_SETTLEMENT_WINDOW: m.observedSamples > 0 ? window : m.yesProbability,
    // Public Kalshi bots motivate this three-minute directional feature.
    // Keep it research-only until genuine chronological validation succeeds.
    H_MOMENTUM_3M: tilt(m.yesProbability, 0.04 * Math.tanh(m.threeMinuteMoveUsd / Math.max(m.std, 1e-9))),
  };
  return {
    baseline: "A_SETTLEMENT" as const,
    adopted: "A_SETTLEMENT" as const,
    ensemble: null,
    adoption: "BASELINE_ONLY_UNTIL_OUT_OF_SAMPLE_GAIN" as const,
    models,
  };
}

export function adoptEnsemble(scores: Record<string, { markets: number; brier: number }>) {
  const baseline = scores.A_SETTLEMENT;
  if (!baseline || baseline.markets < 200) return { adopted: "A_SETTLEMENT", reason: "INSUFFICIENT_MARKETS" };
  const better = Object.entries(scores).filter(([id, s]) =>
    id !== "A_SETTLEMENT" && s.markets >= 200 && s.brier + 0.001 < baseline.brier);
  return better.length
    ? { adopted: "A_SETTLEMENT", reason: "CANDIDATE_GAIN_REQUIRES_SEPARATE_REVIEW", candidates: better.map(([id]) => id) }
    : { adopted: "A_SETTLEMENT", reason: "NO_OUT_OF_SAMPLE_GAIN" };
}
