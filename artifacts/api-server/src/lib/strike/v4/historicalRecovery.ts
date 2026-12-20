import type { Pool } from "@workspace/db";
import { digest } from "./spec";

export const ACK_ABSENT_AFTER_FINAL_SETTLEMENT = "ACK_ABSENT_AFTER_FINAL_SETTLEMENT";

export type RecoveryEvidence = {
  ownerUserId: string;
  accountId: string;
  intentId: string;
  clientOrderId: string;
  marketFinalized: boolean;
  positionFlat: boolean;
  exitFills: number;
  restingOrder: boolean;
  reservedMicros: string;
  exchangeOrderPresent: boolean;
  observedAtMs: number;
  pagesComplete: boolean;
};

export type RecoveryPreview = {
  intentId: string;
  clientOrderId: string;
  eligible: boolean;
  reason: string;
  writesAuthorized: false;
  cashChanged: false;
  realizedPnlChanged: false;
  fillsChanged: false;
  ordersSubmitted: 0;
  before: Record<string, string | boolean | null>;
  after: Record<string, string | boolean | null>;
};

function refuse(evidence: RecoveryEvidence, reason: string, before: RecoveryPreview["before"]): RecoveryPreview {
  return {
    intentId: evidence.intentId, clientOrderId: evidence.clientOrderId, eligible: false, reason,
    writesAuthorized: false, cashChanged: false, realizedPnlChanged: false, fillsChanged: false,
    ordersSubmitted: 0, before, after: before,
  };
}

/** Preview only. Production terminal corrections stay separately authorized. */
export async function previewAckAbsentRecovery(pool: Pool, evidence: RecoveryEvidence, nowMs = Date.now()): Promise<RecoveryPreview> {
  const intent = (await pool.query(`SELECT i.id, i.account_id, i.client_order_id, i.state, i.terminal, i.kind,
      i.exchange_order_id, i.filled_hundredths::text, i.reserved_micros::text, a.owner_user_id::text,
      a.cash_micros::text, a.reserved_micros::text AS account_reserved
    FROM v13_production_intent i JOIN v13_production_account a ON a.id=i.account_id
    WHERE i.id=$1`, [evidence.intentId])).rows[0];
  const before = {
    state: intent?.state ?? null, terminal: intent?.terminal ?? null, cashMicros: intent?.cash_micros ?? null,
    reservedMicros: intent?.account_reserved ?? null, filledHundredths: intent?.filled_hundredths ?? null,
    exchangeOrderId: intent?.exchange_order_id ?? null,
  };
  if (!intent) return refuse(evidence, "intent_missing", before);
  if (intent.owner_user_id !== evidence.ownerUserId || intent.account_id !== evidence.accountId) return refuse(evidence, "owner_mismatch", before);
  if (intent.client_order_id !== evidence.clientOrderId) return refuse(evidence, "client_order_mismatch", before);
  if (intent.kind !== "EXIT") return refuse(evidence, "not_exit", before);
  if (intent.terminal === true && intent.state === "TERMINAL") {
    return { ...refuse(evidence, "already_terminal", before), eligible: true, reason: "already_terminal" };
  }
  if (intent.state !== "DISPATCHED" && intent.state !== "UNKNOWN") return refuse(evidence, "intent_not_dispatched", before);
  if (intent.exchange_order_id || intent.filled_hundredths !== "0") return refuse(evidence, "local_fill_or_ack_present", before);
  if (!evidence.pagesComplete || evidence.exchangeOrderPresent || evidence.exitFills !== 0 || evidence.restingOrder) {
    return refuse(evidence, "exchange_evidence_incomplete_or_present", before);
  }
  if (!evidence.marketFinalized || !evidence.positionFlat || evidence.reservedMicros !== "0" || intent.account_reserved !== "0") {
    return refuse(evidence, "market_position_or_reserve_not_clear", before);
  }
  if (!Number.isFinite(evidence.observedAtMs) || nowMs - evidence.observedAtMs > 15 * 60_000 || evidence.observedAtMs > nowMs + 2_000) {
    return refuse(evidence, "evidence_not_fresh", before);
  }
  return {
    intentId: evidence.intentId, clientOrderId: evidence.clientOrderId, eligible: true,
    reason: ACK_ABSENT_AFTER_FINAL_SETTLEMENT, writesAuthorized: false, cashChanged: false,
    realizedPnlChanged: false, fillsChanged: false, ordersSubmitted: 0, before,
    after: { ...before, state: "TERMINAL", terminal: true },
  };
}

/** Transactional and idempotent. Refuses unless the caller supplies the separate
 * production authorization phrase. Never resends and never changes cash, fills or P&L. */
export async function applyAckAbsentRecovery(pool: Pool, evidence: RecoveryEvidence, authorization: string, nowMs = Date.now()) {
  const preview = await previewAckAbsentRecovery(pool, evidence, nowMs);
  if (!preview.eligible) return { ...preview, applied: false as const };
  if (authorization !== "AUTHORIZE_STRIKE_ACK_ABSENT_TERMINAL_CORRECTION") {
    return { ...preview, applied: false as const, reason: "production_correction_not_authorized" };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locked = (await client.query(`SELECT state, terminal, filled_hundredths::text, exchange_order_id
      FROM v13_production_intent WHERE id=$1 AND account_id=$2 FOR UPDATE`, [evidence.intentId, evidence.accountId])).rows[0];
    if (!locked) throw new Error("intent_missing");
    if (locked.terminal === true && locked.state === "TERMINAL") {
      await client.query("COMMIT");
      return { ...preview, applied: true as const, reason: "already_terminal", writesAuthorized: false as const };
    }
    if ((locked.state !== "DISPATCHED" && locked.state !== "UNKNOWN") || locked.filled_hundredths !== "0" || locked.exchange_order_id) {
      throw new Error("intent_changed");
    }
    const account = (await client.query("SELECT cash_micros::text, reserved_micros::text FROM v13_production_account WHERE id=$1 FOR UPDATE", [evidence.accountId])).rows[0];
    if (!account || account.reserved_micros !== "0" || account.cash_micros !== preview.before.cashMicros) throw new Error("financial_invariant_changed");
    await client.query("UPDATE v13_production_intent SET state='TERMINAL', terminal=true WHERE id=$1 AND account_id=$2", [evidence.intentId, evidence.accountId]);
    const payload = {
      reason: ACK_ABSENT_AFTER_FINAL_SETTLEMENT, intentId: evidence.intentId, clientOrderId: evidence.clientOrderId,
      ordersSubmitted: 0, cashChanged: false, fillsChanged: false, realizedPnlChanged: false,
    };
    await client.query(`INSERT INTO v13_production_observation(id, account_id, kind, payload, digest, observed_at)
      VALUES($1,$2,'STRIKE_ACK_ABSENT_RECOVERY',$3::jsonb,$4,now())
      ON CONFLICT (id) DO NOTHING`,
    [`strike-recovery-${evidence.intentId}`, evidence.accountId, JSON.stringify(payload), digest(payload)]);
    await client.query("COMMIT");
    return { ...preview, applied: true as const, writesAuthorized: false as const };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
