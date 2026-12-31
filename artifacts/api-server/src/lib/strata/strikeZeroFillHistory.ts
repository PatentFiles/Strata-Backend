import {canonical, digest, requireProof, type Snapshot} from "../v13-production/types";
import {requestQuantityHundredths} from "../v13-production/requestQuantity";
import {reconciliationObservation} from "../v13-production/reconciliationObservation";
import {ownerArmFence} from "./ownerArmContext";

type Row = Record<string, unknown>;
type Query = {query(sql:string, args?:unknown[]):Promise<{rows:Row[]}>};
const fail = "strike_terminal_zero_evidence_unverified";
const object = (v:unknown):v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const at = (v:unknown) => v instanceof Date ? v.getTime() : Date.parse(String(v));
const strike = "strike-quantitative-v4";
const isStrike = (i:Row) => object(i.decision) && i.decision.strategyId === strike;

export type StrikeZeroSource = {
  intentId:string; clientOrderId:string; orderId:string; requestDigest:string;
  captureId:string; captureDigest:string; sourceObservedAtMs:number; identityDigest:string;
};

// STRIKE binds the owner through scope.accountBinding. Its reducing order
// stores the opening intent in parent_id, not in the legacy decision object.
function boundOrder(i:Row, account:string, owner:string, snapshot:Snapshot) {
  const d=i.decision, r=i.request, entry=i.kind==="ENTRY";
  requireProof(i.account_id===account && (entry || i.kind==="EXIT") &&
    i.state==="TERMINAL" && i.terminal===true && i.cancel_attempted===false &&
    String(i.reserved_micros)==="0" && typeof i.id==="string" && i.id.length>0 &&
    typeof i.exchange_order_id==="string" && i.exchange_order_id.length>0 &&
    at(i.created_at)<=at(i.dispatch_at) && at(i.dispatch_at)<=snapshot.observedAtMs &&
    object(d) && d.strategyId===strike && object(d.scope) && object(d.intent) &&
    d.scope.accountBinding===digest({accountId:account,ownerId:owner}) && d.scope.policyHash===i.policy_hash &&
    object(d.source) && d.source.strategyId===strike && d.source.bot_strategy_id===strike &&
    d.source.parameterHash===d.parameterHash && d.source.strike_source_id===i.strike_source_id &&
    object(r) && r.clientOrderId===i.client_order_id && r.clientOrderId==="v13p-"+i.id &&
    r.timeInForce==="IOC" && r.side===i.side && (i.side==="YES" || i.side==="NO") &&
    r.market===i.market && typeof r.market==="string" && /^KXBTC15M-[A-Za-z0-9-]+$/.test(r.market) &&
    (entry ? i.parent_id===null && i.strike_source_id===i.id && r.action==="BUY" && r.reduceOnly===false
      : typeof i.parent_id==="string" && i.strike_source_id===null && r.action==="SELL" && r.reduceOnly===true) &&
    d.intent.mode==="IOC" && d.intent.market===r.market && d.intent.side===r.side &&
    d.intent.action===r.action && d.intent.priceMicros===r.limitMicros &&
    d.intent.centicontracts===Number(requestQuantityHundredths(r)) &&
    i.capability_digest===digest({id:i.id,request:r,decision:d,policyHash:i.policy_hash,fee:i.fee_fingerprint}),fail);
  const matches=snapshot.orders.filter(o=>o.orderId===i.exchange_order_id || o.request.clientOrderId===r.clientOrderId);
  const o=matches[0];
  requireProof(matches.length===1 && o && o.orderId===i.exchange_order_id && o.terminal===true &&
    o.filledHundredths===String(i.filled_hundredths) && canonical(o.request)===canonical(r),fail);
  return o;
}

/** A source is an original account-scoped observation, never an operator
 * approval or a replacement for a fresh order, fill or settlement. Require
 * both append-only records written together by ProductionLedger.reconcile. */
export function verifyStrikeZeroSources(rows:Row[], intents:Row[], account:string, owner:string):StrikeZeroSource[] {
  const byId=new Map(intents.map(i=>[i.id,i]));
  const seen=new Set<string>(), result:StrikeZeroSource[]=[];
  requireProof(owner && account && byId.size===intents.length && rows.length<=intents.length,fail);
  for(const row of rows){
    const p=row.payload, summary=row.source_payload;
    requireProof(row.account_id===account && row.owner_id===owner && row.kind==="TERMINAL_ZERO_FILL_SOURCE_V1" &&
      typeof row.id==="string" && row.co_written===true && Array.isArray(row.conflicts) && row.conflicts.length===0 &&
      object(p) && p.version===1 && p.authority==="NONE" && p.tradingAuthorized===false &&
      p.accountId===account && p.ownerId===owner && Array.isArray(p.intentIds) &&
      p.intentIds.length>0 && p.intentIds.length<=intents.length &&
      typeof row.digest==="string" && digest(p)===row.digest && object(p.snapshot) &&
      row.source_kind==="RECONCILIATION" && typeof row.source_id==="string" && p.sourceObservationId===row.source_id &&
      object(summary) && digest(summary)===row.source_digest && p.sourceObservationDigest===row.source_digest,fail);
    const snap=p.snapshot as unknown as Snapshot;
    requireProof(snap.authenticated===true && snap.complete===true && snap.cashExact===true &&
      snap.historyFromMs===0 && snap.unexplainedCashActivity===false &&
      snap.identity?.subaccount===1 && snap.identity.exchangeIndex===2 && !!snap.identity.keyFingerprint &&
      Number.isSafeInteger(snap.observedAtMs) && snap.observedAtMs<=at(row.source_observed_at) &&
      at(row.source_observed_at)<=at(row.observed_at) && Array.isArray(snap.orders) &&
      Array.isArray(snap.fills) && Array.isArray(snap.positions) && Array.isArray(snap.settlements) &&
      p.sourceSnapshotDigest===summary.fullSnapshotDigest &&
      canonical(reconciliationObservation(snap))===canonical(summary),fail);
    for(const id of p.intentIds){
      const i=byId.get(id);
      requireProof(typeof id==="string" && i && !seen.has(id),fail);
      seen.add(id);
      const o=boundOrder(i,account,owner,snap);
      requireProof(o.filledHundredths==="0" &&
        !snap.fills.some(f=>f.orderId===o.orderId || f.clientOrderId===o.request.clientOrderId),fail);
      if(i.kind==="EXIT"){
        const parent=byId.get(i.parent_id);
        requireProof(parent && parent.kind==="ENTRY" && parent.market===i.market && parent.side===i.side &&
          parent.policy_hash===i.policy_hash && at(parent.dispatch_at)<=at(i.created_at),fail);
        const opening=boundOrder(parent,account,owner,snap);
        const fills=snap.fills.filter(f=>f.orderId===opening.orderId || f.clientOrderId===opening.request.clientOrderId);
        const qty=requestQuantityHundredths(o.request);
        const holdings=snap.positions.filter(pos=>pos.market===i.market && pos.side===i.side);
        requireProof(fills.length>0 && fills.every(f=>f.orderId===opening.orderId &&
          f.clientOrderId===opening.request.clientOrderId && f.action==="BUY" && f.market===i.market &&
          f.side===i.side && /^[1-9]\d*$/.test(f.quantityHundredths)) &&
          new Set(fills.map(f=>f.id)).size===fills.length &&
          fills.reduce((sum,f)=>sum+BigInt(f.quantityHundredths),0n)===BigInt(opening.filledHundredths) &&
          holdings.length===1 && qty<=BigInt(holdings[0]!.quantityHundredths) &&
          BigInt(holdings[0]!.quantityHundredths)<=BigInt(opening.filledHundredths),fail);
      }
      result.push({intentId:id,clientOrderId:o.request.clientOrderId,orderId:o.orderId,
        requestDigest:digest(o.request),captureId:row.id,captureDigest:row.digest,
        sourceObservedAtMs:snap.observedAtMs,identityDigest:digest(snap.identity)});
    }
  }
  return result;
}

// Avoid a table scan under the account lock or after the exchange clock starts.
// Only the addresses of previously verified rows survive within one ARM attempt.
// Never reuse a snapshot, a proof result or an absence across reads.
const addresses=new WeakMap<object,{scope:string;captures:string[];commitment:string}>();

export async function readStrikeZeroSources(db:Query, account:string, owner:string, intents:Row[]):Promise<StrikeZeroSource[]> {
  if(process.env.STRATA_EXECUTION_RUNTIME_ROLE!=="WARREN")return [];
  const ids=intents.filter(i=>isStrike(i) && i.state==="TERMINAL" && i.terminal===true &&
    String(i.filled_hundredths)==="0" && i.account_id===account).map(i=>i.id);
  if(!ids.length)return [];
  const fence=ownerArmFence();
  const attempt=fence?.ownerId===owner && fence.accountId===account ? fence : undefined;
  const scope=digest({owner,account,ids});
  const prior=attempt && addresses.get(attempt);
  if(prior)requireProof(prior.scope===scope,fail);
  // Account lock and immutable observation rows fence the final recheck.
  // Read-only privileges suffice. A missing capture leaves its order required.
  // Extract the intent IDs once per capture. Otherwise each conflict check
  // can decompress the complete order and fill history for every intent.
  const {rows}=await db.query(`WITH caps AS MATERIALIZED (
    SELECT z.id,z.account_id,z.kind,z.payload,z.digest,z.observed_at,z.xmin AS capture_xmin,
      z.payload->'intentIds' AS intent_ids,z.payload->>'sourceObservationId' AS ref_id
    FROM public.v13_production_observation z
    WHERE z.account_id=$1 AND z.kind='TERMINAL_ZERO_FILL_SOURCE_V1' AND (z.payload->'intentIds') ?| $2::text[]
      ${prior?"AND z.id=ANY($3::text[])":""}
    ORDER BY z.id LIMIT 1001
  )
  SELECT z.id,z.account_id,z.kind,z.payload,z.digest,z.observed_at,
    s.id AS source_id,s.payload AS source_payload,s.kind AS source_kind,s.digest AS source_digest,
    s.observed_at AS source_observed_at,s.xmin=z.capture_xmin AS co_written,a.owner_user_id::text AS owner_id,
    ARRAY(SELECT i.id FROM public.v13_production_intent i
      WHERE i.account_id=z.account_id AND z.intent_ids ? i.id AND
       (EXISTS(SELECT 1 FROM public.v13_production_event e WHERE e.account_id=i.account_id AND e.intent_id=i.id)
        OR EXISTS(SELECT 1 FROM public.v13_production_position p WHERE p.account_id=i.account_id AND p.id=i.id
          AND (p.quantity_hundredths<>0 OR p.basis_micros<>0 OR p.realized_pnl_micros<>0)))) AS conflicts
    FROM caps z
    JOIN public.v13_production_account a ON a.id=z.account_id
    JOIN public.v13_production_observation s ON s.account_id=z.account_id AND s.id=z.ref_id
    ORDER BY z.id`,prior?[account,ids,prior.captures]:[account,ids]);
  const verified=verifyStrikeZeroSources(rows,intents,account,owner);
  if(prior)requireProof(digest(verified)===prior.commitment,fail);
  else if(attempt && verified.length===ids.length){
    // Pin only complete coverage. An unproven order always requires the
    // original full query and the corresponding authenticated exchange order.
    const covered=new Set(verified.map(r=>r.intentId));
    requireProof(ids.every(id=>typeof id==="string" && covered.has(id)),fail);
    addresses.set(attempt,{scope,captures:[...new Set(verified.map(r=>r.captureId))],commitment:digest(verified)});
  }
  return verified;
}
