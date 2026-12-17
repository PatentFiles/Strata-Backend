import {unresolvedEconomicExposureSQL} from "./economicExitDischargeScope";
import {canonical, digest, type Request, type Snapshot} from "../v13-production/types";
import type {OwnedKalshiRead} from "./personalExchangeRead";
import type {RecoveryHoldScope} from "./unknownEntryRecoveryHold";

type Row = Record<string, unknown>;
const row = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const pairMember = (value: unknown, expected: number) => value === expected || value === String(expected);

function matchesPair(record: Row): boolean {
  return pairMember(record.subaccount ?? record.subaccount_number, 1) &&
    (record.subaccount_number === undefined || pairMember(record.subaccount_number, 1)) &&
    pairMember(record.exchange_index, 2);
}

export type FillOrderGap = {orderId: string; market: string; fillDigests: string[]};

/** Called only for a complete scoped read refused at the mapper's fill_order stage. */
export function fillOrderGap(read: OwnedKalshiRead): FillOrderGap | null {
  if (read.historicalCoverageComplete !== true) return null;
  const orderIds = new Set(read.orders.map(order => String(row(order).order_id)));
  const orphanFills = read.fills.map(row).filter(fill => !orderIds.has(String(fill.order_id)));
  if (!orphanFills.length) return null;
  const {order_id: orderId, ticker: market} = orphanFills[0]!;
  if (typeof orderId !== "string" || !orderId || typeof market !== "string" || !market ||
      orphanFills.some(fill => fill.order_id !== orderId || fill.ticker !== market || !matchesPair(fill))) return null;
  return {orderId, market, fillDigests: orphanFills.map(digest).sort()};
}

export type AcknowledgedEntry = {request: Request; orderId: string};
type Queryable = {query(sql: string, params: unknown[]): Promise<{rows: Row[]}>};

/** Read the sole persisted acknowledgment in the already-held owner scope. */
export async function readAcknowledgedEntry(db: Queryable, scope: RecoveryHoldScope,
  gap: FillOrderGap): Promise<AcknowledgedEntry | null> {
  const result = await db.query(`SELECT i.request, i.client_order_id, i.market, i.side, i.exchange_order_id,
      o.payload, o.digest
    FROM public.v13_production_intent i
    JOIN public.v13_production_account a ON a.id=i.account_id
    JOIN public.v13_production_observation o ON o.account_id=i.account_id
      AND o.kind='POST_ATTEMPT' AND o.payload->>'id'=i.id
    WHERE i.account_id=$1 AND i.id=$2 AND a.owner_user_id=$3::uuid AND a.key_fingerprint=$4
      AND a.subaccount=1 AND a.exchange_index=2 AND i.kind='ENTRY' AND i.state='UNKNOWN'
      AND i.terminal=false AND i.dispatch_at IS NOT NULL AND i.filled_hundredths=0
      AND NOT EXISTS (SELECT 1 FROM public.v13_production_intent other WHERE other.account_id=i.account_id
        AND other.id<>i.id AND other.state IN ('PREPARED','DISPATCHED','UNKNOWN')
        ${unresolvedEconomicExposureSQL('other.account_id','other.client_order_id','other.kind')})
    LIMIT 2`, [scope.accountId, scope.intentId, scope.ownerId, scope.keyFingerprint]);
  if (result.rows.length !== 1) return null;
  const found = result.rows[0]!;
  const payload = row(found.payload);
  const request = row(found.request);
  const orderId = payload.acknowledgedOrderId;
  if (typeof orderId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(orderId) || orderId !== gap.orderId ||
      payload.id !== scope.intentId || payload.outcome !== "GET_RECONCILIATION_REQUIRED" ||
      payload.clientOrderId !== found.client_order_id ||
      digest(payload) !== found.digest || (found.exchange_order_id !== null && found.exchange_order_id !== orderId) ||
      typeof request.clientOrderId !== "string" || !request.clientOrderId || request.clientOrderId !== found.client_order_id ||
      request.market !== gap.market || request.market !== found.market || request.side !== found.side ||
      (request.side !== "YES" && request.side !== "NO") ||
      request.action !== "BUY" || request.reduceOnly !== false || request.timeInForce !== "IOC") return null;
  return {request: found.request as Request, orderId};
}

export function acknowledgedEntryGapStillMissing(read: OwnedKalshiRead, gap: FillOrderGap,
  entry: AcknowledgedEntry): boolean {
  const missing = fillOrderGap(read);
  return missing !== null && canonical(missing) === canonical(gap) &&
    !read.orders.some(order => row(order).client_order_id === entry.request.clientOrderId);
}

/** The same scan must contain the original fills and a unique terminal order
 * verified by the ordinary mapper against the persisted IOC request. */
export function acknowledgedEntryGapResolved(read: OwnedKalshiRead, snapshot: Snapshot, gap: FillOrderGap,
  entry: AcknowledgedEntry): boolean {
  const orders = snapshot.orders.filter(order =>
    order.orderId === entry.orderId || order.request.clientOrderId === entry.request.clientOrderId);
  const order = orders[0];
  const orderRow = read.orders.map(row).find(candidate => candidate.order_id === entry.orderId);
  const fills = read.fills.map(row).filter(fill => String(fill.order_id) === entry.orderId);
  const fillDigests = new Set(fills.map(digest));
  return read.historicalCoverageComplete === true && !!orderRow && matchesPair(orderRow) &&
    orders.length === 1 && order?.orderId === entry.orderId && order.terminal &&
    canonical(order.request) === canonical(entry.request) &&
    fills.every(fill => fill.order_id === entry.orderId && matchesPair(fill)) &&
    gap.fillDigests.every(hash => fillDigests.has(hash));
}
