import {canonical,digest,requireProof,type Request,type Snapshot} from '../v13-production/types';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';

type Row=Record<string,unknown>;
type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
const object=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);
const at=(x:unknown)=>x instanceof Date?x.getTime():Date.parse(String(x));
const FAIL='retained_zero_fill_history_unverified';
export const ZERO_FILL_ARCHIVE_KIND='TERMINAL_ZERO_FILL_ARCHIVE_V1';
export type RetainedZeroFillOrder={intentId:string;clientOrderId:string;orderId:string;requestDigest:string;
 archiveObservationId:string;archiveDigest:string;sourceObservationId:string;sourceSnapshotDigest:string;sourceObservedAtMs:number};

/** Recover historical facts, never a current exchange response or no-send claim.
 * The entire original normalized snapshot must hash to an already persisted,
 * immutable reconciliation commitment. A terminal flag or balance alone is not
 * proof. This allows only a proven TERMINAL, zero-fill ENTRY omitted by today's
 * venue archive; UNKNOWN exits and all financial activity remain untouched.
 */
export function validateRetainedZeroFillOrder(intent:Row,receipt:Row,source:Row,ownerId:string,accountId:string):RetainedZeroFillOrder{
 requireProof(intent.account_id===accountId&&intent.kind==='ENTRY'&&intent.state==='TERMINAL'&&intent.terminal===true&&
  String(intent.filled_hundredths)==='0'&&String(intent.reserved_micros)==='0'&&intent.parent_id===null&&intent.cancel_attempted===false&&
  typeof intent.exchange_order_id==='string'&&intent.exchange_order_id.length>0&&object(intent.request)&&object(intent.decision),FAIL);
 const request=intent.request as unknown as Request;
 requireProof(request.clientOrderId===intent.client_order_id&&request.clientOrderId===`v13p-${intent.id}`&&request.market===intent.market&&
  request.side===intent.side&&request.action==='BUY'&&request.reduceOnly===false&&request.timeInForce==='IOC'&&
  Number.isSafeInteger(request.contracts)&&Number(request.contracts)>0&&
  intent.capability_digest===digest({id:intent.id,request,decision:intent.decision,policyHash:intent.policy_hash,fee:intent.fee_fingerprint}),FAIL);
 const p=receipt.payload,s=source.payload;
 requireProof(receipt.account_id===accountId&&receipt.kind===ZERO_FILL_ARCHIVE_KIND&&object(p)&&digest(p)===receipt.digest&&
  p.version===1&&p.intentId===intent.id&&p.accountId===accountId&&p.ownerId===ownerId&&p.tradingAuthorized===false&&
  p.authority==='OPERATOR_HISTORY_RECOVERY_ONLY'&&p.sourceObservationId===source.id&&p.sourceObservationDigest===source.digest&&
  source.account_id===accountId&&source.kind==='RECONCILIATION'&&object(s)&&digest(s)===source.digest&&
  s.version==='RECONCILIATION_SUMMARY_V1'&&s.replayable===false&&object(p.snapshot),FAIL);
 const snapshot=p.snapshot as unknown as Snapshot;
 requireProof(Array.isArray(snapshot.orders)&&Array.isArray(snapshot.fills)&&Array.isArray(snapshot.settlements)&&Array.isArray(snapshot.positions)&&
  snapshot.orders.length<=1000&&snapshot.fills.length<=3000&&snapshot.settlements.length<=1000&&
  snapshot.authenticated===true&&snapshot.complete===true&&snapshot.cashExact===true&&snapshot.unexplainedCashActivity===false&&
  object(snapshot.identity)&&snapshot.identity.subaccount===1&&snapshot.identity.exchangeIndex===2&&
  Number.isSafeInteger(snapshot.observedAtMs)&&snapshot.observedAtMs>0&&snapshot.observedAtMs<=at(source.observed_at)&&
  at(intent.created_at)<=snapshot.observedAtMs&&at(intent.dispatch_at)<=snapshot.observedAtMs&&
  at(source.observed_at)<=at(receipt.observed_at)&&
  digest(snapshot)===s.fullSnapshotDigest&&p.sourceSnapshotDigest===s.fullSnapshotDigest&&
  canonical(reconciliationObservation(snapshot))===canonical(s),FAIL);
 const decision=intent.decision as Row;
 requireProof(object(decision.identity)&&canonical(decision.identity)===canonical(snapshot.identity),FAIL);
 const matches=snapshot.orders.filter(o=>o.orderId===intent.exchange_order_id||o.request?.clientOrderId===request.clientOrderId);
 requireProof(matches.length===1&&matches[0]!.orderId===intent.exchange_order_id&&canonical(matches[0]!.request)===canonical(request)&&
  matches[0]!.terminal===true&&matches[0]!.filledHundredths==='0'&&
  !snapshot.fills.some(f=>f.orderId===intent.exchange_order_id||f.clientOrderId===request.clientOrderId),FAIL);
 return {intentId:String(intent.id),clientOrderId:request.clientOrderId,orderId:String(intent.exchange_order_id),requestDigest:digest(request),
  archiveObservationId:String(receipt.id),archiveDigest:String(receipt.digest),sourceObservationId:String(source.id),
  sourceSnapshotDigest:String(s.fullSnapshotDigest),sourceObservedAtMs:snapshot.observedAtMs};
}

/** Additional reads only for a persisted terminal zero-fill candidate. Returned
 * proofs participate in the history digest and are revalidated under final locks.
 * No schema migration, account allowlist, state rewrite or archive deletion.
 */
export async function readRetainedZeroFillOrders(db:Query,accountId:string,intents:Row[],lock=false):Promise<RetainedZeroFillOrder[]>{
 const candidates=intents.filter(i=>i.kind==='ENTRY'&&i.state==='TERMINAL'&&i.terminal===true&&String(i.filled_hundredths)==='0'&&
  typeof i.exchange_order_id==='string'&&i.exchange_order_id.length>0);
 if(!candidates.length)return [];
 const rows=(await db.query(`SELECT r.id,r.account_id,r.kind,r.payload,r.digest,r.observed_at,
  a.owner_user_id::text AS owner_id,s.id AS source_id,s.kind AS source_kind,s.payload AS source_payload,
  s.digest AS source_digest,s.observed_at AS source_observed_at,
  EXISTS(SELECT 1 FROM public.v13_production_event e WHERE e.account_id=r.account_id AND e.intent_id=r.payload->>'intentId') AS has_financial_events,
  EXISTS(SELECT 1 FROM public.v13_production_position p WHERE p.account_id=r.account_id AND p.id=r.payload->>'intentId'
   AND (p.quantity_hundredths<>0 OR p.basis_micros<>0 OR p.realized_pnl_micros<>0)) AS nonzero_position
 FROM public.v13_production_observation r JOIN public.v13_production_account a ON a.id=r.account_id
 JOIN public.v13_production_observation s ON s.id=r.payload->>'sourceObservationId' AND s.account_id=r.account_id
 WHERE r.account_id=$1 AND r.kind='TERMINAL_ZERO_FILL_ARCHIVE_V1' AND r.payload->>'intentId'=ANY($2::text[])
 ORDER BY r.id LIMIT 65${lock?' FOR SHARE OF r,s':''}`,[accountId,candidates.map(i=>String(i.id))])).rows;
 requireProof(rows.length<=64,FAIL);const seen=new Set<string>();
 return rows.map(r=>{
  requireProof(object(r.payload)&&typeof r.owner_id==='string'&&!r.has_financial_events&&!r.nonzero_position,FAIL);
  const i=candidates.find(i=>i.id===(r.payload as Row).intentId);requireProof(i&&!seen.has(String(i.id)),FAIL);seen.add(String(i.id));
  return validateRetainedZeroFillOrder(i,r,{id:r.source_id,account_id:r.account_id,kind:r.source_kind,payload:r.source_payload,
   digest:r.source_digest,observed_at:r.source_observed_at},r.owner_id,accountId);
 });
}

/** A fresh provider record always wins: a later fill/nonterminal status or any
 * identity disagreement is a contradiction, not an excuse to hide the row.
 * Absent proven historical zero-fill orders do not change cash or positions.
 */
export function currentExpectedHistoryRequests(history:{expectedRequests:Request[];retainedZeroFillOrders?:RetainedZeroFillOrder[]},snapshot:Snapshot):Request[]{
 const archives=history.retainedZeroFillOrders??[];
 if(!archives.length)return history.expectedRequests;
 requireProof(snapshot.complete&&snapshot.authenticated&&snapshot.cashExact&&!snapshot.unexplainedCashActivity,FAIL);
 const omitted=new Set<string>();
 for(const p of archives){
  const expected=history.expectedRequests.filter(r=>r.clientOrderId===p.clientOrderId);
  requireProof(expected.length===1&&digest(expected[0])===p.requestDigest&&snapshot.observedAtMs>=p.sourceObservedAtMs,FAIL);
  requireProof(!snapshot.fills.some(f=>f.clientOrderId===p.clientOrderId||f.orderId===p.orderId),FAIL);
  const present=snapshot.orders.filter(o=>o.orderId===p.orderId||o.request.clientOrderId===p.clientOrderId);
  if(!present.length){omitted.add(p.clientOrderId);continue;}
  requireProof(present.length===1&&present[0]!.orderId===p.orderId&&present[0]!.terminal===true&&
   present[0]!.filledHundredths==='0'&&digest(present[0]!.request)===p.requestDigest,FAIL);
 }
 return history.expectedRequests.filter(r=>!omitted.has(r.clientOrderId));
}
