import { createHash } from "node:crypto";
import { canonical } from "../../warren-value/v3/spec";
import { IMPLEMENTATION_SHA256 } from "../../warren-value/v3/implementation";

// Research hypotheses only. The immutable V3 digest binds the reused pure math,
// clock checks and book reconstruction, NOT a Warren policy or trading identity.
export const STRIKE = Object.freeze({
  schema: "STRIKE_CONFIG_V4",
  id: "strike-quantitative-v4",
  version: "4.7.0",
  // These are offer and BUY limit prices. Payouts and SELLs are uncapped.
  lowPrice: Object.freeze({ minMicros: 10_000, splitMicros: 100_000, maxMicros: 150_000 }),
  mathSource: IMPLEMENTATION_SHA256,
  series: "KXBTC15M",
  roundingDigits: 2,
  comparison: "greater_or_equal",
  durationMs: 900_000,
  windowMs: 60_000,
  maxBasisSkewMs: 1_000,
  maxAgeMs: 3_000,
  maxBookAgeMs: 1_000,
  minRemainingMs: 5_000,
  shortVolSeconds: 15,
  quietRatioPpm: 750_000,
  volatileRatioPpm: 1_500_000,
  missingDiscoveryPpm: 20_000,
  slippageMicros: 2_500,
  maxRiskAgeMs: 1_000,
  cooldownMs: 5_000,
  minEdgeMicros: 10_000,
  // Timing only. No carried probability, quote or order on the next cycle.
  nearEdgeBandMicros: 10_000,
  // Only shorten an idle interval. These are not prices or probabilities
  // at which the execution engine is permitted to place an order.
  payoutWatchAskMicros: 800_000,
  payoutWatchEdgeGapMicros: 20_000,
  payoutWatchProbabilityGapPpm: 20_000,
  nearEdgeWaitMs: 250,
  nearEdgeCooldownMs: 10_000,
  limitRanking: "FULL_SIZE_AT_LIMIT",
  exitBufferMicros: 5_000,
  uncertaintyFloorPpm: 30_000,
  volatilityStressPpm: 250_000,
  // Keep full round-trip custody inside the current fee-inclusive stake.
  // Use the loss budget for the maximum at-risk debit at the selected limit.
  sizeAtSelectedLimit: "DIRECT_WORST_PURCHASE_LOSS",
  // Winning probability is a research target, not an assured win frequency.
  // Stake remains a ceiling. No change to the owner's saved terms.
  sizingMode: "STAKE_CAPPED_FRACTIONAL_KELLY",
  ownerSizing: "EXPLICIT_START_SAVED_ALLOCATION",
  kellyFractionPpm: 500_000,
  exitUncertaintyPpm: 250_000,
  earlyLossExitUncertaintyPpm: 1_000_000,
  entryStress: "POSITIVE_WITHOUT_LATEST_FAVORABLE_TICK",
  continuationStress: "ADVERSE_SHORT_WINDOW_BEFORE_FIXING",
  depthTieBreak: "LIMIT_WIN_THEN_LOWER_PRICE",
  expansionRequiresHaircutTarget: true,
  reentrySpreadGuard: true,
  targetWinProbabilityPpm: 670_000,
  uncertaintyHaircutPpm: 250_000,
  maxContractsPerOrder: 10_000,
  takerRatePpm: 70_000,
  // quadratic, multiplier 1, no maker surcharge. Other fee classes refused.
  makerRatePpm: 0,
  executionAuthority: "NONE",
} as const);

export const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
export const PARAMETER_HASH = digest(STRIKE);
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`strike_${reason}`);
}
export function verifyConfig(config: unknown) {
  check(digest(config) === PARAMETER_HASH, "unreviewed_configuration");
  return STRIKE;
}
