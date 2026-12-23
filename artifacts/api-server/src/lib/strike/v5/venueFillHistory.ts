import { createHash } from "node:crypto";
import { canonical } from "../../warren-value/v3/spec";
import type { V5OrderRecord, V5VenueFill } from "./orderLifecycle";

/**
 * Authenticated Kalshi fill-history decoding and complete cursor collection.
 * History completeness is NOT proof of account cash/position reconciliation.
 * Everything here is data-only; there are no financial writes or trade permits.
 */
export type KalshiFillPage = { fills: unknown[]; cursor: string };

const id = (s: unknown): s is string =>
  typeof s === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(s);

function usdMicros(s: unknown): bigint {
  if (typeof s !== "string" || !/^(?:0|[1-9]\d{0,10})(?:\.\d{1,6})?$/.test(s))
    throw new Error("v5_fill_invalid_fixed_point_dollars");
  const [whole, fraction = ""] = s.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0") || "0");
}
function hundredths(s: unknown): number {
  if (typeof s !== "string" || !/^(?:0|[1-9]\d{0,7})\.\d{2}$/.test(s))
    throw new Error("v5_fill_invalid_fixed_point_count");
  const [whole, fraction] = s.split(".");
  const n = BigInt(whole!) * 100n + BigInt(fraction!);
  if (n <= 0n || n > 100_000_000n) throw new Error("v5_fill_invalid_contract_quantity");
  return Number(n);
}
export function normalizeKalshiV5Fill(raw: unknown, order: V5OrderRecord): V5VenueFill {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("v5_fill_invalid_shape");
  const f = raw as Record<string, unknown>;
  if (!id(f.fill_id) || f.trade_id !== f.fill_id ||
    f.order_id !== order.exchangeOrderId || f.ticker !== order.market ||
    f.market_ticker !== order.market ||
    f.exchange_index !== 2 ||
    (f.subaccount_number !== undefined && f.subaccount_number !== null &&
      f.subaccount_number !== 1) || typeof f.is_taker !== "boolean") {
    throw new Error("v5_fill_provider_owner_order_scope_invalid");
  }
  const expectedOutcome = order.action === "BUY" ? order.side :
    order.side === "YES" ? "NO" : "YES";
  if (f.outcome_side !== expectedOutcome.toLowerCase() ||
    f.book_side !== (expectedOutcome === "YES" ? "bid" : "ask") ||
    (order.mode === "POST_ONLY_GTC" && f.is_taker)) {
    throw new Error("v5_fill_direction_or_mode_mismatch");
  }
  const quantityHundredths = hundredths(f.count_fp);
  const yes = usdMicros(f.yes_price_dollars);
  const no = usdMicros(f.no_price_dollars);
  const fees = usdMicros(f.fee_cost);
  if (yes <= 0n || no <= 0n || yes + no !== 1_000_000n)
    throw new Error("v5_fill_complement_price_invalid");
  const price = order.side === "YES" ? yes : no;
  if (price <= 0n || price >= 1_000_000n ||
    (order.action === "BUY" ? price > BigInt(order.priceMicros) :
      price < BigInt(order.priceMicros))) {
    throw new Error("v5_fill_exceeds_original_limit");
  }
  const grossNumerator = price * BigInt(quantityHundredths);
  if (grossNumerator % 100n !== 0n)
    throw new Error("v5_fill_submicro_cash_unsupported");
  const gross = grossNumerator / 100n;
  if (gross > BigInt(Number.MAX_SAFE_INTEGER) ||
    fees > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("v5_fill_money_range");
  const at = typeof f.created_time === "string" ?
    Date.parse(f.created_time) : Number.NaN;
  if (!Number.isSafeInteger(at) ||
    at < order.createdMs || at >= order.closeMs)
    throw new Error("v5_fill_timestamp_missing_or_outside_market");
  return {
    id:f.fill_id, clientOrderId:order.clientOrderId,
    orderId:order.exchangeOrderId!,
    market:order.market,side:order.side,action:order.action,
    occurredAtMs:at, priceMicros:Number(price),
    quantityHundredths, grossMicros:String(gross),feeMicros:String(fees),
  };
}

/**
 * The page reader must be authenticated for the locked account subaccount.
 * A missing/ambiguous page, repeated cursor, bad fill, or too many pages
 * invalidates the ENTIRE result: no partially accepted history.
 */
export async function collectKalshiV5Fills(
  order: V5OrderRecord,
  readPage: (cursor: string | null) => Promise<KalshiFillPage>,
  maxPages = 64,
): Promise<{ historyComplete: true; fills: V5VenueFill[];
   pages: number; historyDigest: string; financiallyReconciled: false }> {
  if (!order.exchangeOrderId || !Number.isSafeInteger(maxPages) ||
    maxPages < 1 || maxPages > 64) throw new Error("v5_fill_reader_scope_invalid");
  let cursor: string | null = null;
  const visited = new Set<string>();
  const all = new Map<string,V5VenueFill>();
  for (let pages = 1; pages <= maxPages; pages++) {
    const response = await readPage(cursor);
    if (!response || !Array.isArray(response.fills) ||
      response.fills.length > 1000 || typeof response.cursor !== "string" ||
      response.cursor.length > 2048) throw new Error("v5_fill_history_page_invalid");
    for (const raw of response.fills) {
      const f = normalizeKalshiV5Fill(raw,order);
      const previous = all.get(f.id);
      if (previous && canonical(previous) !== canonical(f))
        throw new Error("v5_fill_conflicting_pages");
      all.set(f.id,f);
    }
    if (!response.cursor) {
      const fills = [...all.values()].sort((a,b) =>
        a.occurredAtMs - b.occurredAtMs || a.id.localeCompare(b.id));
      const historyDigest = createHash("sha256").update(canonical(fills)).digest("hex");
      return {historyComplete:true,fills,pages,historyDigest,financiallyReconciled:false};
    }
    if (visited.has(response.cursor))
      throw new Error("v5_fill_cursor_cycle");
    visited.add(response.cursor);
    cursor = response.cursor;
  }
  throw new Error("v5_fill_history_pagination_incomplete");
}
