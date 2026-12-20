import { encodeProductionOrder } from "../../v13-production/transport";
import type { LifecycleScope, OrderIntent } from "./lifecycle";
import { productionRequest } from "./wire";

export function encodeStrikeOrder(scope: LifecycleScope, intent: OrderIntent) {
  return encodeProductionOrder(productionRequest(scope, intent));
}
