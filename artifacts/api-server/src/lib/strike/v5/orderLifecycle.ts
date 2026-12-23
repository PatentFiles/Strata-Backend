import { createHash } from "node:crypto";
import { canonical } from "../../warren-value/v3/spec";

/**
 * Warren V5 owner-scoped maker order lifecycle.
 *
 * This module is pure: all inputs must already have been authenticated to the
 * exact venue account. The database adapter is responsible for transactional
 * compare-and-swap persistence, idempotent event inserts, and reservation
 * conservation. Never use an HTTP write acknowledgment as fill or finality.
 */
export type V5Side = "YES" | "NO";
export type V5OrderMode = "POST_ONLY_GTC" | "IOC";
export type V5OrderPhase =
  | "PREPARED" | "SUBMISSION_UNKNOWN" | "RESTING" | "PARTIAL"
  | "CANCEL_CLAIMED" | "CANCEL_UNKNOWN" | "TERMINAL_UNRECONCILED"
  | "TERMINAL_RECONCILED";
export type V5OrderRecord = {
  version: "V5_ORDER_1";
  accountBinding: string;
  policyHash: string;
  ownerId: string;
  accountId: string;
  intentId: string;
  clientOrderId: string;
  exchangeOrderId: string | null;
  market: string;
  side: V5Side;
  action: "BUY" | "SELL";
  mode: V5OrderMode;
  priceMicros: number;
  requestedHundredths: number;
  filledHundredths: number;
  observedFillIds: readonly string[];
  // Immutable digest per fill ID: detects exchange-history rewrites after reconciliation.
  observedFillDigests: Readonly<Record<string,string>>;
  reservationMicros: string;
  phase: V5OrderPhase;
  revision: number;
  cancelAttemptCount: 0 | 1;
  closeMs: number;
  createdMs: number;
  lastObservedMs: number;
};
export type V5VenueFill = {
  id: string; clientOrderId: string; orderId: string;
  market: string; side: V5Side; action: "BUY" | "SELL";
  occurredAtMs: number; priceMicros: number; quantityHundredths: number;
  grossMicros: string; feeMicros: string;
};
export type V5VenueOrder = {
  orderId: string; clientOrderId: string; market: string;
  side: V5Side; action: "BUY" | "SELL"; status:
    "RESTING" | "PENDING" | "EXECUTED" | "CANCELED" | "EXPIRED";
  initialHundredths: number; filledHundredths: number; remainingHundredths: number;
  priceMicros: number;
};
export type V5AuthenticatedSnapshot = {
  accountBinding: string;
  ownerId: string;
  accountId: string;
  complete: true;
  authenticated: true;
  historyExhaustiveFromMs: number;
  observedAtMs: number;
  order: V5VenueOrder | null;
  fills: readonly V5VenueFill[];
  cashMicros: string;
  cashExact: true;
};
export type V5ReconcileOutcome = {
  state: V5OrderRecord;
  newFills: readonly V5VenueFill[];
  decision: "MISSING_ORDER_UNKNOWN" | "ACTIVE" | "TERMINAL_WITH_POSITION" | "TERMINAL_NO_POSITION";
  releasesReservation: boolean;
  requiresAccountingReconciliation: true;
};
const safe = (s: string) => /^[A-Za-z0-9._:-]{1,128}$/.test(s);
const money = (s: string) => /^(0|[1-9][0-9]{0,19})$/.test(s);
const uint = (v: number) => Number.isSafeInteger(v) && v >= 0;
const fail = (reason: string): never => { throw new Error("warren_v5_" + reason); };
export function validRecord(s: V5OrderRecord) {
  if (s.version !== "V5_ORDER_1" ||
    !/^[a-f0-9]{64}$/.test(s.accountBinding) ||
    !/^[a-f0-9]{64}$/.test(s.policyHash) ||
    !safe(s.intentId) || !safe(s.clientOrderId) ||
    !safe(s.accountId) || !safe(s.ownerId) ||
    (s.exchangeOrderId !== null && !safe(s.exchangeOrderId)) ||
    !/^KXBTC15M-/.test(s.market) ||
    !["YES", "NO"].includes(s.side) || !["BUY", "SELL"].includes(s.action) ||
    !["POST_ONLY_GTC", "IOC"].includes(s.mode) ||
    !uint(s.priceMicros) || s.priceMicros === 0 || s.priceMicros >= 1_000_000 ||
    !uint(s.requestedHundredths) || s.requestedHundredths === 0 ||
    !uint(s.filledHundredths) || s.filledHundredths > s.requestedHundredths ||
    !money(s.reservationMicros) ||
    !["PREPARED","SUBMISSION_UNKNOWN","RESTING","PARTIAL","CANCEL_CLAIMED",
      "CANCEL_UNKNOWN","TERMINAL_UNRECONCILED","TERMINAL_RECONCILED"].includes(s.phase) ||
    !uint(s.cancelAttemptCount) || s.cancelAttemptCount > 1 ||
    !uint(s.revision) || !uint(s.closeMs) || !uint(s.createdMs) ||
    !uint(s.lastObservedMs) || s.lastObservedMs < s.createdMs || s.createdMs >= s.closeMs ||
    !Array.isArray(s.observedFillIds) || s.observedFillIds.some(id => !safe(id)) ||
    new Set(s.observedFillIds).size !== s.observedFillIds.length ||
    !s.observedFillDigests || typeof s.observedFillDigests !== "object" ||
    Object.keys(s.observedFillDigests).length !== s.observedFillIds.length ||
    s.observedFillIds.some(id => !/^[a-f0-9]{64}$/.test(s.observedFillDigests[id] ?? "")))
    fail("invalid_order_record");
  return s;
}
export function claimV5Cancel(input: V5OrderRecord, nowMs: number) {
  const s = validRecord(input);
  if (!uint(nowMs) || nowMs < s.createdMs) fail("cancel_time_invalid");
  if (s.mode !== "POST_ONLY_GTC" || s.phase === "TERMINAL_RECONCILED" ||
    s.phase === "TERMINAL_UNRECONCILED" || s.exchangeOrderId === null ||
    s.cancelAttemptCount !== 0) return { claim: false, state: s } as const;
  if (!["RESTING", "PARTIAL", "SUBMISSION_UNKNOWN"].includes(s.phase)) {
    return { claim: false, state: s } as const;
  }
  // Consume the one and only local cancel claim BEFORE the HTTP DELETE.
  // The database must commit this revision before any network request.
  return { claim: true, state: { ...s, cancelAttemptCount: 1 as const,
    phase: "CANCEL_CLAIMED" as const, revision: s.revision + 1 } } as const;
}
export function cancelOutcomeUnknown(s: V5OrderRecord) {
  validRecord(s);
  if (s.phase !== "CANCEL_CLAIMED") fail("cancel_not_claimed");
  return { ...s, phase: "CANCEL_UNKNOWN" as const, revision: s.revision + 1 };
}
export function reconcileV5Order(s: V5OrderRecord, e: V5AuthenticatedSnapshot): V5ReconcileOutcome {
  validRecord(s);
  if (!e || e.complete !== true || e.authenticated !== true || e.cashExact !== true ||
    e.accountBinding !== s.accountBinding || e.ownerId !== s.ownerId ||
    e.accountId !== s.accountId || !money(e.cashMicros) ||
    !uint(e.historyExhaustiveFromMs) || e.historyExhaustiveFromMs > s.createdMs ||
    !uint(e.observedAtMs) || e.observedAtMs < s.createdMs ||
    e.observedAtMs < s.lastObservedMs || !Array.isArray(e.fills)) fail("untrusted_or_incomplete_snapshot");
  if (!e.order) {
    if (e.fills.length) fail("missing_order_with_fills");
    return { state: s, newFills: [], decision: "MISSING_ORDER_UNKNOWN",
      releasesReservation: false, requiresAccountingReconciliation: true };
  }
  const o = e.order;
  if (!safe(o.orderId) || !safe(o.clientOrderId) ||
    o.clientOrderId !== s.clientOrderId ||
    (s.exchangeOrderId !== null && s.exchangeOrderId !== o.orderId) ||
    o.market !== s.market || o.side !== s.side || o.action !== s.action ||
    o.priceMicros !== s.priceMicros || o.initialHundredths !== s.requestedHundredths ||
    !uint(o.remainingHundredths) || !uint(o.filledHundredths) ||
    o.remainingHundredths + o.filledHundredths > o.initialHundredths ||
    o.filledHundredths < s.filledHundredths ||
    !["RESTING","PENDING","EXECUTED","CANCELED","EXPIRED"].includes(o.status)) {
    fail("venue_order_identity_or_quantity_mismatch");
  }
  const fills = new Map<string,V5VenueFill>();
  let sum = 0;
  for (const f of e.fills) {
    if (!safe(f.id) || !safe(f.orderId) || !safe(f.clientOrderId) ||
      f.clientOrderId !== s.clientOrderId || f.orderId !== o.orderId ||
      f.market !== s.market || f.side !== s.side || f.action !== s.action ||
      !uint(f.quantityHundredths) || f.quantityHundredths === 0 ||
      !uint(f.priceMicros) || f.priceMicros === 0 || f.priceMicros >= 1_000_000 ||
      (s.action === "BUY" ? f.priceMicros > s.priceMicros : f.priceMicros < s.priceMicros) ||
      !uint(f.occurredAtMs) || f.occurredAtMs < s.createdMs ||
      f.occurredAtMs >= s.closeMs || !money(f.grossMicros) || !money(f.feeMicros) ||
      // The venue cash/fee authority must attest these values. Never infer fees.
      !Number.isSafeInteger(Number(f.grossMicros)) || !Number.isSafeInteger(Number(f.feeMicros))) {
      fail("unverified_fill");
    }
    if (fills.has(f.id)) {
      if (JSON.stringify(fills.get(f.id)) !== JSON.stringify(f)) fail("conflicting_duplicate_fill");
      continue;
    }
    const recordedDigest = s.observedFillDigests[f.id];
    const currentDigest = createHash("sha256").update(canonical(f)).digest("hex");
    if (recordedDigest && recordedDigest !== currentDigest) fail("changed_historical_fill_evidence");
    fills.set(f.id,f);
    sum += f.quantityHundredths;
  }
  if (sum !== o.filledHundredths || sum < s.filledHundredths ||
    s.observedFillIds.some(id => !fills.has(id))) fail("fill_history_gap_or_quantity_mismatch");
  const terminal = ["EXECUTED","CANCELED","EXPIRED"].includes(o.status);
  if (o.status === "EXECUTED" && o.filledHundredths !== s.requestedHundredths)
    fail("incomplete_executed_order");
  if (o.status === "RESTING" && o.remainingHundredths === 0) fail("resting_without_quantity");
  if (terminal && o.remainingHundredths !== 0) fail("terminal_with_remaining_quantity");
  if (s.phase === "TERMINAL_RECONCILED" && !terminal) fail("terminal_order_reopened");
  const newFills = [...fills.values()].filter(f=>!s.observedFillIds.includes(f.id));
  if (s.phase === "TERMINAL_RECONCILED" && newFills.length)
    fail("late_fill_after_final_account_reconciliation");
  // Terminal order evidence proves no more fills *of this order*, but does
  // not prove a flat account; the separate financial ledger must reconcile
  // cash, holdings, settlement and reservations before a new order can start.
  const phase: V5OrderPhase = terminal ?
    (s.phase === "TERMINAL_RECONCILED" ? "TERMINAL_RECONCILED" : "TERMINAL_UNRECONCILED") :
    s.cancelAttemptCount ? "CANCEL_UNKNOWN" : sum ? "PARTIAL" : "RESTING";
  const changed = phase !== s.phase || s.exchangeOrderId !== o.orderId ||
    s.filledHundredths !== o.filledHundredths || newFills.length > 0 ||
    e.observedAtMs !== s.lastObservedMs;
  return { state: { ...s, exchangeOrderId: o.orderId, filledHundredths: sum,
      observedFillIds: [...fills.keys()].sort(),
      observedFillDigests: Object.fromEntries([...fills.entries()].map(([key,value]) =>
        [key,createHash("sha256").update(canonical(value)).digest("hex")])), phase,
      lastObservedMs: e.observedAtMs, revision: s.revision + Number(changed) },
    newFills, decision: !terminal ? "ACTIVE" : sum ? "TERMINAL_WITH_POSITION" : "TERMINAL_NO_POSITION",
    releasesReservation: false, requiresAccountingReconciliation: true };
}
export function markV5FinanciallyReconciled(
  s: V5OrderRecord, proof: { accountBinding: string; policyHash: string; ownerId: string; accountId: string;
    availableCashMicros: string; reservedMicros: string; openExposureHundredths: string;
    fillHistoryDigest: string; observedAtMs: number; ledgerRevision: number;
    complete: true; }
): V5OrderRecord {
  validRecord(s);
  if (s.phase !== "TERMINAL_UNRECONCILED" ||
    proof.complete !== true || proof.accountBinding !== s.accountBinding ||
    proof.policyHash !== s.policyHash ||
    proof.ownerId !== s.ownerId || proof.accountId !== s.accountId ||
    !money(proof.availableCashMicros) || !money(proof.reservedMicros) ||
    !money(proof.openExposureHundredths) ||
    proof.fillHistoryDigest !== digestV5OrderState(s) ||
    !uint(proof.ledgerRevision) || proof.ledgerRevision === 0 || !uint(proof.observedAtMs) ||
    proof.observedAtMs < s.lastObservedMs) fail("financial_reconciliation_missing");
  // A held position does not constitute a flat account. Do not reset a
  // per-market stake until full settlement/exit and account conservation.
  if (BigInt(proof.openExposureHundredths) > 0n ||
    BigInt(proof.reservedMicros) > 0n) fail("account_not_flat");
  return { ...s, phase: "TERMINAL_RECONCILED", lastObservedMs: proof.observedAtMs,
    revision: s.revision + 1 };
}
export function digestV5OrderState(s: V5OrderRecord) {
  validRecord(s);
  return createHash("sha256").update(canonical(s)).digest("hex");
}
