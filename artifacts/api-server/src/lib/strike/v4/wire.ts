import type { Request } from "../../v13-production/types";
import type { LifecycleScope, OrderIntent } from "./lifecycle";
import { digest, STRIKE } from "./spec";

/** Wire-compatible client order id. Research journals keep the sv4 identity.
 * The existing production encoder accepts only v13p UUIDs, so STRIKE derives
 * that id deterministically and stores the strategy identity on the decision. */
export function wireClientOrderId(scope: LifecycleScope, intent: OrderIntent): string {
  const hex = digest({ strategyId: STRIKE.id, version: STRIKE.version, scope, intent });
  return `v13p-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function productionRequest(scope: LifecycleScope, intent: OrderIntent): Request {
  if (intent.mode !== "IOC") throw new Error("strike_passive_orders_not_qualified");
  if (intent.centicontracts % 100 !== 0 || intent.centicontracts < 100) throw new Error("strike_quantity_invalid");
  const clientOrderId = wireClientOrderId(scope, intent);
  if (intent.action === "BUY") {
    return {
      market: intent.market, side: intent.side, action: "BUY", limitMicros: intent.priceMicros,
      timeInForce: "IOC", reduceOnly: false, clientOrderId, contracts: intent.centicontracts / 100,
    };
  }
  return {
    market: intent.market, side: intent.side, action: "SELL", limitMicros: intent.priceMicros,
    timeInForce: "IOC", reduceOnly: true, clientOrderId,
    quantityVersion: "EXIT_HUNDREDTHS_V1", quantityHundredths: String(intent.centicontracts),
  };
}

