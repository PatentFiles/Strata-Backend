import {CLASS_HASH, CLASS_SET, matchesClassTerms} from "../v13ClassIocTerms";
import {canonical, digest, money, type Snapshot} from "./types";
import type {Account, ReconciliationIntent} from "./ledger";
import type {DirectEvaluation} from "./directEntrySource";
import type {ClassExecutionCeiling} from "../v13ClassIocTerms";

export const SETTLEMENT_CASH_VISIBILITY_WINDOW_MS = 8_000;

/**
 * Balance and history are separate signed reads. At market close the exact
 * winning payout can be visible while both positions still agree on OPEN.
 * This predicate only permits rolling the entire poll back. It cannot book a
 * payout, issue a receipt, release capital, unfreeze an account or allow entry.
 * Do not start a new timer on each poll or process boot.
 */
export function possibleEarlyCredit(
  a: Account, snapshot: Snapshot, nowMs: number, openingCash: bigint,
  i: ReconciliationIntent, position: {market:string;side:string;quantity_hundredths:string}
): boolean {
  try {
    const q = money(position.quantity_hundredths);
    if (q <= 0n || money(snapshot.cashMicros) !== openingCash + q * 10_000n ||
        money(a.cash_micros) !== openingCash || money(a.reserved_micros) !== 0n ||
        !a.commissioned || !a.cash_precision_verified || a.blocked_reason !== null ||
        !a.owner_user_id || !a.reconciled_at || !a.evidence_digest ||
        !Number.isSafeInteger(nowMs) || !Number.isSafeInteger(snapshot.observedAtMs) ||
        !(a.reconciled_at.getTime() < snapshot.observedAtMs && nowMs - a.reconciled_at.getTime() <= 15_000))
      return false;
    const source = i.decision?.source as DirectEvaluation | undefined;
    const ceiling = i.decision?.executionCeiling as ClassExecutionCeiling | undefined;
    const hold = a.owner_held_policy as {policyHash?:string} | null;
    if (!source || !ceiling || !hold || !i.direct_source_id || i.account_id !== a.id ||
        i.kind !== "ENTRY" || i.state !== "TERMINAL" || !i.terminal || !i.exchange_order_id ||
        money(i.filled_hundredths) !== q || money(i.reserved_micros) !== 0n ||
        i.market !== position.market || i.side !== position.side ||
        i.request.action !== "BUY" || i.request.timeInForce !== "IOC" || i.request.reduceOnly !== false ||
        i.request.market !== i.market || i.request.side !== i.side || i.client_order_id !== i.request.clientOrderId ||
        typeof i.request.contracts !== "number" || !Number.isSafeInteger(i.request.contracts) || BigInt(i.request.contracts) * 100n !== q ||
        source.id !== i.direct_source_id || source.account_id !== a.id || source.owner_user_id !== a.owner_user_id ||
        source.evaluation_source !== "direct_live_v1" || source.execution_environment !== "LIVE_OBSERVATION" ||
        source.market_ticker !== i.market || source.bot_strategy_id !== undefined ||
        source.direction !== (i.side === "YES" ? "UP" : "DOWN") || !source.qualifying_trigger ||
        source.strategy_parameter_set_id !== CLASS_SET || source.strategy_parameter_hash !== CLASS_HASH ||
        !matchesClassTerms(ceiling, source.signal, source.entry_offer) ||
        i.request.limitMicros !== ceiling.executionCeilingMicros ||
        ceiling.accountId !== a.id || ceiling.ownerId !== a.owner_user_id || ceiling.policyId !== a.policy_id ||
        ceiling.policyHash !== i.policy_hash || hold.policyHash !== i.policy_hash ||
        canonical(i.decision?.identity) !== canonical({subaccount:Number(a.subaccount),exchangeIndex:Number(a.exchange_index),keyFingerprint:a.key_fingerprint}) ||
        i.capability_digest !== digest({id:i.id,request:i.request,decision:i.decision,
          policyHash:i.policy_hash,fee:i.fee_fingerprint})) return false;

    const close = source.market_close_ms, open = source.market_open_ms;
    const evaluation = Date.parse(source.evaluated_at);
    if (!Number.isSafeInteger(open) || !Number.isSafeInteger(close) || close - open !== 900_000 ||
        !i.dispatch_at || !(open <= evaluation && evaluation <= i.dispatch_at.getTime() &&
          i.dispatch_at.getTime() < close && i.dispatch_at.getTime() <= a.reconciled_at.getTime()) ||
        snapshot.observedAtMs < close || nowMs < snapshot.observedAtMs ||
        nowMs - close >= SETTLEMENT_CASH_VISIBILITY_WINDOW_MS) return false;

    // The caller already verified identity, coverage, exact position equality,
    // every historical fill digest and order attribution under account locks.
    if (snapshot.settlements.some(s => s.market === i.market) ||
        snapshot.orders.some(o => !o.terminal)) return false;
    const orders = snapshot.orders.filter(o => o.orderId === i.exchange_order_id);
    if (orders.length !== 1 || money(orders[0]!.filledHundredths) !== q ||
        canonical(orders[0]!.request) !== canonical(i.request)) return false;
    let filled = 0n;
    for (const f of snapshot.fills) {
      if (f.market !== i.market) continue;
      if (f.orderId !== i.exchange_order_id || f.clientOrderId !== i.client_order_id ||
          f.action !== "BUY" || f.side !== i.side || money(f.quantityHundredths) <= 0n) return false;
      filled += money(f.quantityHundredths);
    }
    return filled === q;
  } catch {
    // Corrupt or incomplete persisted inputs can never receive a deferral.
    return false;
  }
}
