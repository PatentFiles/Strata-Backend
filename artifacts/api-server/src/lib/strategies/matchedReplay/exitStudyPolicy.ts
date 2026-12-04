/** Shadow-only, pre-specified exit ablation. No production caller imports this. */
import { V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
import {
  digest,
  integer,
  label,
  money,
  object,
  reject,
  SHA,
  TICKER,
  type Experiment,
  type Side,
} from "./schema";

export const EXIT_RULE = "RECROSS_2000MS_TWO_DISTINCT_OBSERVATIONS_V1" as const;
export const EXIT_LANES = [
  "CURRENT",
  "CONFIRMED_RECROSS",
  "HOLD_BENCHMARK",
] as const;
export type ExitLane = (typeof EXIT_LANES)[number];
export type HardReason = "STOP" | "KILL" | "EXECUTION_INTEGRITY";
export type ExitReason = "RECROSS" | "MOMENTUM" | HardReason;
export type FrozenEntry = Readonly<{
  id: string;
  market: string;
  side: Side;
  filledAtMs: number;
  availableAtMs: number;
  quantityHundredths: number;
  grossMicros: string;
  feeMicros: string;
  cashDebitMicros: string;
  minimumExitPriceTick: number;
  evidenceDigest: string;
  protectivePolicyDigest: string;
  provenance:
    "SUPPLIED_SIGNED_FILL_EXPORT" | "BASELINE_MODELED_FILL" | "SYNTHETIC";
}>;
export type ExitStudyPlan = Readonly<{
  schemaVersion: 1;
  rule: typeof EXIT_RULE;
  registeredAtMs: number;
  experimentDigest: string;
  baselineEntryPolicyDigest: string;
  regressionOnlyMarkets: readonly string[];
}>;
export type EntryManifest = Readonly<{
  schemaVersion: 1;
  studyDigest: string;
  captureFileSha256: string;
  entries: readonly FrozenEntry[];
  controls: readonly Readonly<{
    market: string;
    atMs: number;
    reason: HardReason;
    evidenceDigest: string;
  }>[];
  manifestDigest: string;
}>;
function fields(x: Record<string, unknown>, names: string[]) {
  if (
    Object.keys(x).length !== names.length ||
    names.some((k) => !Object.hasOwn(x, k))
  )
    reject("EXIT_STUDY_FIELDS_INVALID");
}
export function parseExitPlan(
  raw: unknown,
  experiment: Experiment,
): ExitStudyPlan {
  const x = object(raw);
  fields(x, [
    "schemaVersion",
    "rule",
    "registeredAtMs",
    "experimentDigest",
    "baselineEntryPolicyDigest",
    "regressionOnlyMarkets",
  ]);
  if (
    x.schemaVersion !== 1 ||
    x.rule !== EXIT_RULE ||
    x.experimentDigest !== digest(experiment)
  )
    reject("EXIT_STUDY_BINDING_INVALID");
  if (
    !Array.isArray(x.regressionOnlyMarkets) ||
    x.regressionOnlyMarkets.length > 100
  )
    reject("REGRESSION_MARKETS_INVALID");
  // Never use pre-study markets to select this rule. Keep private incident identifiers outside Git.
  if (
    experiment.datasetKind === "EMPIRICAL" &&
    experiment.captureStartMs < Date.UTC(2026, 11, 4)
  )
    reject("PRE_STUDY_DATA_REGRESSION_ONLY");
  const regression = [
    ...new Set(x.regressionOnlyMarkets.map((v) => label(v, TICKER))),
  ].sort();
  return Object.freeze({
    schemaVersion: 1,
    rule: EXIT_RULE,
    registeredAtMs: integer(x.registeredAtMs, 1, experiment.captureStartMs - 1),
    experimentDigest: digest(experiment),
    baselineEntryPolicyDigest: label(x.baselineEntryPolicyDigest, SHA),
    regressionOnlyMarkets: Object.freeze(regression),
  });
}
export function parseEntryManifest(
  raw: unknown,
  plan: ExitStudyPlan,
  exp: Experiment,
): EntryManifest {
  const x = object(raw);
  fields(x, [
    "schemaVersion",
    "studyDigest",
    "captureFileSha256",
    "entries",
    "controls",
    "manifestDigest",
  ]);
  if (
    x.schemaVersion !== 1 ||
    x.studyDigest !== digest(plan) ||
    !Array.isArray(x.entries) ||
    !Array.isArray(x.controls) ||
    x.entries.length > 10000 ||
    x.controls.length > 10000
  )
    reject("ENTRY_MANIFEST_INVALID");
  const ids = new Set<string>(),
    markets = new Set<string>();
  let last = 0;
  const entries = x.entries.map((raw) => {
    const e = object(raw);
    fields(e, [
      "id",
      "market",
      "side",
      "filledAtMs",
      "availableAtMs",
      "quantityHundredths",
      "grossMicros",
      "feeMicros",
      "cashDebitMicros",
      "minimumExitPriceTick",
      "evidenceDigest",
      "protectivePolicyDigest",
      "provenance",
    ]);
    const id = label(e.id),
      market = label(e.market, TICKER),
      filled = integer(e.filledAtMs, exp.captureStartMs, exp.captureEndMs - 1);
    const available = integer(e.availableAtMs, filled, exp.captureEndMs - 1);
    if (
      ids.has(id) ||
      markets.has(market) ||
      available < last ||
      !["yes", "no"].includes(String(e.side))
    )
      reject("FROZEN_ENTRY_IDENTITY_INVALID");
    ids.add(id);
    markets.add(market);
    last = available;
    if (
      ![
        "SUPPLIED_SIGNED_FILL_EXPORT",
        "BASELINE_MODELED_FILL",
        "SYNTHETIC",
      ].includes(String(e.provenance)) ||
      (exp.datasetKind === "EMPIRICAL" && e.provenance === "SYNTHETIC")
    )
      reject("ENTRY_PROVENANCE_INVALID");
    const q = integer(e.quantityHundredths, 1, 100_000_000),
      gross = money(e.grossMicros),
      fee = money(e.feeMicros),
      cash = money(e.cashDebitMicros);
    if (
      gross <= 0n ||
      gross > money(exp.stakeMicros) ||
      gross >= BigInt(q) * 10000n ||
      cash < gross + fee ||
      cash > money(exp.initialCashMicros)
    )
      reject("FROZEN_ENTRY_CASH_INVALID");
    return Object.freeze({
      id,
      market,
      side: e.side as Side,
      filledAtMs: filled,
      availableAtMs: available,
      quantityHundredths: q,
      grossMicros: String(gross),
      feeMicros: String(fee),
      cashDebitMicros: String(cash),
      minimumExitPriceTick: integer(e.minimumExitPriceTick, 1, 9999),
      evidenceDigest: label(e.evidenceDigest, SHA),
      protectivePolicyDigest: label(e.protectivePolicyDigest, SHA),
      provenance: e.provenance as FrozenEntry["provenance"],
    });
  });
  let previousControl = 0;
  const controls = x.controls.map((raw) => {
    const c = object(raw);
    fields(c, ["market", "atMs", "reason", "evidenceDigest"]);
    const at = integer(
      c.atMs,
      exp.captureStartMs,
      exp.captureEndMs + exp.settlementGraceMs,
    );
    if (
      at < previousControl ||
      !["STOP", "KILL", "EXECUTION_INTEGRITY"].includes(String(c.reason))
    )
      reject("CONTROL_EVENT_INVALID");
    previousControl = at;
    const market = label(c.market, TICKER);
    if (!markets.has(market)) reject("CONTROL_MARKET_NOT_IN_COHORT");
    return Object.freeze({
      market,
      atMs: at,
      reason: c.reason as HardReason,
      evidenceDigest: label(c.evidenceDigest, SHA),
    });
  });
  const normalized = {
    schemaVersion: 1 as const,
    studyDigest: digest(plan),
    captureFileSha256: label(x.captureFileSha256, SHA),
    entries: Object.freeze(entries),
    controls: Object.freeze(controls),
  };
  if (x.manifestDigest !== digest(normalized))
    reject("ENTRY_MANIFEST_DIGEST_MISMATCH");
  return Object.freeze({ ...normalized, manifestDigest: digest(normalized) });
}

/** The only changed rule is recross confirmation. Momentum and hard controls
 * are immediate in both strategy lanes. Repeated provider timestamps cannot
 * manufacture elapsed confirmation; missing evidence resets the timer. */
export class RecrossPolicy {
  private since: number | null = null;
  private source: number | null = null;
  private distinct = 0;
  reset() {
    this.since = null;
    this.source = null;
    this.distinct = 0;
  }
  observe(input: {
    lane: ExitLane;
    side: Side;
    buffer: number;
    velocity: number | null;
    atMs: number;
    providerAtMs: number;
    fresh: boolean;
    hard?: HardReason;
  }) {
    if (input.hard) {
      this.reset();
      return { reason: input.hard, recross: false, momentum: false };
    }
    if (!input.fresh) {
      this.reset();
      return { reason: null, recross: false, momentum: false };
    }
    const p = V13_CHAMPION_PARAMETER_SET.parameters;
    const recross =
      input.side === "yes"
        ? input.buffer <= -p.wrongSideRecrossSeparation
        : input.buffer >= p.wrongSideRecrossSeparation;
    const momentum =
      p.exitOnMomentumInvalidation &&
      input.velocity !== null &&
      (input.side === "yes" ? input.velocity <= 0 : input.velocity >= 0);
    if (input.lane === "HOLD_BENCHMARK")
      return { reason: null, recross, momentum };
    if (input.lane === "CURRENT")
      return {
        reason: recross
          ? ("RECROSS" as const)
          : momentum
            ? ("MOMENTUM" as const)
            : null,
        recross,
        momentum,
      };
    if (momentum) {
      this.reset();
      return { reason: "MOMENTUM" as const, recross, momentum };
    }
    if (!recross) {
      this.reset();
      return { reason: null, recross, momentum };
    }
    if (this.source !== null && input.providerAtMs <= this.source) {
      this.reset();
      return { reason: null, recross, momentum };
    }
    if (this.since === null) this.since = input.atMs;
    this.source = input.providerAtMs;
    this.distinct++;
    return {
      reason:
        input.atMs - this.since >= 2000 && this.distinct >= 2
          ? ("RECROSS" as const)
          : null,
      recross,
      momentum,
    };
  }
}
