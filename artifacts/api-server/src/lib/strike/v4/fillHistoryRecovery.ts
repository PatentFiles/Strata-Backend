import type { PoolClient } from "@workspace/db";
import { ProductionLedger, type Account } from "../../v13-production/ledger";
import { digest, requireProof, type Snapshot } from "../../v13-production/types";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";

export const STRIKE_FILL_HISTORY_HOLD = "production_order_fill_total_incomplete";

/** Recover only an order/fill visibility mismatch. Every money/position check
 * remains the ordinary production ledger check. This is not a generic hold
 * reset, and does not change consent, stake, KILL, lease or entry authority. */
export async function reconcileStrikeAccount(ledger: ProductionLedger, snapshot: Snapshot, nowMs: number) {
  const initial = await ledger.readAccount();
  if (initial.blocked_reason !== STRIKE_FILL_HISTORY_HOLD) {
    return ledger.reconcile(snapshot, initial.revision, nowMs);
  }

  const owner = initial.owner_user_id;
  requireProof(typeof owner === "string" && owner.length > 0, "strike_recovery_owner_missing");
  const started = performance.now();
  const now = () => nowMs + Math.max(0, Math.floor(performance.now() - started));
  const evidence = structuredClone(snapshot);
  const evidenceDigest = digest(evidence);

  const verifyScope = async (tx: PoolClient, account: Account) => {
    requireProof(account.id === ledger.accountId && account.owner_user_id === owner &&
      account.blocked_reason === STRIKE_FILL_HISTORY_HOLD && account.kill_switch === false,
      "strike_recovery_scope_changed");
    // Account first, then lease: serialize with STOP/KILL and the final wire
    // fence. Reading a recovery snapshot can never grant new order authority.
    const rows = (await tx.query(`SELECT w.account_kill, s.bot_id
      FROM private.kalshi_account_worker_lease w
      JOIN private.strata_owner_bot_selection s
        ON s.execution_account_id=w.execution_account_id AND s.owner_user_id=w.owner_user_id
      WHERE w.execution_account_id=$1 AND w.owner_user_id=$2::uuid FOR UPDATE OF w`,
    [account.id, owner])).rows;
    requireProof(rows.length === 1 && rows[0].account_kill === false &&
      rows[0].bot_id === STRIKE_WARREN_BOT, "strike_recovery_scope_changed");
  };

  // Held reconciliation rolls back on ANY new accounting violation, including
  // ones that an existing hold would otherwise mask. An uncertain COMMIT does
  // not reach the clearing transaction. A future attempt reads fresh evidence.
  const receipt = await ledger.reconcileHeld(evidence, initial.revision, {
    now, deadlineMs: nowMs + 10_000,
    lock: verifyScope,
    beforeCommit: async () => undefined,
  });

  await ledger.transaction(async (tx, account) => {
    await tx.query("SET LOCAL statement_timeout='5s'");
    await verifyScope(tx, account);
    requireProof(account.revision === receipt.revision &&
      account.evidence_digest === evidenceDigest,
      "strike_recovery_reconciliation_changed");
    // Recheck the exact signed receipt under the account lock. A concurrent
    // fill, funding operation, changed hold, KILL or owner action invalidates it.
    await ledger.finalAccountProof(tx, account, evidence, now());
    await ledger.assertConservation(tx, account);
    await ledger.observe(tx, "STRIKE_FILL_HISTORY_RECOVERED", {
      version: 1, ownerId: owner, reason: STRIKE_FILL_HISTORY_HOLD,
      reconciliationId: receipt.observationId, reconciliationReceiptId: receipt.receiptId,
      reconciledRevision: receipt.revision, evidenceDigest,
      ordersSubmitted: 0, financialTermsChanged: false,
    });
    const updated = await tx.query(`UPDATE public.v13_production_account
      SET blocked_reason=NULL, revision=revision+1
      WHERE id=$1 AND owner_user_id=$2::uuid AND revision=$3::bigint
        AND blocked_reason=$4 AND kill_switch=false`,
    [account.id, owner, receipt.revision, STRIKE_FILL_HISTORY_HOLD]);
    requireProof(updated.rowCount === 1, "strike_recovery_reconciliation_changed");
  }, { lockTimeoutMs: 750 });
  return receipt;
}
