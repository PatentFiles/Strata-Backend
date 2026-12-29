import type { FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity, Snapshot } from "../../v13-production/types";
import { strikeExecutionAuthorized } from "./activation";
import { evaluate, type Snapshot as StrikeSnapshot } from "./engine";
import type { OrderIntent } from "./lifecycle";
import { MemoryStrikeCustody } from "./memoryCustody";
import { STRIKE } from "./spec";

export type StrikeCycleResult = {
  authorized: boolean;
  evaluated: boolean;
  reserved: boolean;
  dispatched: boolean;
  submitted: boolean;
  reconciled: boolean;
  intentId: string | null;
  reason: string;
  ordersSubmitted: number;
  reconciliationReason?: string;
};

function refused(reason: string): StrikeCycleResult {
  return { authorized: false, evaluated: false, reserved: false, dispatched: false, submitted: false,
    reconciled: false, intentId: null, reason, ordersSubmitted: 0 };
}

/** One authorized cycle: evaluate, reserve, claim, dispatch before submit,
 * recover acknowledgment from the snapshot, and reconcile. Disabled production
 * returns before any financial write. */
export async function runStrikeMemoryCycle(input: {
  snapshot: StrikeSnapshot;
  implementationHash: string;
  custody: MemoryStrikeCustody;
  exchange: Exchange;
  identity: Identity;
  holder: string;
  fence: number;
  fees: FeeEvidence;
  parentId?: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<StrikeCycleResult> {
  if (!strikeExecutionAuthorized(input.env ?? process.env)) return refused("STRIKE_LIVE_DISABLED");
  input.custody.assertFence(input.holder, input.fence);
  const decision = evaluate(input.snapshot, input.implementationHash);
  if (!decision.intent) return { ...refused(decision.observation.reason), authorized: true, evaluated: true };
  const prepared = input.custody.prepare(input.snapshot.scope, decision.intent, input.fees, input.parentId ?? input.custody.openPosition()?.id ?? null, input.holder, input.fence);
  const claimed = input.custody.claimDispatch(prepared.id, input.holder, input.fence);
  if (!claimed) return { authorized: true, evaluated: true, reserved: true, dispatched: false, submitted: false, reconciled: false, intentId: prepared.id, reason: "CLAIM_ALREADY_USED", ordersSubmitted: 0 };
  let orderId: string | undefined;
  try {
    const ack = await input.exchange.submit(prepared.request, async () => {
      input.custody.assertFence(input.holder, input.fence);
    });
    orderId = ack.orderId;
    if (orderId) input.custody.recordAck(prepared.id, orderId);
  } catch {
    input.custody.markUnknown(prepared.id);
  }
  const accountSnap = await input.exchange.snapshot(input.identity, 0);
  // Missing acknowledgment is recovered only from exchange history. The same
  // client order id is never submitted again.
  const seen = accountSnap.orders.find(order => order.request.clientOrderId === prepared.request.clientOrderId);
  if (!seen && !orderId) input.custody.markUnknown(prepared.id);
  if (seen) input.custody.applySnapshot(accountSnap);
  return {
    authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
    reconciled: Boolean(seen), intentId: prepared.id,
    reason: seen ? "RECONCILED" : "ACK_UNKNOWN",
    ordersSubmitted: 1,
  };
}

export function strikeRuntimeIdentity() {
  return { strategyId: STRIKE.id, version: STRIKE.version, executionAuthority: "NONE" as const };
}

export type { OrderIntent, Snapshot };
