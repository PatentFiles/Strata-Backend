import { digest } from "../../warren-value/v3/spec";
import { wilson95, type CalibrationArtifact } from "./probability";
import { WARREN_V5_RULES } from "./spec";

/** A venue-verified, financially reconciled, completed MARKET (not a one-second
 * worker evaluation) is the unit of independent holdout evidence. */
export type V5ExecutedMarketOutcome = Readonly<{
  ticker: string;
  closeMs: number;
  observedAtMs: number;
  filledContracts: number;
  closedWin: boolean;
  realizedNetMicros: string;
  actualTotalFeesMicros: string;
  cashLedgerDigest: string;
  settlementReceiptDigest: string;
  source: "SIGNED_KALSHI_FILL_AND_SETTLEMENT_V1";
}>;

export type V5QualificationInput = Readonly<{
  calibration: CalibrationArtifact;
  completedTrades: readonly V5ExecutedMarketOutcome[];
  evidenceObservedAtMs: number;
}>;

export type V5QualificationResult = Readonly<{
  version: "WARREN_V5_RELEASE_QUALIFICATION_1";
  admitted: boolean;
  reason: string;
  independentMarketCount: number;
  reconciledCompletedMarkets: number;
  actualWinRate: number | null;
  lower95WinRate: number | null;
  exceeds85PercentWith95PercentConfidence: boolean;
  realizedNetMicros: string;
  actualTotalFeesMicros: string;
  evidenceDigest: string;
}>;

const money = (s: string) => /^-?(?:0|[1-9][0-9]{0,18})$/.test(s);
const hash = (s: string) => /^[a-f0-9]{64}$/.test(s);
const market = (s: string) => /^KXBTC15M-[A-Za-z0-9-]{8,80}$/.test(s);

export function assessV5ReleaseQualification(input: V5QualificationInput): V5QualificationResult {
  const rows = [...input.completedTrades].sort((a,b)=>a.closeMs-b.closeMs||a.ticker.localeCompare(b.ticker));
  const seen = new Set<string>();
  let net = 0n, fees = 0n, wins = 0;
  let evidenceValid = Number.isSafeInteger(input.evidenceObservedAtMs) &&
    input.evidenceObservedAtMs > 0;
  for (const row of rows) {
    const valid = market(row.ticker) && !seen.has(row.ticker) &&
      Number.isSafeInteger(row.closeMs) && Number.isSafeInteger(row.observedAtMs) &&
      row.observedAtMs < row.closeMs && row.closeMs <= input.evidenceObservedAtMs &&
      Number.isSafeInteger(row.filledContracts) && row.filledContracts > 0 &&
      money(row.realizedNetMicros) && money(row.actualTotalFeesMicros) &&
      BigInt(row.actualTotalFeesMicros) >= 0n && hash(row.cashLedgerDigest) &&
      hash(row.settlementReceiptDigest) && row.source === "SIGNED_KALSHI_FILL_AND_SETTLEMENT_V1" &&
      typeof row.closedWin === "boolean";
    if (!valid) { evidenceValid = false; break; }
    seen.add(row.ticker);
    net += BigInt(row.realizedNetMicros);
    fees += BigInt(row.actualTotalFeesMicros);
    wins += Number(row.closedWin);
  }
  const n = rows.length;
  const interval = evidenceValid ? wilson95(wins,n) : null;
  const calibration = input.calibration;
  const calibrationOk = calibration.version === "WARREN_V5_CALIBRATION_1" &&
    calibration.method === "PLATT_LOGISTIC" &&
    calibration.admittedForOpportunityScreening === true &&
    hash(calibration.inputDigest) &&
    calibration.sampleCounts.train >= 240 && calibration.sampleCounts.validation >= 80 &&
    calibration.sampleCounts.test >= WARREN_V5_RULES.minHoldoutMarkets &&
    calibration.sampleCounts.train + calibration.sampleCounts.validation +
      calibration.sampleCounts.test >= WARREN_V5_RULES.minIndependentSettledMarkets &&
    calibration.trainedThroughMs < calibration.evaluatedThroughMs &&
    calibration.evaluatedThroughMs <= input.evidenceObservedAtMs &&
    calibration.holdout.calibrated.expectedCalibrationError <= WARREN_V5_RULES.maxCalibrationECE &&
    calibration.holdout.calibrated.brier <= calibration.holdout.raw.brier + 0.002;
  const reason = !evidenceValid ? "V5_AUTHENTIC_COMPLETED_MARKET_EVIDENCE_INVALID" :
    !calibrationOk ? "V5_MODEL_NOT_INDEPENDENTLY_QUALIFIED" :
    n < WARREN_V5_RULES.requiredActualFilledMarkets ? "V5_INSUFFICIENT_ACTUAL_CLOSED_FILLED_MARKETS" :
    net <= 0n ? "V5_REALIZED_NET_PROFIT_NOT_ESTABLISHED" :
    !interval || interval[0] <= 0.5 ? "V5_WIN_ADVANTAGE_NOT_CONFIRMED" :
    "V5_RELEASE_EVIDENCE_QUALIFIED";
  return {
    version: "WARREN_V5_RELEASE_QUALIFICATION_1",
    admitted: reason === "V5_RELEASE_EVIDENCE_QUALIFIED",
    reason,
    independentMarketCount: calibration.sampleCounts.train + calibration.sampleCounts.validation + calibration.sampleCounts.test,
    reconciledCompletedMarkets: n,
    actualWinRate: evidenceValid && n ? wins/n : null,
    lower95WinRate: interval?.[0] ?? null,
    exceeds85PercentWith95PercentConfidence: Boolean(interval && interval[0] >= .85),
    realizedNetMicros: evidenceValid ? String(net) : "0",
    actualTotalFeesMicros: evidenceValid ? String(fees) : "0",
    evidenceDigest: digest({calibration, completedTrades:rows, evidenceObservedAtMs:input.evidenceObservedAtMs}),
  };
}
