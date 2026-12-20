import { proposeTerminalCorrection, type ExchangeOrderHit, type LocalIntent } from "./recovery";

export type HistoryOrder = {
  clientOrderId: string | null;
  orderId: string | null;
  status: string | null;
  filledHundredths: string | null;
  ticker: string | null;
};

export type HistoryFill = {
  clientOrderId: string | null;
  orderId: string | null;
  ticker: string | null;
};

/** Match one client order id across current and historical exchange pages.
 * Absence is reported only when every required page completed. */
export function matchDispatchHistory(input: {
  clientOrderId: string;
  market: string;
  orders: HistoryOrder[];
  fills: HistoryFill[];
  pagesComplete: boolean;
}): { hit: ExchangeOrderHit | null; pagesComplete: boolean; fillCount: number } {
  if (!input.pagesComplete) return { hit: null, pagesComplete: false, fillCount: 0 };
  const orders = input.orders.filter(row => row.clientOrderId === input.clientOrderId && (!row.ticker || row.ticker === input.market));
  const fills = input.fills.filter(row => row.clientOrderId === input.clientOrderId || (orders[0]?.orderId && row.orderId === orders[0].orderId));
  if (!orders.length && !fills.length) return { hit: null, pagesComplete: true, fillCount: 0 };
  const order = orders[0];
  return {
    pagesComplete: true,
    fillCount: fills.length,
    hit: {
      clientOrderId: input.clientOrderId,
      orderId: order?.orderId ?? fills[0]?.orderId ?? null,
      status: order?.status ?? null,
      filledHundredths: order?.filledHundredths ?? (fills.length ? "1" : "0"),
      fills: fills.length,
    },
  };
}

export function proposeFromHistory(local: LocalIntent, match: ReturnType<typeof matchDispatchHistory>, marketFinalized: boolean, positionFlat: boolean) {
  if (!match.pagesComplete) {
    return {
      intentId: local.id,
      clientOrderId: local.clientOrderId,
      classification: "REQUIRES_RECOVERY" as const,
      resend: false as const,
      proposedTerminal: false,
      reason: "exchange_history_incomplete",
      writesAuthorized: false as const,
      cashChanged: false as const,
      reservationChanged: false as const,
    };
  }
  return proposeTerminalCorrection(local, match.hit, marketFinalized, positionFlat);
}
