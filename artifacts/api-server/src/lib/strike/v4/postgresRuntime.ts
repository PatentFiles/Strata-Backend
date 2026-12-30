import type { FeeEvidence } from "../../warren-value/v3/fees";
import { canonical, requireProof, type Exchange, type Identity } from "../../v13-production/types";
import { STRIKE } from "./spec";
import { strikeExecutionAuthorized } from "./activation";
import { evaluate, type Snapshot as StrikeSnapshot } from "./engine";
import { PostgresStrikeCustody, type StrikeEconomicEvidence } from "./postgresCustody";
import { classifyCustodyObligation, classifyDispatchedIntent } from "./recovery";
import {
  loadRecoveryProgress, nextRecoveryProgress, recoveryRetryDue, saveRecoveryProgress,
} from "./recoveryProgress";
import type { StrikeCycleResult } from "./runtime";

function refused(reason: string): StrikeCycleResult {
  return { authorized: false, evaluated: false, reserved: false, dispatched: false, submitted: false,
    reconciled: false, intentId: null, reason, ordersSubmitted: 0 };
}

export async function runStrikePostgresCycle(input: {
  snapshot: StrikeSnapshot;
  implementationHash: string;
  custody: PostgresStrikeCustody;
  exchange: Exchange;
  identity: Identity;
  fees: FeeEvidence;
  parentId?: string | null;
  nowMs: number;
  now?: () => number;
  economicEvidence?: StrikeEconomicEvidence;
  env?: NodeJS.ProcessEnv;
}): Promise<StrikeCycleResult> {
  const now = input.now ?? Date.now;
  if (!strikeExecutionAuthorized(input.env ?? process.env)) return refused("STRIKE_LIVE_DISABLED");
  const decision = evaluate(input.snapshot, input.implementationHash);
  if (!decision.intent) return { ...refused(decision.observation.reason), authorized: true, evaluated: true };
  const parent = input.parentId ?? null;
  if (decision.intent.action === "SELL" && !parent) throw new Error("strike_exit_parent_required");
  if (!input.custody.holder || !input.custody.fence) await input.custody.claimFence("strike-worker");
  const prepared = await input.custody.prepare(input.snapshot.scope, decision.intent, input.fees, parent,
    input.nowMs, input.economicEvidence, now, { snapshot: input.snapshot, implementationHash: input.implementationHash },
    decision.decisionEconomics);
  const claimed = await input.custody.markDispatched(prepared.id, now());
  if (!claimed) return { authorized: true, evaluated: true, reserved: true, dispatched: false, submitted: false, reconciled: false, intentId: prepared.id, reason: "CLAIM_ALREADY_USED", ordersSubmitted: 0 };
  const pinned = decision.intent;
  const economicOrder = (intent: NonNullable<typeof decision.intent>) => ({
    action: intent.action, market: intent.market, side: intent.side, mode: intent.mode,
    priceMicros: intent.priceMicros, centicontracts: intent.centicontracts,
  });
  const dispatched = await input.custody.dispatchPrepared({
    id: prepared.id, exchange: input.exchange, economicEvidence: input.economicEvidence, now,
    revalidate() {
      requireProof(strikeExecutionAuthorized(input.env ?? process.env), "STRIKE_LIVE_DISABLED");
      const current = structuredClone(input.snapshot);
      // Only evaluation time advances. The original book, BRTI, fee, risk and
      // assumption observation timestamps retain their true ages.
      current.market.settlement.nowMs = now();
      let checked: ReturnType<typeof evaluate>;
      try {
        checked = evaluate(current, input.implementationHash);
      } catch (error) {
        // The original decision accepted this exact reconstructed book.
        // Classify only a proven clock expiry in the pre-send callback.
        // Never restamp the quote, widen the deadline, or resend this ID.
        const book = decision.observation.sources.find(s => s.kind === "BOOK");
        if (error instanceof Error && error.message === "strike_book_invalid" && book &&
            current.market.settlement.nowMs - Math.min(book.observedMs, book.receivedMs) > STRIKE.maxBookAgeMs) {
          throw new Error("BOOK_EXPIRED_BEFORE_SEND");
        }
        throw error;
      }
      requireProof(checked.intent && canonical(economicOrder(checked.intent)) === canonical(economicOrder(pinned)),
        "strike_final_order_changed_or_expired");
    },
  });
  if (!dispatched.submitted) return {
    authorized: true, evaluated: true, reserved: false, dispatched: false, submitted: false,
    reconciled: false, intentId: prepared.id, reason: dispatched.reason ?? "FINAL_CHECK_REFUSED", ordersSubmitted: 0,
  };
  // POST has already crossed its durable dispatch boundary. A slow or internally
  // inconsistent first GET cannot erase that fact or authorize another POST.
  // Keep the original intent/reservation and let signed recovery retry the read.
  try {
    // A validated POST receipt can precede publication in personal orders
    // and fills. Give that read a short head start without repeating the POST
    // or increasing the number of signed requests. Unknown sends read now.
    if (dispatched.orderId) {
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const exchangeSnap = await input.exchange.snapshot(input.identity, 0);
    requireProof(exchangeSnap.complete && exchangeSnap.authenticated &&
      exchangeSnap.identity.subaccount === input.identity.subaccount &&
      exchangeSnap.identity.exchangeIndex === input.identity.exchangeIndex &&
      exchangeSnap.identity.keyFingerprint === input.identity.keyFingerprint,
      "strike_post_submit_history_unverified");
    const seen = exchangeSnap.orders.find(order => order.request.clientOrderId === prepared.request.clientOrderId);
    if (!seen) {
      await input.custody.markUnknown(prepared.id);
      // UNKNOWN custody keeps the reservation locked. A real venue ID
      // acknowledges receipt only. It is not evidence of a fill or cancellation.
      if (dispatched.orderId) return {
        authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
        reconciled: false, intentId: prepared.id, reason: "RECONCILIATION_PENDING",
        reconciliationReason: "acknowledged_order_not_in_history", ordersSubmitted: 1,
      };
    } else {
      requireProof(!dispatched.orderId || seen.orderId === dispatched.orderId,
        "strike_receipt_order_mismatch");
      await input.custody.reconcile(exchangeSnap, now());
    }
    return {
      authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
      reconciled: Boolean(seen), intentId: prepared.id,
      reason: seen ? "RECONCILED" : "ACK_UNKNOWN", ordersSubmitted: 1,
    };
  } catch (error) {
    const reconciliationReason = error instanceof Error && /^[a-z][a-z0-9_]{0,127}$/.test(error.message)
      ? error.message : "signed_reconciliation_read_failed";
    return {
      authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
      reconciled: false, intentId: prepared.id, reason: "RECONCILIATION_PENDING",
      reconciliationReason, ordersSubmitted: 1,
    };
  }
}

async function publicMarketFinalized(market: string): Promise<boolean | null> {
  try {
    const response = await fetch(`https://external-api.kalshi.com/trade-api/v2/markets/${encodeURIComponent(market)}`, {
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) return null;
    const body = await response.json() as { market?: { status?: string } };
    const status = body.market?.status;
    if (status === "finalized" || status === "settled") return true;
    if (typeof status === "string") return false;
    return null;
  } catch {
    return null;
  }
}

export type StrikeRecoveryResult = StrikeCycleResult & {
  classification: string | null;
  lookupResult: string | null;
  recoveryMarket: string | null;
  clientOrderId: string | null;
  createdAtMs: number | null;
  reservedMicros: string | null;
  attempts: number;
  lastLookupAtMs: number | null;
  nextRetryAtMs: number | null;
  lookupSkipped: boolean;
};

function recoveryResult(base: StrikeCycleResult, extra: Partial<StrikeRecoveryResult> = {}): StrikeRecoveryResult {
  return {
    classification: null, lookupResult: null, recoveryMarket: null, clientOrderId: null, createdAtMs: null,
    reservedMicros: null, attempts: 0, lastLookupAtMs: null, nextRetryAtMs: null, lookupSkipped: false,
    ...base, ...extra,
  };
}

/** Restart recovery reads exchange history for an unresolved intent. It never
 * submits or resubmits an order. */
export async function recoverStrikePostgresDispatch(input: {
  custody: PostgresStrikeCustody;
  exchange: Exchange;
  identity: Identity;
  nowMs: number;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  currentMarket?: string | null;
  marketFinalized?: boolean | null;
}): Promise<StrikeRecoveryResult> {
  const now = input.now ?? Date.now;
  if (!strikeExecutionAuthorized(input.env ?? process.env)) return recoveryResult(refused("STRIKE_LIVE_DISABLED"));
  await input.custody.claimFence("strike-recovery");
  const open = await input.custody.unresolved();
  if (!open) return recoveryResult({ authorized: true, evaluated: false, reserved: false, dispatched: false, submitted: false, reconciled: true, intentId: null, reason: "NO_UNRESOLVED_INTENT", ordersSubmitted: 0 });
  const createdAtMs = open.created_at ? new Date(open.created_at).getTime() : null;
  const previous = await loadRecoveryProgress(input.custody.pool, input.custody.accountId, open.id);
  if (!recoveryRetryDue(previous, input.nowMs) && previous) {
    return recoveryResult({
      authorized: true, evaluated: false, reserved: true, dispatched: open.state === "DISPATCHED" || open.state === "UNKNOWN",
      submitted: false, reconciled: false, intentId: open.id, reason: previous.lastResult, ordersSubmitted: 0,
    }, {
      classification: previous.classification, lookupResult: previous.lookupResult, recoveryMarket: open.market ?? null,
      clientOrderId: open.client_order_id, createdAtMs, reservedMicros: open.reserved_micros ?? null,
      attempts: previous.attempts, lastLookupAtMs: previous.lastLookupAtMs, nextRetryAtMs: previous.nextRetryAtMs, lookupSkipped: true,
    });
  }
  let exchangeSnap;
  try {
    exchangeSnap = await input.exchange.snapshot(input.identity, 0);
  } catch {
    const progress = await saveRecoveryProgress(input.custody.pool, input.custody.accountId, nextRecoveryProgress(previous, {
      intentId: open.id, clientOrderId: open.client_order_id, nowMs: input.nowMs, result: "LOOKUP_FAILED",
      lookupResult: "TEMPORARY_LOOKUP_FAILURE", classification: "AMBIGUOUS_EXCHANGE_SUBMISSION",
    }));
    return recoveryResult({
      authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: false,
      intentId: open.id, reason: "LOOKUP_FAILED", ordersSubmitted: 0,
    }, {
      classification: progress.classification, lookupResult: progress.lookupResult, recoveryMarket: open.market ?? null,
      clientOrderId: open.client_order_id, createdAtMs, reservedMicros: open.reserved_micros ?? null,
      attempts: progress.attempts, lastLookupAtMs: progress.lastLookupAtMs, nextRetryAtMs: progress.nextRetryAtMs,
    });
  }
  const identityMismatch = exchangeSnap.identity.subaccount !== input.identity.subaccount
    || exchangeSnap.identity.exchangeIndex !== input.identity.exchangeIndex
    || exchangeSnap.identity.keyFingerprint !== input.identity.keyFingerprint;
  if (!exchangeSnap.complete || !exchangeSnap.authenticated || identityMismatch) {
    const lookupResult = identityMismatch ? "IDENTITY_MISMATCH" : "INCOMPLETE_PAGINATION";
    const progress = await saveRecoveryProgress(input.custody.pool, input.custody.accountId, nextRecoveryProgress(previous, {
      intentId: open.id, clientOrderId: open.client_order_id, nowMs: input.nowMs, result: "LOOKUP_FAILED",
      lookupResult, classification: "AMBIGUOUS_EXCHANGE_SUBMISSION",
    }));
    return recoveryResult({
      authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: false,
      intentId: open.id, reason: "LOOKUP_FAILED", ordersSubmitted: 0,
    }, {
      classification: progress.classification, lookupResult: progress.lookupResult, recoveryMarket: open.market ?? null,
      clientOrderId: open.client_order_id, createdAtMs, reservedMicros: open.reserved_micros ?? null,
      attempts: progress.attempts, lastLookupAtMs: progress.lastLookupAtMs, nextRetryAtMs: progress.nextRetryAtMs,
    });
  }
  const seen = exchangeSnap.orders.find(order => order.request.clientOrderId === open.client_order_id);
  const held = await input.custody.held();
  const account = await input.custody.ledger.readAccount();
  if (!seen) {
    // A matching signed order needs no public settlement lookup. A public
    // timeout must never slow down booking a fill that is already visible.
    const marketFinalized = input.marketFinalized ?? (open.market ? await publicMarketFinalized(open.market) : null);
    await input.custody.markUnknown(open.id);
    const classified = classifyDispatchedIntent({
      id: open.id, clientOrderId: open.client_order_id, state: open.state === "DISPATCHED" ? "DISPATCHED" : "UNKNOWN",
      terminal: false, exchangeOrderId: open.exchange_order_id, filledHundredths: String(open.filled_hundredths ?? "0"),
      kind: open.kind === "ENTRY" ? "ENTRY" : "EXIT",
    }, null, marketFinalized === true, !held);
    const classification = classifyCustodyObligation({
      terminal: false, kind: open.kind === "ENTRY" ? "ENTRY" : "EXIT", market: open.market ?? "",
      currentMarket: input.currentMarket ?? null, heldMarket: held?.market ?? null, exchangeOrderPresent: false,
      marketFinalized: marketFinalized === true, positionFlat: !held, reservedMicros: String(account.reserved_micros),
    });
    const reason = open.exchange_order_id
      ? (marketFinalized === true ? "RECONCILIATION_REQUIRED" : "RECONCILIATION_PENDING")
      : classified.proposedTerminal && String(account.reserved_micros) === "0" && String(open.reserved_micros ?? "0") === "0"
        ? "ACK_ABSENT_AFTER_FINAL_SETTLEMENT" : "ACK_UNKNOWN";
    const progress = await saveRecoveryProgress(input.custody.pool, input.custody.accountId, nextRecoveryProgress(previous, {
      intentId: open.id, clientOrderId: open.client_order_id, nowMs: input.nowMs, result: reason,
      lookupResult: open.exchange_order_id ? "RECEIPT_AWAITING_HISTORY" : "AUTHORITATIVE_ABSENCE", classification,
    }));
    return recoveryResult({
      authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: false,
      intentId: open.id, reason, ordersSubmitted: 0,
    }, {
      classification, lookupResult: progress.lookupResult, recoveryMarket: open.market ?? null,
      clientOrderId: open.client_order_id, createdAtMs, reservedMicros: String(account.reserved_micros),
      attempts: progress.attempts, lastLookupAtMs: progress.lastLookupAtMs, nextRetryAtMs: progress.nextRetryAtMs,
    });
  }
  if (!open.request || seen.request.clientOrderId !== open.client_order_id) throw new Error("strike_recovery_identity_mismatch");
  try {
    requireProof(!open.exchange_order_id || seen.orderId === open.exchange_order_id,
      "strike_receipt_order_mismatch");
    await input.custody.reconcile(exchangeSnap, now());
  } catch {
    const progress = await saveRecoveryProgress(input.custody.pool, input.custody.accountId, nextRecoveryProgress(previous, {
      intentId: open.id, clientOrderId: open.client_order_id, nowMs: input.nowMs, result: "RECONCILIATION_REQUIRED",
      lookupResult: open.exchange_order_id && seen.orderId !== open.exchange_order_id ? "RECEIPT_MISMATCH" : "ORDER_FOUND",
      classification: open.kind === "ENTRY" ? "CURRENT_UNRESOLVED_ENTRY" : "CURRENT_UNRESOLVED_EXIT",
    }));
    return recoveryResult({
      authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: false,
      intentId: open.id, reason: "RECONCILIATION_REQUIRED", ordersSubmitted: 0,
    }, {
      classification: progress.classification, lookupResult: progress.lookupResult, recoveryMarket: open.market ?? null,
      clientOrderId: open.client_order_id, createdAtMs, reservedMicros: open.reserved_micros ?? null,
      attempts: progress.attempts, lastLookupAtMs: progress.lastLookupAtMs, nextRetryAtMs: progress.nextRetryAtMs,
    });
  }
  const progress = await saveRecoveryProgress(input.custody.pool, input.custody.accountId, nextRecoveryProgress(previous, {
    intentId: open.id, clientOrderId: open.client_order_id, nowMs: input.nowMs, result: "RECOVERED",
    lookupResult: "ORDER_FOUND", classification: open.kind === "ENTRY" ? "CURRENT_UNRESOLVED_ENTRY" : "CURRENT_UNRESOLVED_EXIT",
  }));
  return recoveryResult({
    authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: true,
    intentId: open.id, reason: "RECOVERED", ordersSubmitted: 0,
  }, {
    classification: progress.classification, lookupResult: progress.lookupResult, recoveryMarket: open.market ?? null,
    clientOrderId: open.client_order_id, createdAtMs, reservedMicros: open.reserved_micros ?? null,
    attempts: progress.attempts, lastLookupAtMs: progress.lastLookupAtMs, nextRetryAtMs: progress.nextRetryAtMs,
  });
}
