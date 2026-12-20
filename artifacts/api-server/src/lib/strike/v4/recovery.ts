/** Deterministic recovery for dispatched intents. Never resends an order. */
export type LocalIntent = {
  id: string;
  clientOrderId: string;
  state: string;
  terminal: boolean;
  exchangeOrderId: string | null;
  filledHundredths: string;
  kind: "ENTRY" | "EXIT";
};

export type ExchangeOrderHit = {
  clientOrderId: string;
  orderId: string | null;
  status: string | null;
  filledHundredths: string | null;
  fills: number;
};

export type RecoveryClass =
  | "ACKNOWLEDGED"
  | "UNACKNOWLEDGED_SUBMISSION"
  | "UNFILLED_IOC"
  | "CANCELED"
  | "STALE_DISPATCH_AFTER_SETTLEMENT"
  | "REQUIRES_RECOVERY";

export function classifyDispatchedIntent(local: LocalIntent, hit: ExchangeOrderHit | null, marketFinalized: boolean, positionFlat: boolean): {
  classification: RecoveryClass;
  resend: false;
  proposedTerminal: boolean;
  reason: string;
} {
  if (local.state !== "DISPATCHED" && local.state !== "UNKNOWN") {
    return { classification: "REQUIRES_RECOVERY", resend: false, proposedTerminal: false, reason: "intent_not_dispatched" };
  }
  if (!hit) {
    if (marketFinalized && positionFlat && local.filledHundredths === "0" && !local.exchangeOrderId) {
      return {
        classification: "STALE_DISPATCH_AFTER_SETTLEMENT",
        resend: false,
        proposedTerminal: true,
        reason: "ACK_ABSENT_AFTER_FINAL_SETTLEMENT",
      };
    }
    return { classification: "UNACKNOWLEDGED_SUBMISSION", resend: false, proposedTerminal: false, reason: "exchange_order_absent" };
  }
  const status = (hit.status ?? "").toLowerCase();
  if (hit.fills > 0 || (hit.filledHundredths && hit.filledHundredths !== "0")) {
    return { classification: "ACKNOWLEDGED", resend: false, proposedTerminal: false, reason: "exchange_fill_present" };
  }
  if (status === "canceled" || status === "cancelled") {
    return { classification: "CANCELED", resend: false, proposedTerminal: true, reason: "exchange_canceled_unfilled" };
  }
  if (status === "executed" || hit.orderId) {
    if (marketFinalized && positionFlat && (hit.filledHundredths === "0" || hit.filledHundredths === "0.00")) {
      return { classification: "UNFILLED_IOC", resend: false, proposedTerminal: true, reason: "ioc_unfilled_market_final" };
    }
    return { classification: "ACKNOWLEDGED", resend: false, proposedTerminal: false, reason: "exchange_order_present" };
  }
  return { classification: "REQUIRES_RECOVERY", resend: false, proposedTerminal: false, reason: "exchange_state_unproven" };
}

/** Idempotent local proposal. Production writes remain separately authorized. */
export function proposeTerminalCorrection(local: LocalIntent, hit: ExchangeOrderHit | null, marketFinalized: boolean, positionFlat: boolean) {
  const classified = classifyDispatchedIntent(local, hit, marketFinalized, positionFlat);
  return {
    intentId: local.id,
    clientOrderId: local.clientOrderId,
    ...classified,
    writesAuthorized: false as const,
    cashChanged: false as const,
    reservationChanged: false as const,
  };
}
