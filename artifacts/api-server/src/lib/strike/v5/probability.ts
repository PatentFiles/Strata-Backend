import { createHash } from "node:crypto";

/** One decision snapshot per FINALLY settled KXBTC15M market. */
export type SettledMarketSample = {
  ticker: string;
  observedAtMs: number;
  closeMs: number;
  rawYesProbability: number;
  actualYes: boolean;
};
export type CalibrationScore = { markets: number; brier: number; logLoss: number; expectedCalibrationError: number };
export type CalibrationArtifact = {
  version: "WARREN_V5_CALIBRATION_1";
  method: "PLATT_LOGISTIC";
  inputDigest: string;
  trainedThroughMs: number;
  evaluatedThroughMs: number;
  sampleCounts: { train: number; validation: number; test: number };
  intercept: number;
  slope: number;
  validation: { raw: CalibrationScore; calibrated: CalibrationScore };
  holdout: { raw: CalibrationScore; calibrated: CalibrationScore };
  admittedForOpportunityScreening: boolean;
  refusal: string | null;
};
const clamp = (p: number) => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number) => Math.log(clamp(p) / (1 - clamp(p)));
const logistic = (z: number) => z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));

export function calibratedYesProbability(p: number, model: CalibrationArtifact): number {
  if (!Number.isFinite(p) || p < 0 || p > 1 || !Number.isFinite(model.intercept) ||
      !Number.isFinite(model.slope)) throw new Error("v5_invalid_calibration_input");
  return clamp(logistic(model.intercept + model.slope * logit(p)));
}
export function probabilityScore(rows: readonly SettledMarketSample[],
  predict: (row: SettledMarketSample) => number): CalibrationScore {
  let brier = 0, logLoss = 0;
  const bins = Array.from({ length: 10 }, () => ({ count: 0, predicted: 0, wins: 0 }));
  for (const row of rows) {
    const p = clamp(predict(row)), y = Number(row.actualYes);
    brier += (p - y) ** 2;
    logLoss -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
    const bin = bins[Math.min(9, Math.floor(p * 10))]!;
    bin.count++; bin.predicted += p; bin.wins += y;
  }
  const n = rows.length;
  return { markets: n, brier: n ? brier / n : NaN, logLoss: n ? logLoss / n : NaN,
    expectedCalibrationError: n ? bins.reduce((s, b) => s + Math.abs(b.predicted - b.wins), 0) / n : NaN };
}

/** Convex two-parameter logistic fitting; shrinkage reduces overfitting. */
function fitLogistic(rows: readonly SettledMarketSample[]) {
  let intercept = 0, slope = 1;
  for (let step = 0; step < 90; step++) {
    let g0 = intercept, g1 = slope - 1, h00 = 1, h01 = 0, h11 = 1;
    for (const row of rows) {
      const x = Math.max(-9, Math.min(9, logit(row.rawYesProbability)));
      const p = logistic(intercept + slope * x), e = p - Number(row.actualYes), w = p * (1 - p);
      g0 += e; g1 += e * x; h00 += w; h01 += w * x; h11 += w * x * x;
    }
    const det = h00 * h11 - h01 * h01;
    if (det < 1e-9) break;
    const d0 = (h11 * g0 - h01 * g1) / det, d1 = (h00 * g1 - h01 * g0) / det;
    intercept = Math.max(-4, Math.min(4, intercept - Math.max(-0.5, Math.min(0.5, d0))));
    slope = Math.max(0.05, Math.min(3, slope - Math.max(-0.5, Math.min(0.5, d1))));
    if (Math.abs(d0) + Math.abs(d1) < 1e-7) break;
  }
  return { intercept, slope };
}

/** Splits markets chronologically 60/20/20. Final holdout never fits coefficients. */
export function trainV5Calibration(input: readonly SettledMarketSample[]): CalibrationArtifact {
  const rows = [...input].sort((a, b) => a.closeMs - b.closeMs);
  const seen = new Set<string>();
  for (const row of rows) {
    if (!/^KXBTC15M-/.test(row.ticker) || seen.has(row.ticker) ||
      !Number.isSafeInteger(row.closeMs) || !Number.isSafeInteger(row.observedAtMs) ||
      row.observedAtMs >= row.closeMs || row.observedAtMs <= row.closeMs - 900_000 ||
      !Number.isFinite(row.rawYesProbability) || row.rawYesProbability < 0 ||
      row.rawYesProbability > 1 || typeof row.actualYes !== "boolean") {
      throw new Error("v5_duplicate_invalid_or_lookahead_sample");
    }
    seen.add(row.ticker);
  }
  const trainEnd = Math.floor(rows.length * 0.6), validationEnd = Math.floor(rows.length * 0.8);
  const train = rows.slice(0, trainEnd), validation = rows.slice(trainEnd, validationEnd), holdout = rows.slice(validationEnd);
  const fit = train.length ? fitLogistic(train) : { intercept: 0, slope: 1 };
  const raw = (r: SettledMarketSample) => r.rawYesProbability;
  const calibrated = (r: SettledMarketSample) =>
    logistic(fit.intercept + fit.slope * logit(r.rawYesProbability));
  const valRaw = probabilityScore(validation, raw), valCal = probabilityScore(validation, calibrated);
  const testRaw = probabilityScore(holdout, raw), testCal = probabilityScore(holdout, calibrated);
  const sufficient = train.length >= 240 && validation.length >= 80 && holdout.length >= 80;
  const admitted = sufficient && valCal.brier <= valRaw.brier + 0.002 &&
    testCal.brier <= testRaw.brier + 0.002 && testCal.logLoss <= testRaw.logLoss + 0.004 &&
    testCal.expectedCalibrationError <= 0.065;
  return {
    version: "WARREN_V5_CALIBRATION_1", method: "PLATT_LOGISTIC",
    inputDigest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    trainedThroughMs: train.at(-1)?.closeMs ?? 0,
    evaluatedThroughMs: holdout.at(-1)?.closeMs ?? 0,
    sampleCounts: { train: train.length, validation: validation.length, test: holdout.length },
    intercept: fit.intercept, slope: fit.slope,
    validation: { raw: valRaw, calibrated: valCal }, holdout: { raw: testRaw, calibrated: testCal },
    admittedForOpportunityScreening: admitted,
    refusal: admitted ? null : sufficient ? "CALIBRATION_NOT_QUALIFIED" : "INSUFFICIENT_INDEPENDENT_SETTLED_MARKETS",
  };
}

/** Two-sided Wilson CI for observed win frequency. Not a predictive guarantee. */
export function wilson95(wins: number, trials: number): [number, number] | null {
  if (!Number.isSafeInteger(wins) || !Number.isSafeInteger(trials) ||
    trials < 0 || wins < 0 || wins > trials) throw new Error("v5_invalid_win_count");
  if (!trials) return null;
  const z = 1.95996398454, p = wins / trials, denom = 1 + z * z / trials;
  const center = (p + z * z / (2 * trials)) / denom;
  const margin = z * Math.sqrt(p * (1 - p) / trials + z * z / (4 * trials * trials)) / denom;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}
