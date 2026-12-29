import { unresolvedEconomicExposureSQL } from "./economicExitDischargeScope";

/** Display projection only. Reverse the net ledger cash movements belonging to
 * incomplete trades, so entry debits and partial exits do not look like a final
 * loss or profit. Funding still changes the balance immediately. Execution and
 * stake validation continue to use actual cash minus actual reservations.
 *
 * Use inside the owner-scoped account SELECT: all sums share its MVCC snapshot.
 * Indexed account/parent/position joins avoid scanning the observation journal.
 */
export function settledTradingBalanceJoinSql(): string {
  return `LEFT JOIN LATERAL (
    WITH pending_entries AS MATERIALIZED (
      SELECT entry.id FROM public.v13_production_intent entry
      LEFT JOIN public.v13_production_position position
        ON position.id=entry.id AND position.account_id=entry.account_id
      WHERE entry.account_id=a.id AND entry.kind='ENTRY'
        AND (entry.terminal IS NOT TRUE OR entry.reserved_micros<>0
          OR position.quantity_hundredths>0
          OR EXISTS (SELECT 1 FROM public.v13_production_intent child
            WHERE child.account_id=entry.account_id AND child.parent_id=entry.id
              AND (child.terminal IS NOT TRUE OR child.reserved_micros<>0)
              ${unresolvedEconomicExposureSQL("child.account_id","child.client_order_id","child.kind")}))
    ), pending_intents AS (
      SELECT id FROM pending_entries
      UNION ALL
      SELECT child.id FROM public.v13_production_intent child
      JOIN pending_entries entry ON child.parent_id=entry.id
      WHERE child.account_id=a.id
    )
    SELECT (SELECT count(*)::text FROM pending_entries) AS pending_trade_count,
      coalesce(sum(event.cash_delta_micros),0)::text AS pending_trade_cash_delta_micros
    FROM public.v13_production_event event
    JOIN pending_intents pending ON pending.id=event.intent_id
    WHERE event.account_id=a.id
  ) settled_display ON true`;
}

export function settledTradingBalanceProjection(cash: unknown, pendingDelta: unknown, count: unknown) {
  const unknown = { settledTradingBalanceCents: null, settledTradingBalanceMicros: null, pendingTradeCount: null };
  if (typeof cash !== "string" || !/^\d{1,20}$/.test(cash) ||
      typeof pendingDelta !== "string" || !/^-?\d{1,20}$/.test(pendingDelta) ||
      typeof count !== "string" || !/^\d{1,9}$/.test(count)) return unknown;
  const micros = BigInt(cash) - BigInt(pendingDelta);
  const cents = Number(micros / 10_000n);
  if (micros < 0n || !Number.isSafeInteger(cents)) return unknown;
  return { settledTradingBalanceCents: cents, settledTradingBalanceMicros: String(micros), pendingTradeCount: Number(count) };
}
