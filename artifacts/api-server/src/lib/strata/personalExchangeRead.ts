import { noteOwnedNetworkFailure, markFillOrderMiss, fillOrderFields } from './personalReadObservation';
import {rememberHistoryMappingFailure,historyMappingDiagnostic,type HistoryMappingStage} from './personalHistoryMappingDiagnostic';
// Do not import the application logger into this read-only mapper. Its bundled
// development transport starts worker threads even for an isolated parser test.
import {withMemberHistoryCredits,memberReadBudgetEnabled} from './kalshiMemberReadBudget';
import {dedicatedSignerFingerprint} from './commissioning';
import {historyLaneCredentialKey,inBoundedHistoryReadLane} from "./boundedHistoryReadLane";
import {prepareDirectPrecisionBounds} from "../directPrecisionCashBounds";
import {currentDirectAccountRoundingEvidence,type DirectAccountRoundingIdentity} from "./directAccountRoundingEvidence";
import type {MetadataCaptureManifest} from "./metadataCapture";
import {reportOwnedHistoryCapacity} from "./ownedHistoryCapacityDiagnostics";
import {ENTRY_CASH_RISK_VERSION,DIRECT_ENTRY_CASH_RISK_VERSION,cashRiskModelFingerprint,cashRiskFeeFingerprint} from "../v13EntryCashRisk";
import {requestQuantityHundredths} from "../v13-production/requestQuantity";
import { getScopedKalshiJson, KalshiApiError } from "../kalshiAccountClient";
import {ownedFeeFailure} from "./ownedFeeFailureDiagnostic";
import { verifyOwnedFeeMetadata } from "./ownedMarketFeeMetadata";
import { maximumEntryFeePerContractMicros, maximumExitFeePerContractMicros, maximumEntryCashDebitPerContractMicros } from "../microLiveEntryFees";
import { planV13IocEntry } from "../v13ExecutionPlanner";
import { canonical, digest, requireProof, type Identity, type MarketEvidence, type Request, type Snapshot } from "../v13-production/types";
import { marketEvidenceFromBook, parseKalshiOrderBook, readSubaccountSpendableCash } from "./personalMarketAdapter";

export const PERSONAL_KALSHI_HOST = "https://external-api.kalshi.com";
export const PERSONAL_MARKET_METADATA_HOST = "https://external-api.kalshi.com/trade-api/v2";

/** Personal-owned account identity is production-only. Do not let a generic
 * client/demo environment setting redirect protective reads to a different
 * account universe. Explicit injected readers remain available to sandboxes.
 * Preserve original transport identity, quota owner and cancellation signal.
 */
export const getOwnedProductionKalshiJson:typeof getScopedKalshiJson=(
 creds,path,query="",fetchImpl=fetch,_host,rateLimitOwnerId,externalSignal,
)=>getScopedKalshiJson(creds,path,query,fetchImpl,PERSONAL_KALSHI_HOST,rateLimitOwnerId,externalSignal);


const BALANCE_PATH = "/trade-api/v2/portfolio/balance";

/** Separate native-only fixed-scope balance transport; legacy readers unchanged. */
export function getStoppedBalanceObservationJson(
 creds:Parameters<typeof getScopedKalshiJson>[0],owner:string,signal:AbortSignal,
 observeBalanceFetchInvoked:()=>void,
):Promise<unknown>{
 return getScopedKalshiJson(creds,BALANCE_PATH,'?subaccount=1&exchange_index=2',
  undefined,PERSONAL_KALSHI_HOST,owner,signal,observeBalanceFetchInvoked);
}

const ORDER_PATH = "/trade-api/v2/portfolio/orders";
const FILL_PATH = "/trade-api/v2/portfolio/fills";
const POSITION_PATH = "/trade-api/v2/portfolio/positions";
const SETTLEMENT_PATH = "/trade-api/v2/portfolio/settlements";
const HISTORICAL_ORDER_PATH = "/trade-api/v2/historical/orders";
const HISTORICAL_FILL_PATH = "/trade-api/v2/historical/fills";
const PAIR_QUERY = "limit=200&subaccount=1&exchange_index=2";
const PAGE_CAP = 20;

/** Read unsettled and settled (non-archived) market inventory. Kalshi's
 * default positions read is unsettled-only; a fully reduced IOC can disappear
 * from that default view while order/fill history remains. Keep the
 * exchange's nonzero-position OR traded-count filter, and require complete
 * cursor pagination; a missing ticker STILL cannot be imputed as zero.
 */
export function ownedPositionHistoryQuery(cursor: string | null = null): string {
 return `?${PAIR_QUERY}&settlement_status=all&count_filter=position%2Ctotal_traded${cursor?`&cursor=${encodeURIComponent(cursor)}`:""}`;
}

/** No response body or secret is surfaced in release diagnostics. Every
 * category still blocks the signed account read; a 429 is not a reason to
 * resubmit another request inside this qualification attempt.
 */
export function classifyOwnedKalshiReadFailure(error:unknown):string{
 if(!(error instanceof KalshiApiError))return "kalshi_read_failed";
 if(error.type==="NOT_CONFIGURED")return "kalshi_read_signer_not_configured";
 if(error.type==="INVALID_CREDENTIALS")return "kalshi_read_signer_invalid";
 if(error.type==="NETWORK_ERROR")return "kalshi_read_network_unavailable";
 if(error.type==="HTTP_ERROR"){
  if(error.status===429)return "kalshi_read_rate_limited";
  if(error.status===401)return "kalshi_read_authentication_rejected";
  if(error.status===403)return "kalshi_read_permission_denied";
  if(typeof error.status==="number"&&error.status>=500&&error.status<=599)
    return "kalshi_read_provider_unavailable";
 }
 return "kalshi_read_failed";
}

export interface OwnedKalshiRead {
  /** Explicit archival coverage; absent is UNKNOWN for administrative recovery. */
  historicalCoverageComplete?: boolean;
  ok: true;
  observedAtMs: number;
  cashMicros: string;
  orders: unknown[];
  fills: unknown[];
  positions: unknown[];
  settlements: unknown[];
}

/** Both owner financial proofs take their own original timestamp. Only the
 * signed, account-scoped GET transport and bounded pagination are shared. */
export function readOwnerDischargeFeeds(ownerId:string,credentials:Parameters<typeof readOwnedKalshiFeeds>[0],
 observedAtMs:number,reader:typeof readOwnedKalshiFeeds=readOwnedKalshiFeeds,
 admission?:BoundedHistoryReadOptions["admission"]){
 const get:typeof getOwnedProductionKalshiJson=(material,path,query,fetchImpl,_host,_owner,signal)=>
  getOwnedProductionKalshiJson(material,path,query,fetchImpl,undefined,ownerId,signal);
 return reader(credentials,observedAtMs,get,{mode:"bounded_history_reads_v1",...(admission?{admission}:{})});
}

/** Authenticated Exchange Index 2 reads. A truncated page is a blocker, not an empty account. */
export type BoundedHistoryReadOptions = {mode:"bounded_history_reads_v1";signal?:AbortSignal;admission?:"per_request_recovery_v1"};
export async function readOwnedKalshiFeeds(
  creds: { keyId: string; privateKey: string },
  nowMs: number,
  get: typeof getScopedKalshiJson = getOwnedProductionKalshiJson,
  bounded?:BoundedHistoryReadOptions,
): Promise<OwnedKalshiRead | { ok: false; reason: string }> {
  if(bounded&&(bounded.mode!=="bounded_history_reads_v1"||(bounded.admission!==undefined&&bounded.admission!=="per_request_recovery_v1")))return {ok:false,reason:"bounded_history_mode_invalid"};
  const controller=bounded?new AbortController():null;
  const signal=controller?(bounded?.signal?AbortSignal.any([controller.signal,bounded.signal]):controller.signal):undefined;
  const laneKey=controller?historyLaneCredentialKey(creds.keyId):null;
  let failure:string|null=null;
  const fail=(reason:string)=>{if(!failure){failure=reason;controller?.abort(Error(reason));}};
  const onExternalAbort=()=>fail("kalshi_read_canceled");
  bounded?.signal?.addEventListener('abort',onExternalAbort,{once:true});
  if(bounded?.signal?.aborted)onExternalAbort();
  const timer=controller?setTimeout(()=>fail("kalshi_read_deadline_exceeded"),15000):null;
  const originalGet=get;
  if(signal)get=((...args:Parameters<typeof getScopedKalshiJson>)=>{
    signal.throwIfAborted();const supplied=args[6];args[6]=supplied?AbortSignal.any([signal,supplied]):signal;
    return originalGet(...args);
  }) as typeof getScopedKalshiJson;
  try {
  let balance: unknown;
  try {
    balance = signal?await inBoundedHistoryReadLane(laneKey!,signal,()=>get(creds,BALANCE_PATH,"?subaccount=1&exchange_index=2"))
      :await get(creds, BALANCE_PATH, "?subaccount=1&exchange_index=2");
    if(failure)return {ok:false,reason:failure};
  } catch(error) {
    const reason=failure??classifyOwnedKalshiReadFailure(error);
    noteOwnedNetworkFailure(reason,BALANCE_PATH,signal);
    return { ok: false, reason };
  }
  if (!scopeEcho(balance)) return { ok: false, reason: "account_target_pair_mismatch" };
  const cash = readSubaccountSpendableCash({
    subaccount: 1,
    exchangeIndex: 2,
    observedAtMs: nowMs,
    nowMs,
    maxAgeMs: 15_000,
    subaccountBalance: balance,
    primaryBalance: {},
  });
  if (!cash.ok) return cash;
  // Complete both fill feeds before starting either order feed. A fill
  // observed after an earlier order scan could otherwise appear orphaned.
  // This is not an atomic venue snapshot: missing/contradictory evidence still
  // fails closed in the mapper and ledger. No extra GET or retry is permitted.
  let results: Array<Page|{failed:string}>;
  const groups:[string,string[]][]=[[FILL_PATH,["fills"]],[HISTORICAL_FILL_PATH,["fills"]],
    [ORDER_PATH,["orders"]],[HISTORICAL_ORDER_PATH,["orders"]],[POSITION_PATH,["market_positions","positions"]],[SETTLEMENT_PATH,["settlements"]]];
  if(signal){
    const gather=async(batch:typeof groups)=>{
      const settled=await Promise.allSettled(batch.map(([path,keys])=>inBoundedHistoryReadLane(laneKey!,signal,async()=>{
        try{const result=await pages(get,creds,path,keys);if("failed" in result)fail(result.failed);signal.throwIfAborted();return result;}
        catch(error){fail(classifyOwnedKalshiReadFailure(error));throw error;}
      }).catch(error=>{fail(classifyOwnedKalshiReadFailure(error));throw error;})));
      if(failure)throw Error(failure);
      if(settled.some(r=>r.status!=="fulfilled"))throw Error("kalshi_read_failed");
      return settled.map(r=>(r as PromiseFulfilledResult<Page|{failed:string}>).value);
    };
    try{
      // Keep the deployed single 60-token admission and its original 500ms
      // dispatch deadline. Never mint fresh tickets from stale prepaid credits.
      const ordered=async()=>{
        const fillResults=await gather(groups.slice(0,2));
        signal.throwIfAborted();
        const remaining=await gather(groups.slice(2));
        return [...fillResults,...remaining];
      };
      // Recovery has a fixed evidence deadline but ordered history phases.
      // Admit each GET through the existing exact-scope quota boundary when
      // its lane starts. Do not prepay later pages before slow fills finish.
      // This preserves the 500ms per-request ticket and the legacy two-lane
      // ceiling; no expired ticket is renewed and no failed GET is retried.
      results=memberReadBudgetEnabled()&&bounded?.admission!=="per_request_recovery_v1"
        ?await withMemberHistoryCredits(dedicatedSignerFingerprint(creds.keyId,creds.privateKey),signal,ordered):await ordered();
    }catch(error){fail(classifyOwnedKalshiReadFailure(error));return {ok:false,reason:failure!};}
    if(failure)return {ok:false,reason:failure};
  }else{
    results=[];for(const [path,keys] of groups){const result=await pages(get,creds,path,keys);if("failed" in result)return {ok:false,reason:result.failed};results.push(result);}
  }
  const [fills,archivedFills,orders,archivedOrders,positions,settlements]=results as Page[];
  const currentEmpty = orders.rows.length === 0 && fills.rows.length === 0 &&
    settlements.rows.length === 0 && !openPositions(positions.rows);
  if ((archivedOrders.unavailable || archivedFills.unavailable) && !currentEmpty) {
    return { ok: false, reason: "personal_exchange_history_unreconciled" };
  }
  const mergedOrders = mergeRows(orders.rows, archivedOrders.unavailable ? [] : archivedOrders.rows, ["order_id"]);
  const mergedFills = mergeRows(fills.rows, archivedFills.unavailable ? [] : archivedFills.rows, ["trade_id", "fill_id"]);
  if (!mergedOrders || !mergedFills) return { ok: false, reason: "personal_exchange_history_unreconciled" };
  if (!scopedRows(mergedOrders) || !scopedRows(mergedFills) || !scopedRows(positions.rows) || !scopedRows(settlements.rows)) {
    return { ok: false, reason: "account_target_pair_mismatch" };
  }
  return {
    ok: true,
    observedAtMs: nowMs,
    cashMicros: cash.cashMicros,
    historicalCoverageComplete: !archivedOrders.unavailable && !archivedFills.unavailable,
    orders: mergedOrders,
    fills: mergedFills,
    positions: positions.rows,
    settlements: settlements.rows,
  };
  }finally{if(timer)clearTimeout(timer);bounded?.signal?.removeEventListener('abort',onExternalAbort);}

}

/**
 * Maps exchange rows onto stored intent requests. Unmatched history returns a
 * reason and no snapshot, so the ledger cannot freeze on a fabricated order.
 */
export function personalAccountSnapshot(
  identity: Identity,
  read: OwnedKalshiRead,
  requests: Request[],
): Snapshot | { ok: false; reason: string } {
  let stage:HistoryMappingStage='snapshot_shape';
  const refused=(at:HistoryMappingStage,reason='personal_exchange_history_unreconciled') =>
    rememberHistoryMappingFailure({ok:false as const,reason},at,read);
  try {
    // An empty current feed is not proof that unavailable/unknown archival
    // history is empty. Diagnostics may retain such a read, but it cannot
    // become complete financial reconciliation or entry-authority evidence.
    if (read.historicalCoverageComplete !== true) return refused('history_coverage');
    const orders = new Map<string, Snapshot["orders"][number]>();
    for (const row of read.orders) {
      stage='order_record';
      const record = recordOf(row);
      const request = storedRequest(requests, text(record.client_order_id));
      const status = text(record.status);
      if (!request) return refused('order_request');
      if (!status || !["executed", "canceled", "cancelled", "resting", "pending"].includes(status)) return refused('order_status');
      if (text(record.ticker) !== request.market) return refused('order_market');
      if (bookSide(request) !== bookSideOf(record)) return refused('order_book_side');
      if (yesPriceMicros(record) !== yesLimit(request)) return refused('order_limit');
      if (countHundredths(record.initial_count_fp ?? record.initial_count) !== requestQuantityHundredths(request)) return refused('order_quantity');
      if (request.reduceOnly && record.reduce_only !== undefined && record.reduce_only !== true && record.reduce_only !== "true") return refused('order_reduce_only');
      const orderId = text(record.order_id);
      const filled = countHundredths(record.fill_count_fp ?? record.fill_count);
      if (!orderId || filled === null) return refused('order_identity');
      const order = {
        orderId,
        request,
        terminal: ["executed", "canceled", "cancelled"].includes(status),
        filledHundredths: String(filled),
      };
      const prior = orders.get(orderId);
      if (prior && canonical(prior) !== canonical(order)) return refused('order_conflict');
      orders.set(orderId, order);
    }
    const fills: Snapshot["fills"] = [];
    const seenFills = new Set<string>();
    for (const row of read.fills) {
      stage='fill_record';
      const record = recordOf(row);
      const orderReference = text(record.order_id);
      const order = orders.get(orderReference ?? "");
      const id = text(record.trade_id) ?? text(record.fill_id);
      const qty = countHundredths(record.count_fp ?? record.count);
      const price = rowPriceMicros(record, order?.request.side);
      const fee = feeMicros(record.fee_cost ?? record.fee_cost_dollars);
      const occurredAtMs = fillOccurredAtMs(record);
      if (!order) {
        const failure=refused('fill_order');
        markFillOrderMiss(failure,orderReference!==null);
        return failure;
      }
      if (!id || seenFills.has(id)) return refused('fill_identity');
      if (qty === null || qty <= 0n) return refused('fill_quantity');
      if (price === null) return refused('fill_price');
      if (fee === null) return refused('fill_fee');
      if (!Number.isSafeInteger(occurredAtMs)) return refused('fill_time');
      if (text(record.ticker) !== order.request.market) return refused('fill_market');
      const gross = qty * BigInt(price) / 100n;
      if (qty * BigInt(price) % 100n !== 0n) return refused('fill_gross');
      seenFills.add(id);
      fills.push({
        id, orderId: order.orderId, clientOrderId: order.request.clientOrderId, market: order.request.market,
        side: order.request.side, action: order.request.action, quantityHundredths: String(qty),
        priceMicros: price, grossMicros: String(gross), feeMicros: fee, occurredAtMs,
      });
    }
    const settlements: Snapshot["settlements"] = [];
    for (const row of read.settlements) {
      stage='settlement_record';
      const record = recordOf(row);
      const yes = countHundredths(record.yes_count_fp);
      const no = countHundredths(record.no_count_fp);
      const result = text(record.market_result);
      const id = text(record.ticker);
      const occurredAtMs = Date.parse(text(record.settled_time) ?? "");
      // Diagnostics only: split the existing refusal without accepting a
      // new record, emitting row data, or changing reconciliation authority.
      if (yes === null || no === null) return refused('settlement_quantity_format');
      if (yes === 0n && no === 0n) return refused('settlement_no_open_contracts');
      if (result !== "yes" && result !== "no") return refused('settlement_result_missing_or_unsupported');
      if (!id) return refused('settlement_ticker_missing');
      if (!Number.isSafeInteger(occurredAtMs)) return refused('settlement_time_invalid');
      if (yes > 0n && no > 0n) {
        // A reduce-only sale contributes to the opposite gross count.
        // Issue at most one settlement for the remaining owned inventory.
        const proven = grossSettlement(record,id,occurredAtMs,yes,no,[...orders.values()],fills,read);
        if (!proven) return refused('settlement_both_sides_open');
        if (proven.quantity > 0n) {
          settlements.push({
            id: id + ":" + text(record.settled_time), market: id, side: proven.side,
            result: result === "yes" ? "YES" : "NO", quantityHundredths: String(proven.quantity),
            payoutMicros: proven.payout, feeMicros: "0", occurredAtMs,
          });
        }
        continue;
      }
      const side = yes > 0n ? "YES" : "NO";
      const payout = payoutMicros(record);
      if (payout === null) return refused('settlement_payout');
      settlements.push({
        id: `${id}:${text(record.settled_time)}`, market: id, side, result: result === "yes" ? "YES" : "NO",
        quantityHundredths: String(yes || no), payoutMicros: payout, feeMicros: "0", occurredAtMs,
      });
    }
    const positions = read.positions.flatMap((row) => {
      stage='position_record';
      const record = recordOf(row);
      const raw = text(record.position_fp) ?? text(record.position);
      if (!raw || !/^-?\d+(?:\.\d+)?$/.test(raw)) throw new Error("personal_exchange_history_unreconciled");
      const qty = countHundredths(raw.replace(/^-/, ""));
      const market = text(record.ticker);
      if (qty === null || !market) throw new Error("personal_exchange_history_unreconciled");
      return qty === 0n ? [] : [{ market, side: raw.startsWith("-") ? "NO" as const : "YES" as const, quantityHundredths: String(qty) }];
    });
    return {
      identity, observedAtMs: read.observedAtMs, complete: true, authenticated: true, historyFromMs: 0,
      cashMicros: read.cashMicros, cashExact: true, orders: [...orders.values()], fills, settlements, positions,
      unexplainedCashActivity: false,
    };
  } catch (error) {
    const reason = error instanceof Error && /^[a-z0-9_]+$/.test(error.message)
      ? error.message : "personal_exchange_history_unreconciled";
    return refused(stage,reason);
  }
}

export function emptySnapshot(
  identity: Identity,
  read: OwnedKalshiRead,
  requests: Request[] = [],
): Snapshot | { ok: false; reason: string } {
  const result=personalAccountSnapshot(identity, read, requests);
  if (!('identity' in result)) {
    // Best-effort fixed-category observability must never authorize a snapshot.
    const diagnostic=historyMappingDiagnostic(result);
    if(diagnostic)try {
      // Only fixed categories and bounded counts leave this boundary. No provider
      // body, account ID, signer material or caller text can enter this record.
      console.warn(JSON.stringify({level:40,time:Date.now(),event:'strata_signed_history_mapping_refused',...diagnostic,
        ...(diagnostic.stage==='fill_order'?fillOrderFields(result,read,identity,requests):{})}));
    } catch { /* Best-effort diagnostics never change the accounting result. */ }
  }
  return result;
}

type Page = { rows: unknown[]; unavailable: boolean };

async function pages(
  get: typeof getScopedKalshiJson,
  creds: { keyId: string; privateKey: string },
  path: string,
  keys: string[],
): Promise<Page | { failed: string }> {
  const rows: unknown[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (let page = 0; page < PAGE_CAP; page += 1) {
    const query = path === POSITION_PATH ? ownedPositionHistoryQuery(cursor) : `?${PAIR_QUERY}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    let payload: unknown;
    try {
      payload = await get(creds, path, query);
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? Number((error as { status: unknown }).status) : NaN;
      if (status === 404 && page === 0 && (path === HISTORICAL_ORDER_PATH || path === HISTORICAL_FILL_PATH)) {
        return { rows: [], unavailable: true };
      }
      const failed=classifyOwnedKalshiReadFailure(error);
      noteOwnedNetworkFailure(failed,path);
      return { failed };
    }
    const parsed = pageOf(payload, keys);
    if (!parsed || (parsed.cursor && seen.has(parsed.cursor))) {
      return { failed: "personal_exchange_history_unreconciled" };
    }
    rows.push(...parsed.rows);
    reportOwnedHistoryCapacity(creds.keyId,path.includes("/historical/") ? `historical_${keys[0]}` : path.split("/").at(-1)!,page+1,rows.length,Boolean(parsed.cursor));
    if (!parsed.cursor) return { rows, unavailable: false };
    seen.add(parsed.cursor);
    cursor = parsed.cursor;
  }
  return { failed: "personal_exchange_history_unreconciled" };
}

function pageOf(payload: unknown, keys: string[]): { rows: unknown[]; cursor: string | null } | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const body = payload as Record<string, unknown>;
  // Preserve the provider's optional string cursor; a non-string value must
  // not silently turn a partial page into complete account history.
  if (body.cursor !== undefined && body.cursor !== null && typeof body.cursor !== "string") return null;
  const cursor = typeof body.cursor === "string" && body.cursor.trim() ? body.cursor : null;
  for (const key of keys) {
    if (Array.isArray(body[key])) return { rows: body[key] as unknown[], cursor };
  }
  return null;
}

function mergeRows(current: unknown[], archived: unknown[], idKeys: string[]): unknown[] | null {
  const merged = new Map<string, unknown>();
  for (const row of [...current, ...archived]) {
    const record = recordOf(row);
    const id = idKeys.map((key) => text(record[key])).find((value) => value) ?? "";
    if (!id) return null;
    const prior = merged.get(id);
    if (prior && canonical(prior) !== canonical(row)) return null;
    merged.set(id, row);
  }
  return [...merged.values()];
}

export function scopeEcho(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const body = payload as Record<string, unknown>;
  const subaccount = body.subaccount ?? body.subaccount_number;
  const exchange = body.exchange_index;
  if (subaccount !== undefined && Number(subaccount) !== 1) return false;
  if (exchange !== undefined && Number(exchange) !== 2) return false;
  return true;
}

function scopedRows(rows: unknown[]): boolean {
  return rows.every((row) => scopeEcho(row));
}

/** Binds the verified fee artifact to the live book. A failed metadata read is a blocker. */
export function ownedMarketEvidence(input: {
  market: string;
  side: "YES" | "NO";
  purpose?: "ENTRY" | "EXIT";
  bookPayload: unknown;
  seriesPayload: unknown;
  marketPayload: unknown;
  eventPayload: unknown;
  seriesChangesPayload: unknown;
  eventChangesPayload: unknown;
  observedAtMs: number;
  nowMs: number;
  configuredStakeCents: number;
  policyVersion: string;
  sourceUrl: string;
  formulaVersion: string;
  artifactDigest: string;
  policyHash: string;
  verifiedAtMs: number;
  metadataCapture?: MetadataCaptureManifest;
  /** Internal-only optional reviewed authority. The runtime caller must bind
   * currentScope independently to this account, credential, generation and
   * active documentation review; client JSON or a shape check is not authority.
   * No production caller supplies this until that collector is qualified. */
  directRounding?: {evidence:unknown;currentScope:DirectAccountRoundingIdentity};
}): MarketEvidence {
  // All fee metadata is bound to the SAME market used for the book and the
  // final POST re-read. Never rely on series multiplier alone.
  const feeProof = verifyOwnedFeeMetadata({
    marketTicker: input.market, seriesPayload: input.seriesPayload,
    marketPayload: input.marketPayload, eventPayload: input.eventPayload,
    seriesChangesPayload: input.seriesChangesPayload,
    eventChangesPayload: input.eventChangesPayload,
    observedAtMs: input.observedAtMs, nowMs: input.nowMs,
    ...(input.metadataCapture !== undefined?{metadataCapture:input.metadataCapture}:{}),
  });
  if (!feeProof.ok) throw ownedFeeFailure(feeProof.diagnosticStage);
  const seriesBody = object(input.seriesPayload);
  const marketBody = object(input.marketPayload);
  const series = object(seriesBody.series);
  const metadata = object(marketBody.market);
  const structure = metadata.price_level_structure;
  // feeProof above already enforces the exact series, exchange and approved
  // unit-multiplier encodings; do not re-parse or coerce its fee terms here.
  requireProof(metadata.ticker === input.market &&
    metadata.exchange_index === 2 && metadata.status === "active" &&
    (structure === "deci_cent" || structure === "tapered_deci_cent"), "production_fee_or_market_grid_unproven");
  const ticks = structure === "deci_cent" && metadata.price_ranges === undefined
    ? undefined
    : ticksFromRanges(metadata.price_ranges);
  requireProof(ticks === undefined || (ticks !== null && ticks.length > 0), "production_fee_or_market_grid_unproven");
  const book = parseKalshiOrderBook(input.bookPayload);
  const asks = asksFor(input.side, book);
  const bestAsk = asks[0]?.priceDollars ?? null;
  const plan = planV13IocEntry({
    signal: Number(bestAsk) <= 0.52 ? "SCOUT" : "CONFIRM",
    direction: input.side === "YES" ? "UP" : "DOWN",
    referenceOffer: Number(bestAsk),
    maxStakeCents: input.configuredStakeCents,
    bestAskDollars: bestAsk,
    askLevels: asks,
  });
  // Entry still requires the opposite ladder. When it is explicitly empty
  // on EXIT, seed the unchanged conservative fee model from a real owned bid,
  // not a fabricated ask. Actual exit size, reserve and price remain in the locked plan.
  const ownedBid = (input.side === "YES" ? book.yesBids : book.noBids)[0];
  const exitOnlyBook = input.purpose === "EXIT" && bestAsk === null;
  if (exitOnlyBook) requireProof(ownedBid && Number(ownedBid.availableContracts) > 0, "market_depth_missing");
  const count = plan.ok ? plan.plan.contracts : 1;
  const limit = exitOnlyBook ? Number(ownedBid!.priceDollars) :
    plan.ok ? plan.plan.limitPrice : Number(bestAsk);
  const side = input.side.toLowerCase() as "yes" | "no";
  const rounding=input.directRounding;
  if(Object.hasOwn(input,"directRounding")&&(!rounding||typeof rounding!=="object"))
    throw new Error("direct_account_rounding_authority_unproven");
  if(rounding&&!currentDirectAccountRoundingEvidence(rounding.evidence,rounding.currentScope,input.nowMs))
    throw new Error("direct_account_rounding_authority_unproven");
  const direct=rounding?prepareDirectPrecisionBounds(ticks??[],input.side)?.(limit):null;
  if(rounding&&!direct)throw new Error("direct_account_rounding_grid_unproven");
  const entry = direct?.trade??maximumEntryFeePerContractMicros(1, limit.toFixed(4), ticks ?? undefined, side);
  const exit = direct?.exit??maximumExitFeePerContractMicros(1, ticks ?? undefined, side);
  requireProof(entry !== null && exit !== null && Number.isSafeInteger(input.verifiedAtMs), "fee_evidence_missing");
  const ranges=metadata.price_ranges??[{start:"0.0000",end:"1.0000",step:"0.0001"}];
  const cash=direct?.cash??maximumEntryCashDebitPerContractMicros(1,limit.toFixed(4),ranges,side);
  requireProof(cash!==null,"fee_cash_bound_unproven");
  const identity={version:rounding?DIRECT_ENTRY_CASH_RISK_VERSION:ENTRY_CASH_RISK_VERSION,
    ...(rounding&&currentDirectAccountRoundingEvidence(rounding.evidence,rounding.currentScope,input.nowMs)?{roundingEvidence:structuredClone(rounding.evidence)}:{}),marketTicker:input.market,side:input.side,
    policyHash:input.policyHash,artifactDigest:input.artifactDigest,feeMetadataDigest:feeProof.fingerprint,
    seriesDigest:digest(series),gridDigest:digest({structure,ranges})};
  const cashRisk={...identity,gridEvidence:{structure:structure as 'deci_cent'|'tapered_deci_cent',ranges:structuredClone(ranges) as Array<{start:string;end:string;step:string}>},modelFingerprint:cashRiskModelFingerprint(identity),
    entryCashDebitPerContractMicros:cash,entryTradeFeePerContractMicros:entry,exitLossPerContractMicros:exit};
  const fingerprint=cashRiskFeeFingerprint({contracts:count,limitPrice:limit,cashRisk});
  const evidence=marketEvidenceFromBook({
    market: input.market,
    side: input.side,
    book,
    purpose: input.purpose,
    observedAtMs: input.observedAtMs,
    nowMs: input.nowMs,
    maxAgeMs: 15_000,
    fee: {
      policyVersion: input.policyVersion,
      sourceUrl: input.sourceUrl,
      formulaVersion: input.formulaVersion,
      fingerprint, cashRisk,
      // Public-body age cannot be renewed by later ORDER_ENTRY validation.
      // Keep the older of authorization proof time and captured-body time.
      verifiedAtMs: feeProof.metadataCapture
        ? Math.min(input.verifiedAtMs,feeProof.verifiedAtMs) : input.verifiedAtMs,
      contracts: count,
      limitPrice: limit,
      reservedEntryFeeCents: Math.ceil(entry * count / 10_000),
      reservedExitFeeCents: Math.ceil(exit * count / 10_000),
    },
  });
  return feeProof.metadataCapture
    ? {...evidence,publicMetadataCapture:feeProof.metadataCapture} : evidence;
}

function ticksFromRanges(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const ticks = new Set<number>();
  let previousEnd = -1;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const band = item as Record<string, unknown>;
    const start = fourDecimalTick(band.start);
    const end = fourDecimalTick(band.end);
    const step = fourDecimalTick(band.step);
    if (start === null || end === null || step === null || step === 0 ||
        start > end || start < previousEnd || (end - start) % step !== 0) return null;
    for (let tick = start; tick <= end; tick += step) ticks.add(tick);
    previousEnd = end;
  }
  const orderable = [...ticks].filter((tick) => tick > 0 && tick < 10_000).sort((a, b) => a - b);
  return orderable.length > 0 ? orderable : null;
}

function fourDecimalTick(value: unknown): number | null {
  if (typeof value !== "string" || !/^(\d)\.(\d{4})$/.test(value)) return null;
  const tick = Number(value[0]) * 10_000 + Number(value.slice(2));
  return Number.isSafeInteger(tick) && tick >= 0 && tick <= 10_000 ? tick : null;
}

function asksFor(side: "YES" | "NO", book: ReturnType<typeof parseKalshiOrderBook>) {
  const opposite = side === "YES" ? book.noBids : book.yesBids;
  return opposite.map((level) => {
    const complementary = (10_000 - Math.round(Number(level.priceDollars) * 10_000)) / 10_000;
    return { priceDollars: complementary.toFixed(4), availableContracts: level.availableContracts };
  }).sort((a, b) => Number(a.priceDollars) - Number(b.priceDollars));
}

function object(value: unknown): Record<string, unknown> {
  requireProof(value && typeof value === "object" && !Array.isArray(value), "production_market_metadata_invalid");
  return value as Record<string, unknown>;
}

function recordOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("personal_exchange_history_unreconciled");
  return value as Record<string, unknown>;
}

function text(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.trim() ? value : null;
}

function storedRequest(requests: Request[], clientOrderId: string | null): Request | null {
  if (!clientOrderId) return null;
  const found = requests.filter((request) => request.clientOrderId === clientOrderId);
  return found.length === 1 ? found[0]! : null;
}

function bookSide(request: Request): "bid" | "ask" {
  return (request.action === "BUY") === (request.side === "YES") ? "bid" : "ask";
}

function bookSideOf(record: Record<string, unknown>): "bid" | "ask" | null {
  const legacySide = text(record.side);
  const legacyAction = text(record.action);
  const legacyBookSide = (legacySide === "yes" || legacySide === "no") &&
    (legacyAction === "buy" || legacyAction === "sell")
    ? ((legacyAction === "buy") === (legacySide === "yes") ? "bid" : "ask")
    : null;
  const outcome = text(record.outcome_side);
  const directionalBook = outcome === "yes" ? "bid" : outcome === "no" ? "ask" : null;
  if (Object.hasOwn(record, "outcome_side") && directionalBook === null) return null;
  if (Object.hasOwn(record, "book_side")) {
    const book = text(record.book_side);
    if (book !== "bid" && book !== "ask") return null;
    if (legacyBookSide !== null && legacyBookSide !== book) return null;
    if (directionalBook !== null && directionalBook !== book) return null;
    if ((legacySide === "bid" || legacySide === "ask") && legacySide !== book) return null;
    return book;
  }
  const fallback = legacySide === "bid" || legacySide === "ask" ? legacySide : legacyBookSide;
  return directionalBook !== null && directionalBook !== fallback ? null : fallback;
}

function yesLimit(request: Request): number {
  return request.side === "YES" ? request.limitMicros : 1_000_000 - request.limitMicros;
}

function dollarMicros(value: unknown): number | null {
  const raw = typeof value === "number" && Number.isFinite(value) ? value.toFixed(6) : value;
  if (typeof raw !== "string" || !/^\d+(?:\.\d+)?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  if (fraction.length > 6 || !whole) return null;
  const micros = Number(BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0")));
  return Number.isSafeInteger(micros) ? micros : null;
}

function yesPriceMicros(record: Record<string, unknown>): number | null {
  return dollarMicros(record.yes_price_dollars ?? record.price_dollars ?? record.price);
}

function rowPriceMicros(record: Record<string, unknown>, side: "YES" | "NO" | undefined): number | null {
  if (!side) return null;
  const named = dollarMicros(side === "YES" ? record.yes_price_dollars : record.no_price_dollars);
  if (named !== null) return named;
  const yes = dollarMicros(record.price_dollars ?? record.price);
  if (yes === null) return null;
  return side === "YES" ? yes : 1_000_000 - yes;
}

function countHundredths(value: unknown): bigint | null {
  const raw = text(value);
  if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  if (fraction.length > 2 || !whole) return null;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function feeMicros(value: unknown): string | null {
  const micros = dollarMicros(value);
  return micros === null ? null : String(micros);
}

/** Kalshi Fill.ts is integer Unix seconds, not a date string. The optional
 * created_time keeps its existing date parsing, precision and precedence.
 * An explicitly present field must not fall back to a second timestamp.
 * This converts one signed field only; it neither changes the snapshot's
 * observation clock nor supplies missing history, order or fill evidence.
 */
function fillOccurredAtMs(record: Record<string, unknown>): number {
  if (Object.hasOwn(record, "created_time")) {
    return typeof record.created_time === "string"
      ? Date.parse(record.created_time) : NaN;
  }
  const seconds = record.ts;
  if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0) return NaN;
  const milliseconds = seconds * 1_000;
  return Number.isSafeInteger(milliseconds) && Number.isFinite(new Date(milliseconds).getTime())
    ? milliseconds : NaN;
}

/** Validate both gross counts against every terminal order and exact fill.
 * A flat round trip is informational. A remaining position still needs a
 * real settlement, including a loss with zero revenue. The ledger separately
 * verifies ownership, cash, basis, event identity and reservation release.
 */
function grossSettlement(
 row:Record<string,unknown>, market:string, settledAt:number, yes:bigint, no:bigint,
 orders:Snapshot["orders"], fills:Snapshot["fills"], read:OwnedKalshiRead,
):false|{side:"YES"|"NO";quantity:bigint;payout:string}{
 if(yes<=0n||no<=0n||!Number.isSafeInteger(read.observedAtMs)||settledAt>read.observedAtMs)return false;
 if(read.settlements.filter(r=>text(recordOf(r).ticker)===market).length!==1)return false;
 if(read.positions.some(r=>{const p=recordOf(r);return text(p.ticker)===market&&
   countHundredths(text(p.position_fp)??text(p.position))!==0n;}))return false;
 const marketOrders=orders.filter(o=>o.request.market===market);
 // A terminal zero-fill order cannot contribute to gross settlement totals.
 // Keep it in the snapshot for independent order reconciliation.
 if(marketOrders.some(o=>!o.terminal))return false;
 if(new Set(marketOrders.map(o=>o.request.clientOrderId)).size!==marketOrders.length)return false;
 const linked=marketOrders.filter(o=>o.filledHundredths!=="0");
 const buy=linked.filter(o=>o.request.action==="BUY"&&!o.request.reduceOnly);
 const sell=linked.filter(o=>o.request.action==="SELL"&&o.request.reduceOnly);
 // A market may contain many completed entries and split exits. Prove each
 // order's fill total, then replay inventory; an aggregate venue count alone
 // cannot prove either the cash movement or a closed position.
 // GTB's two authenticated passive buys are offsetting trades on the same
 // binary. No legacy trade can enter this branch, including a mixed history.
 const gtb=buy.length>=2&&buy.length===linked.length&&buy.every(o=>
   /^gtb-[0-9a-f-]{36}$/.test(o.request.clientOrderId)&&o.request.postOnly===true&&
   o.request.timeInForce==="GTC"&&o.request.action==="BUY"&&!o.request.reduceOnly);
 if(!buy.length||(!sell.length&&!gtb)||linked.length!==buy.length+sell.length)return false;
 // Buying YES and reducing NO both contribute to gross YES. Require
 // signed quantities on BOTH legs, even when their difference matches.
 const gross={YES:0n,NO:0n};
 for(const o of linked){
  const side=o.request.side;
  const leg=o.request.action==="BUY"?side:side==="YES"?"NO":"YES";
  gross[leg]+=BigInt(o.filledHundredths);
 }
 if(gross.YES!==yes||gross.NO!==no)return false;
 const byOrder=new Map(linked.map(o=>[o.orderId,o]));
 const filledByOrder=new Map<string,bigint>();
 const marketFills=fills.filter(f=>f.market===market);
 let fees=0n;
 for(const f of marketFills){
  const order=byOrder.get(f.orderId);
  if(!order||f.occurredAtMs>settledAt||f.side!==order.request.side||
     f.action!==order.request.action||f.clientOrderId!==order.request.clientOrderId)return false;
  filledByOrder.set(f.orderId,(filledByOrder.get(f.orderId)??0n)+BigInt(f.quantityHundredths));
  fees+=BigInt(f.feeMicros);
 }
 if(linked.some(o=>filledByOrder.get(o.orderId)!==BigInt(o.filledHundredths)||
   BigInt(o.filledHundredths)>requestQuantityHundredths(o.request)))return false;
 // A reduce-only sale must be funded by inventory already bought. Process
 // sales first at an equal millisecond: ambiguous timing cannot invent stock.
 const inventory={YES:0n,NO:0n};
 for(const f of [...marketFills].sort((a,b)=>a.occurredAtMs-b.occurredAtMs||
   (a.action===b.action?0:a.action==="SELL"?-1:1))){
  inventory[f.side]+=(f.action==="BUY"?1n:-1n)*BigInt(f.quantityHundredths);
  if(gtb){
   const offset=inventory.YES<inventory.NO?inventory.YES:inventory.NO;
   inventory.YES-=offset;inventory.NO-=offset;
  }
  // Reject naked sales and simultaneous opposite-side inventory.
  if(inventory[f.side]<0n||(inventory.YES>0n&&inventory.NO>0n))return false;
 }
 const ofRecord=feeMicros(row.fee_cost);
 if(ofRecord===null||BigInt(ofRecord)!==fees)return false;
 const side=yes>no?"YES":"NO";
 const quantity=yes>no?yes-no:no-yes;
 if(inventory[side]!==quantity||inventory[side==="YES"?"NO":"YES"]!==0n)return false;
 const expected=text(row.market_result)===side.toLowerCase()?quantity*10_000n:0n;
 const payout=payoutMicros(row);
 if(payout!==String(expected))return false;
 if(Object.hasOwn(row,"revenue")&&(!Number.isSafeInteger(row.revenue)||BigInt(row.revenue as number)*10000n!==expected))return false;
 if(Object.hasOwn(row,"revenue_dollars")&&dollarMicros(row.revenue_dollars)!==Number(expected))return false;
 return {side,quantity,payout};
}

function payoutMicros(record: Record<string, unknown>): string | null {
  if (typeof record.revenue === "number" && Number.isSafeInteger(record.revenue) && record.revenue >= 0) {
    return String(BigInt(record.revenue) * 10_000n);
  }
  const dollars = dollarMicros(record.revenue_dollars);
  return dollars === null ? null : String(dollars);
}

function openPositions(rows: unknown[]): boolean {
  return rows.some((row) => {
    if (!row || typeof row !== "object") return true;
    const position = (row as Record<string, unknown>).position_fp ?? (row as Record<string, unknown>).position;
    return position !== undefined && position !== 0 && position !== "0" && position !== "0.00";
  });
}
