import {isEntryGateBlockReason,type EntryGateBlockReason} from "../v13-production/entryGateBlockAudit";

/** An expiring exact-SHA technical approval is a replaceable, read-only entry
 * gate; it is NOT the sticky operator STOP, fencing, or uncertain-order hold.
 *
 * Every snapshot begins closed and opens only after independent signed
 * approval is verified AND the reconciliation snapshot is complete.
 * A refreshed technical approval can therefore take effect without a worker
 * restart, but it cannot reset a persistent operator or safety halt.
 */
export class TechnicalReleaseEntryGate {
  private verified = false;
  private hold: EntryGateBlockReason | null = "technical_reconciliation_pending";

  beginReconciliation(): void {
    this.verified = false;
    this.hold = "technical_reconciliation_pending";
  }

  completeReconciliation(approved: boolean, refusal?: unknown): void {
    this.verified = approved === true;
    this.hold = this.verified ? null : isEntryGateBlockReason(refusal)
      ? refusal : "technical_release_not_current";
  }

  diagnosticHold(): EntryGateBlockReason | null { return this.hold; }

  mayEnter(entriesAuthorized: boolean | undefined, accountKill: boolean): boolean {
    return this.verified && entriesAuthorized === true && accountKill === false;
  }
}


// This read-only selector determines which authority can admit new entries.
// Unavailable is distinct from no grant: never fall back to legacy on failure.
// This does not invalidate signed financial reconciliation that already
// committed or authorize an exit. Exit admission still rechecks its fences.
export async function readStandingEntryGrantHistory(
  gate: Pick<TechnicalReleaseEntryGate, "completeReconciliation">,
  lookup: () => Promise<boolean>,
): Promise<boolean | null> {
  try {
    return await lookup();
  } catch {
    gate.completeReconciliation(false, "technical_release_not_current");
    return null;
  }
}
