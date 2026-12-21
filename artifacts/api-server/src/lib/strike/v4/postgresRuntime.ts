import type { FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { strikeExecutionAuthorized } from "./activation";
import { evaluate, type Snapshot as StrikeSnapshot } from "./engine";
import { PostgresStrikeCustody } from "./postgresCustody";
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
  env?: NodeJS.ProcessEnv;
}): Promise<StrikeCycleResult> {
  if (!strikeExecutionAuthorized(input.env ?? process.env)) return refused("STRIKE_LIVE_DISABLED");
  const decision = evaluate(input.snapshot, input.implementationHash);
  if (!decision.intent) return { ...refused(decision.observation.reason), authorized: true, evaluated: true };
  const parent = input.parentId ?? null;
  if (decision.intent.action === "SELL" && !parent) throw new Error("strike_exit_parent_required");
  if (!input.custody.holder || !input.custody.fence) await input.custody.claimFence("strike-worker");
  const prepared = await input.custody.prepare(input.snapshot.scope, decision.intent, input.fees, parent, input.nowMs);
  const claimed = await input.custody.markDispatched(prepared.id, input.nowMs);
  if (!claimed) return { authorized: true, evaluated: true, reserved: true, dispatched: false, submitted: false, reconciled: false, intentId: prepared.id, reason: "CLAIM_ALREADY_USED", ordersSubmitted: 0 };
  try {
    const ack = await input.exchange.submit(prepared.request, async () => {
      const row = await input.custody.intent(prepared.id);
      if (!row || row.state !== "DISPATCHED") throw new Error("strike_dispatch_fence");
    });
    if (ack.orderId) await input.custody.recordAck(prepared.id, ack.orderId);
  } catch {
    await input.custody.markUnknown(prepared.id);
  }
  const exchangeSnap = await input.exchange.snapshot(input.identity, 0);
  const seen = exchangeSnap.orders.find(order => order.request.clientOrderId === prepared.request.clientOrderId);
  if (!seen) await input.custody.markUnknown(prepared.id);
  else await input.custody.reconcile(exchangeSnap, input.nowMs);
  return {
    authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
    reconciled: Boolean(seen), intentId: prepared.id,
    reason: seen ? "RECONCILED" : "ACK_UNKNOWN",
    ordersSubmitted: 1,
  };
}

/** Restart recovery reads exchange history for an unresolved intent. It never
 * submits or resubmits an order. */
export async function recoverStrikePostgresDispatch(input: {
  custody: PostgresStrikeCustody;
  exchange: Exchange;
  identity: Identity;
  nowMs: number;
  env?: NodeJS.ProcessEnv;
}): Promise<StrikeCycleResult> {
  if (!strikeExecutionAuthorized(input.env ?? process.env)) return refused("STRIKE_LIVE_DISABLED");
  await input.custody.claimFence("strike-recovery");
  const open = await input.custody.unresolved();
  if (!open) return { authorized: true, evaluated: false, reserved: false, dispatched: false, submitted: false, reconciled: true, intentId: null, reason: "NO_UNRESOLVED_INTENT", ordersSubmitted: 0 };
  const exchangeSnap = await input.exchange.snapshot(input.identity, 0);
  const seen = exchangeSnap.orders.find(order => order.request.clientOrderId === open.client_order_id);
  if (!seen) {
    await input.custody.markUnknown(open.id);
    return { authorized: true, evaluated: false, reserved: true, dispatched: open.state === "DISPATCHED" || open.state === "UNKNOWN", submitted: false, reconciled: false, intentId: open.id, reason: "ACK_UNKNOWN", ordersSubmitted: 0 };
  }
  if (!open.request || seen.request.clientOrderId !== open.client_order_id) throw new Error("strike_recovery_identity_mismatch");
  await input.custody.reconcile(exchangeSnap, input.nowMs);
  return { authorized: true, evaluated: false, reserved: true, dispatched: true, submitted: false, reconciled: true, intentId: open.id, reason: "RECOVERED", ordersSubmitted: 0 };
}
