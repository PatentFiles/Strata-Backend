import { int } from "../../warren-value/v3/spec";
import type { Snapshot } from "./engine";
import { STRIKE } from "./spec";

type Fact = number | string | boolean | null;
const clockFact = (value: number): number | null => Number.isSafeInteger(value) ? value : null;

/**
 * Explain a clock failure only after the frozen core has refused risk evidence.
 * This helper does not authorize execution or replace any capital() predicate.
 * Keep the original times, including negative ages caused by a future field,
 * so the history can distinguish a clock mismatch from genuinely stale data.
 */
export function strikeRiskClockRefusalFacts(snapshot: Snapshot): Record<string, Fact> {
  const observed = snapshot.risk.observedMs;
  const received = snapshot.risk.receivedMs;
  const evaluated = snapshot.market.settlement.nowMs;
  let refusalReason = "RISK_NON_CLOCK_UNVERIFIED";
  if (!int(evaluated, 1)) refusalReason = "RISK_EVALUATION_CLOCK_INVALID";
  else if (!int(observed, 1)) refusalReason = "RISK_OBSERVED_TIME_INVALID";
  else if (observed > evaluated) refusalReason = "RISK_OBSERVED_AFTER_EVALUATION";
  else if (evaluated - observed > STRIKE.maxRiskAgeMs) refusalReason = "RISK_OBSERVATION_STALE";
  else if (!int(received, 1)) refusalReason = "RISK_RECEIVED_TIME_INVALID";
  else if (received < observed) refusalReason = "RISK_RECEIVED_BEFORE_OBSERVATION";
  else if (received > evaluated) refusalReason = "RISK_RECEIVED_AFTER_EVALUATION";
  return {
    refusalStage: "RISK",
    refusalReason,
    riskObservedAtMs: clockFact(observed),
    riskReceivedAtMs: clockFact(received),
    riskEvaluationAtMs: clockFact(evaluated),
    riskAgeMs: clockFact(evaluated - observed),
    riskReadDurationMs: clockFact(received - observed),
    riskMaxAgeMs: STRIKE.maxRiskAgeMs,
  };
}
