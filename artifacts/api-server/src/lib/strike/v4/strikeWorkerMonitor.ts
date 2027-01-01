export type StrikeMonitorOutcome = "PASS" | "QUALIFIED" | "BLOCKED" | "ERROR";

export type StrikeAccountMonitor = {
  accountId: string;
  ownerId: string;
  phase: "SCHEDULED" | "EVALUATING" | "AWAITING_MARKET_DATA" | "RECOVERING" | "STALE" | "STOPPED" | "ERROR";
  cycles: number;
  lastEvaluationAtMs: number | null;
  lastSuccessAtMs: number | null;
  lastReason: string | null;
  lastOutcome: StrikeMonitorOutcome | null;
  heartbeatAtMs: number | null;
};

const CODE = /^[a-z][a-z0-9_]{0,127}$/;
const monitors = new Map<string, StrikeAccountMonitor>();
const key = (ownerId: string, accountId: string) => `${ownerId}:${accountId}`;

export function strikeReasonCode(reason: string): string {
  const code = reason.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 128);
  return CODE.test(code) ? code : "strike_unclassified_reason";
}

export function strikeDecisionOutcome(reason: string, intent: boolean): StrikeMonitorOutcome {
  const code = strikeReasonCode(reason);
  if (intent || ["yes_ioc", "no_ioc", "yes_scale", "no_scale", "exit", "reconciled", "recovered", "settled"].includes(code)) {
    return "QUALIFIED";
  }
  if (["market_unavailable", "market_clock", "book_schema_invalid", "invalid_evidence", "strike_fence_unavailable", "strike_cycle_failed",
    "implementation_hash_unavailable", "owner_exchange_unavailable", "strike_live_disabled"].includes(code) ||
    code.startsWith("strike_")) {
    return "ERROR";
  }
  // A valid evaluation that chooses not to enter is normal operation.
  // Data, budget, authorization and execution failures keep their own outcomes.
  if (["outside_entry_range", "no_net_edge_or_size", "win_probability_below_target", "close_guard",
    "hold", "monitor", "pass", "flat"].includes(code)) return "PASS";
  return "BLOCKED";
}

export function strikeAccountMonitor(ownerId: string, accountId: string): StrikeAccountMonitor | null {
  return monitors.get(key(ownerId, accountId)) ?? null;
}

export function noteStrikeAccountMonitor(input: {
  ownerId: string; accountId: string; phase: StrikeAccountMonitor["phase"];
  reason: string; outcome: StrikeMonitorOutcome; evaluated: boolean; nowMs: number;
}) {
  const current = monitors.get(key(input.ownerId, input.accountId));
  const next: StrikeAccountMonitor = {
    accountId: input.accountId,
    ownerId: input.ownerId,
    phase: input.phase,
    cycles: (current?.cycles ?? 0) + 1,
    lastEvaluationAtMs: input.evaluated ? input.nowMs : current?.lastEvaluationAtMs ?? null,
    lastSuccessAtMs: input.evaluated && input.outcome !== "ERROR" ? input.nowMs : current?.lastSuccessAtMs ?? null,
    lastReason: strikeReasonCode(input.reason),
    lastOutcome: input.outcome,
    heartbeatAtMs: input.nowMs,
  };
  monitors.set(key(input.ownerId, input.accountId), next);
  return next;
}

export function strikeWorkerPhase(input: {
  scheduled: boolean; monitor: StrikeAccountMonitor | null; nowMs: number;
}): StrikeAccountMonitor["phase"] {
  if (!input.scheduled) return "STOPPED";
  if (!input.monitor) return "SCHEDULED";
  // A completed refusal proves the loop is active, even when no market can
  // be valued. Preserve that data failure separately from worker liveness.
  const heartbeat = input.monitor.heartbeatAtMs;
  const age = heartbeat === null ? Number.POSITIVE_INFINITY : input.nowMs - heartbeat;
  if (input.monitor.cycles > 0 && (!Number.isFinite(age) || age < 0 || age > 8_000)) return "STALE";
  if (input.monitor.phase === "ERROR") return "ERROR";
  if (input.monitor.phase === "RECOVERING") return "RECOVERING";
  if (input.monitor.phase === "AWAITING_MARKET_DATA") return "AWAITING_MARKET_DATA";
  if (input.monitor.lastSuccessAtMs !== null) return "EVALUATING";
  return input.monitor.phase;
}
