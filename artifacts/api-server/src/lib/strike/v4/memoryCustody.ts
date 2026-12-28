import { randomUUID } from "node:crypto";
import { fillCash, type FeeEvidence } from "../../warren-value/v3/fees";
import { cashReservation } from "./cashReservation";
import type { Fill, Request, Snapshot } from "../../v13-production/types";
import { requestQuantityHundredths } from "../../v13-production/requestQuantity";
import type { LifecycleScope, OrderIntent } from "./lifecycle";
import { PARAMETER_HASH, STRIKE, digest } from "./spec";
import { productionRequest } from "./wire";

type IntentRow = {
  id: string; kind: "ENTRY" | "EXIT"; parentId: string | null; request: Request;
  state: "PREPARED" | "DISPATCHED" | "UNKNOWN" | "TERMINAL";
  reservedMicros: bigint; filledHundredths: bigint; terminal: boolean;
  exchangeOrderId: string | null; claimed: boolean;
};

/** In-process custody used only by isolated tests. Production uses PostgreSQL. */
export class MemoryStrikeCustody {
  cashMicros: bigint;
  reservedMicros = 0n;
  kill = false;
  stop = false;
  fence = 0;
  holder: string | null = null;
  intents: IntentRow[] = [];
  positions = new Map<string, { market: string; side: "YES" | "NO"; quantity: bigint; basis: bigint; pnl: bigint }>();
  events: { kind: string; cashDelta: bigint; pnl: bigint }[] = [];
  posts = 0;
  constructor(cashMicros: bigint) { this.cashMicros = cashMicros; }

  start(holder: string) {
    this.fence += 1;
    this.holder = holder;
    return this.fence;
  }
  stopWorker(holder: string) {
    if (this.holder === holder) this.holder = null;
  }
  assertFence(holder: string, fence: number) {
    if (this.holder !== holder || this.fence !== fence) throw new Error("strike_worker_fence_mismatch");
  }

  prepare(scope: LifecycleScope, intent: OrderIntent, fees: FeeEvidence, parentId: string | null, holder: string, fence: number) {
    this.assertFence(holder, fence);
    if (this.kill) throw new Error("strike_kill_switch");
    if (this.stop && intent.action === "BUY") throw new Error("strike_stop");
    if (this.intents.some(row => !row.terminal)) throw new Error("strike_unresolved_intent");
    const request = productionRequest(scope, intent);
    if (this.intents.some(row => row.request.clientOrderId === request.clientOrderId)) throw new Error("strike_duplicate_client_order");
    const reserve = intent.action === "BUY"
      ? BigInt(cashReservation(fees, "IOC", intent.priceMicros, intent.centicontracts).allInMicros) : 0n;
    if (intent.action === "BUY" && this.cashMicros - this.reservedMicros < reserve) throw new Error("strike_insufficient_cash");
    const id = randomUUID();
    this.intents.push({
      id, kind: intent.action === "BUY" ? "ENTRY" : "EXIT", parentId, request,
      state: "PREPARED", reservedMicros: reserve, filledHundredths: 0n, terminal: false,
      exchangeOrderId: null, claimed: true,
    });
    if (intent.action === "BUY") {
      this.reservedMicros += reserve;
      this.positions.set(id, { market: intent.market, side: intent.side, quantity: 0n, basis: 0n, pnl: 0n });
    }
    return { id, request, reservedMicros: String(reserve), decisionDigest: digest({ scope, intent, strategy: STRIKE.id, parameterHash: PARAMETER_HASH }) };
  }

  claimDispatch(id: string, holder: string, fence: number) {
    this.assertFence(holder, fence);
    const row = this.intents.find(item => item.id === id);
    if (!row || row.state !== "PREPARED" || !row.claimed) return false;
    row.state = "DISPATCHED";
    this.posts += 1;
    return true;
  }

  markUnknown(id: string) {
    const row = this.intents.find(item => item.id === id);
    if (row && row.state === "DISPATCHED") row.state = "UNKNOWN";
  }

  recordAck(id: string, orderId: string) {
    const row = this.intents.find(item => item.id === id);
    if (!row) throw new Error("strike_intent_missing");
    if (row.exchangeOrderId && row.exchangeOrderId !== orderId) throw new Error("strike_ack_conflict");
    row.exchangeOrderId = orderId;
  }

  applySnapshot(snapshot: Snapshot) {
    for (const order of snapshot.orders) {
      const row = this.intents.find(item => item.request.clientOrderId === order.request.clientOrderId);
      if (!row) throw new Error("strike_unattributed_order");
      if (row.state === "PREPARED") throw new Error("strike_prepared_order_on_exchange");
      row.exchangeOrderId = order.orderId;
      if (order.terminal) { row.terminal = true; row.state = "TERMINAL"; }
    }
    for (const fill of snapshot.fills) this.applyFill(fill);
    for (const settlement of snapshot.settlements) {
      const entry = [...this.positions.entries()].find(([, pos]) => pos.market === settlement.market && pos.side === settlement.side && pos.quantity > 0n);
      if (!entry) continue;
      const [id, pos] = entry;
      if (pos.quantity !== BigInt(settlement.quantityHundredths)) throw new Error("strike_settlement_quantity_mismatch");
      const payout = BigInt(settlement.payoutMicros);
      const pnl = payout - pos.basis;
      this.cashMicros += payout;
      pos.pnl += pnl;
      pos.quantity = 0n;
      pos.basis = 0n;
      this.events.push({ kind: "SETTLEMENT", cashDelta: payout, pnl });
      const intent = this.intents.find(item => item.id === id);
      if (intent) { this.reservedMicros -= intent.reservedMicros; intent.reservedMicros = 0n; }
    }
    if (BigInt(snapshot.cashMicros) !== this.cashMicros) throw new Error("strike_cash_mismatch");
  }

  private applyFill(fill: Fill) {
    if (this.events.some(event => event.kind === `FILL:${fill.id}`)) return;
    const row = this.intents.find(item => item.request.clientOrderId === fill.clientOrderId);
    if (!row) throw new Error("strike_unattributed_fill");
    const qty = BigInt(fill.quantityHundredths);
    const gross = BigInt(fill.grossMicros);
    const fee = BigInt(fill.feeMicros);
    if (gross !== qty * BigInt(fill.priceMicros) / 100n) throw new Error("strike_fill_amount_invalid");
    row.filledHundredths += qty;
    if (row.filledHundredths > requestQuantityHundredths(row.request)) throw new Error("strike_overfill");
    if (row.kind === "ENTRY") {
      const pos = this.positions.get(row.id)!;
      const release = gross + fee;
      if (release > row.reservedMicros) throw new Error("strike_reservation_exceeded");
      row.reservedMicros -= release;
      this.reservedMicros -= release;
      this.cashMicros -= gross + fee;
      pos.quantity += qty;
      pos.basis += gross + fee;
      this.events.push({ kind: `FILL:${fill.id}`, cashDelta: -(gross + fee), pnl: 0n });
    } else {
      const pos = this.positions.get(row.parentId!)!;
      if (qty > pos.quantity) throw new Error("strike_exit_not_owned");
      const basis = pos.basis * qty / pos.quantity;
      const pnl = gross - fee - basis;
      this.cashMicros += gross - fee;
      pos.quantity -= qty;
      pos.basis -= basis;
      pos.pnl += pnl;
      this.events.push({ kind: `FILL:${fill.id}`, cashDelta: gross - fee, pnl });
    }
    if (row.terminal && row.kind === "ENTRY") {
      const pos = this.positions.get(row.id)!;
      if (pos.quantity === 0n && row.reservedMicros > 0n) {
        this.reservedMicros -= row.reservedMicros;
        row.reservedMicros = 0n;
      }
    }
  }

  openPosition() {
    for (const [id, pos] of this.positions) {
      if (pos.quantity > 0n) return { id, ...pos };
    }
    return null;
  }
}

export function modeledFillFee(fees: FeeEvidence, action: "BUY" | "SELL", priceMicros: number, quantityHundredths: number) {
  return fillCash(fees, "IOC", action, priceMicros, quantityHundredths);
}
