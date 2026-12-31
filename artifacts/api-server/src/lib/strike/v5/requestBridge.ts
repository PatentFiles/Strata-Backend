import { createHash } from "node:crypto";
import { planV5, type OrderSnapshot, type V5Plan } from "./opportunity";
import { encodeV5Order, type V5OrderRequest } from "./venueOrders";

/**
 * Bind one V5 mathematical decision to a Kalshi V2 wire candidate.
 *
 * This is not an exchange submission permit. A production adapter must
 * independently prove owner selection, strategy version, immutable fee/market
 * evidence, full ledger funding, lease fencing, idempotent persisted claim,
 * and fresh book terms immediately before invoking any transport.
 */
export type V5WireCandidate = {
  version: "WARREN_V5_WIRE_CANDIDATE_1";
  implementationDigest: string;
  expectedNetMicros: number|null;
  request: V5OrderRequest;
  orderBody: ReturnType<typeof encodeV5Order>;
  executionAuthority: "NONE";
};
export function buildV5WireCandidate(snapshot: OrderSnapshot, decision: V5Plan): V5WireCandidate {
  if (!["BUY_IOC","QUOTE_MAKER","SELL_IOC"].includes(decision.action))
    throw new Error("v5_no_orderable_decision");
  const fresh = planV5(snapshot);
  if (JSON.stringify(decision) !== JSON.stringify(fresh)) {
    throw new Error("v5_decision_drift_before_wire");
  }
  if (fresh.action === "ABSTAIN" || fresh.action === "CANCEL_MAKER")
    throw new Error("v5_not_orderable");
  const isSell = fresh.action === "SELL_IOC";
  if (isSell && (!snapshot.held || snapshot.held.side !== fresh.side ||
    snapshot.held.contracts !== fresh.quantityContracts)) {
    throw new Error("v5_reduce_only_ownership_unverified");
  }
  if (!isSell && snapshot.held) throw new Error("v5_open_position");
  const requestedHundredths = fresh.quantityContracts * 100;
  if (!Number.isSafeInteger(requestedHundredths) || requestedHundredths < 100) {
    throw new Error("v5_wire_quantity_invalid");
  }
  // One immutable V13-compatible UUID wire ID per strategy decision, so
  // the original account intent/position/event ledger can own every fill.
  const rawId = createHash("sha256").update(JSON.stringify({version:"v5.0.0",
    account: snapshot.accountBinding, market: fresh.market,
    decisionId: fresh.clientOrderId, action: fresh.action,
    price: fresh.priceMicros, quantity: fresh.quantityContracts})).digest("hex");
  const clientOrderId = "v13p-" + rawId.slice(0,8) + "-" + rawId.slice(8,12) +
    "-4" + rawId.slice(13,16) + "-8" + rawId.slice(17,20) + "-" + rawId.slice(20,32);
  const request: V5OrderRequest = {
    market: fresh.market, side: fresh.side,
    action: isSell ? "SELL" : "BUY",
    mode: fresh.action === "QUOTE_MAKER" ? "POST_ONLY_GTC" : "IOC",
    priceMicros: fresh.priceMicros,
    quantityHundredths: requestedHundredths,
    clientOrderId,
    bestYesBidMicros: snapshot.yes.bidMicros,
    bestYesAskMicros: snapshot.yes.askMicros,
    decisionAtMs: snapshot.nowMs,
    bookObservedAtMs: snapshot.bookObservedAtMs,
    closeMs: snapshot.closeMs,
  };
  const orderBody = encodeV5Order(request,snapshot.nowMs);
  // The canonical bytes bind every entry condition. No order ID is retimed
  // or changed after the venue's one-use final check.
  const implementationDigest = createHash("sha256")
    .update(JSON.stringify({strategy:"warren-v5",decision,request,orderBody}))
    .digest("hex");
  return { version:"WARREN_V5_WIRE_CANDIDATE_1",implementationDigest,
    expectedNetMicros:fresh.expectedNetMicros,request,orderBody,
    executionAuthority:"NONE" };
}
