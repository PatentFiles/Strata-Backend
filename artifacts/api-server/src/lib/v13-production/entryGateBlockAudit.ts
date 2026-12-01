/** Fixed advisory labels only: no owner data, execution capability or exception text. */
const reasons = [
  "worker_lifecycle_changed", "entry_gate_reason_unavailable",
  "account_kill_enabled", "owner_disarm_requested_locally", "worker_lease_arm_not_requested",
  "local_arm_flag_not_set", "worker_fence_not_current",
  "protective_exit_failure_latched", "entry_authorization_latched_closed",
  "protective_exit_reconciliation_pending", "technical_reconciliation_pending",
  "technical_release_not_current", "signed_flat_proof_not_confirmed",
  "flat_snapshot_not_authenticated_complete_exact", "flat_snapshot_not_fresh",
  "flat_exchange_orders_not_terminal", "flat_exchange_position_not_zero",
  "flat_ledger_or_worker_fence_not_confirmed", "flat_reserve_not_zero",
  "flat_cash_mismatch", "flat_account_blocked", "flat_account_kill_enabled",
  "flat_account_execution_disabled", "flat_unresolved_intent",
  "flat_unresolved_protective_exit", "flat_ledger_position_not_zero",
  "flat_evidence_read_failed",
] as const;

export type EntryGateBlockReason = typeof reasons[number];

export function isEntryGateBlockReason(value: unknown): value is EntryGateBlockReason {
  return typeof value === "string" && reasons.some(reason => reason === value);
}

/** One event per actual observed cause transition. Missing diagnostics are not
 * a new cause and must not replace the last known one in a continuous hold. */
export function isNewEntryHoldCause(previous: EntryGateBlockReason | null, current: EntryGateBlockReason): boolean {
  return current !== previous && (previous === null || current !== "entry_gate_reason_unavailable");
}

export function describeOwnedEntryGateBlock(input: {
  state: {accountKill: boolean; armRequested: boolean; entriesAuthorized?: boolean;
    presentedToken: number; fencingToken: number};
  ownerDisarmRequestedLocally: boolean;
  workerLeaseReportedDisarmed: boolean;
  protectiveExitFailureLatched: boolean;
  protectiveExitPending: boolean;
  technicalHold: EntryGateBlockReason | null;
}): EntryGateBlockReason {
  const {state} = input;
  if (state.accountKill) return "account_kill_enabled";
  if (state.entriesAuthorized !== true) {
    if (input.workerLeaseReportedDisarmed) return "worker_lease_arm_not_requested";
    if (input.ownerDisarmRequestedLocally) return "owner_disarm_requested_locally";
    if (!state.armRequested) return "local_arm_flag_not_set";
    if (state.presentedToken !== state.fencingToken) return "worker_fence_not_current";
    if (input.protectiveExitFailureLatched) return "protective_exit_failure_latched";
    return "entry_authorization_latched_closed";
  }
  return input.technicalHold ?? (input.protectiveExitPending
    ? "protective_exit_reconciliation_pending" : "entry_gate_reason_unavailable");
}
