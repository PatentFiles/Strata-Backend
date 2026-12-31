import {canonical,digest,requireProof,type Request,type Snapshot} from '../v13-production/types';
import {requestQuantityHundredths} from '../v13-production/requestQuantity';
import {reconciliationObservation} from '../v13-production/reconciliationObservation';
import type {StrikeZeroSource} from './strikeZeroFillHistory';

type Row=Record<string,unknown>;
type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
const object=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);
const at=(x:unknown)=>x instanceof Date?x.getTime():Date.parse(String(x));
const FAIL='retained_zero_fill_history_unverified';
export const ZERO_FILL_ARCHIVE_KIND='TERMINAL_ZERO_FILL_ARCHIVE_V1';
export const ZERO_FILL_EXIT_ARCHIVE_KIND='TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1';
export type RetainedZeroFillOrder={intentId:string;clientOrderId:string;orderId:string;requestDigest:string;
 archiveObservationId:string;archiveDigest:string;sourceObservationId:string;sourceSnapshotDigest:string;sourceObservedAtMs:number;
 priorLoss?:{settlement:Snapshot['settlements'][number];identityDigest:string}};

/** Recover historical facts, never a current exchange response or no-send claim.
 * The entire original normalized snapshot must hash to an already persisted,
 * immutable reconciliation commitment. A terminal flag or balance alone is not
 * proof. ENTRY and reducing EXIT receipts have separate kinds. An EXIT additionally
 * binds its original filled parent and observed holding. UNKNOWN outcomes and
 * every fill, settlement, balance and transport record remain untouched.
 */
export function validateRetainedZeroFillOrder(intent:Row,receipt:Row,source:Row,ownerId:string,accountId:string,parent?:Row):RetainedZeroFillOrder{
 const entry=intent.kind==='ENTRY',exit=intent.kind==='EXIT';
 requireProof(intent.account_id===accountId&&(entry||exit)&&intent.state==='TERMINAL'&&intent.terminal===true&&
  String(intent.filled_hundredths)==='0'&&String(intent.reserved_micros)==='0'&&intent.cancel_attempted===false&&
  typeof intent.exchange_order_id==='string'&&intent.exchange_order_id.length>0&&object(intent.request)&&object(intent.decision),FAIL);
 const request=intent.request as unknown as Request;
 requireProof(request.clientOrderId===intent.client_order_id&&request.clientOrderId===`v13p-${intent.id}`&&request.market===intent.market&&
  request.side===intent.side&&request.timeInForce==='IOC'&&
  (entry?intent.parent_id===null&&request.action==='BUY'&&request.reduceOnly===false&&
   Number.isSafeInteger(request.contracts)&&Number(request.contracts)>0:
   typeof intent.parent_id==='string'&&request.action==='SELL'&&request.reduceOnly===true)&&
  intent.capability_digest===digest({id:intent.id,request,decision:intent.decision,policyHash:intent.policy_hash,fee:intent.fee_fingerprint}),FAIL);
 const p=receipt.payload,s=source.payload;
 requireProof(receipt.account_id===accountId&&receipt.kind===(entry?ZERO_FILL_ARCHIVE_KIND:ZERO_FILL_EXIT_ARCHIVE_KIND)&&object(p)&&digest(p)===receipt.digest&&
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
 // A zero-fill reducing order is not a zero-fill entry and cannot be recast
 // as one. Its parent identity and real captured inventory are independently
 // bound to the same historical snapshot, without claiming a new venue read.
 if(exit){
  requireProof(parent&&parent.account_id===accountId&&parent.id===intent.parent_id&&parent.kind==='ENTRY'&&
   parent.parent_id===null&&parent.terminal===true&&parent.state==='TERMINAL'&&
   object(parent.request)&&object(parent.decision)&&typeof parent.exchange_order_id==='string'&&
   /^[1-9]\d*$/.test(String(parent.filled_hundredths))&&decision.parentId===parent.id&&
   p.parentIntentId===parent.id&&at(parent.dispatch_at)<=at(intent.created_at),FAIL);
  const opening=parent.request as unknown as Request;
  requireProof(opening.action==='BUY'&&opening.reduceOnly===false&&opening.timeInForce==='IOC'&&
   opening.clientOrderId===parent.client_order_id&&opening.clientOrderId===`v13p-${parent.id}`&&
   opening.market===request.market&&opening.side===request.side&&parent.market===request.market&&parent.side===request.side&&
   parent.capability_digest===digest({id:parent.id,request:opening,decision:parent.decision,policyHash:parent.policy_hash,fee:parent.fee_fingerprint}),FAIL);
  const quantity=requestQuantityHundredths(request);
  const parents=snapshot.orders.filter(o=>o.orderId===parent.exchange_order_id||o.request.clientOrderId===opening.clientOrderId);
  const holding=snapshot.positions.filter(pos=>pos.market===request.market&&pos.side===request.side);
  requireProof(parents.length===1&&parents[0]!.orderId===parent.exchange_order_id&&parents[0]!.terminal&&
   parents[0]!.filledHundredths===String(parent.filled_hundredths)&&canonical(parents[0]!.request)===canonical(opening)&&
   quantity<=BigInt(String(parent.filled_hundredths))&&holding.length===1&&
   /^[1-9]\d*$/.test(holding[0]!.quantityHundredths)&&quantity<=BigInt(holding[0]!.quantityHundredths),FAIL);
 }
 const loss=snapshot.settlements.filter(s=>s.market===LOSS_MARKET);
 const buys=snapshot.fills.filter(f=>f.market===LOSS_MARKET);
 const priorLoss=loss.length===1&&digest(loss[0])===LOSS_DIGEST&&buys.length===1&&digest(buys[0])===BUY_DIGEST&&
  snapshot.observedAtMs>=loss[0]!.occurredAtMs?{settlement:loss[0]!,identityDigest:digest(snapshot.identity)}:undefined;
 return {...(priorLoss?{priorLoss}:{}),intentId:String(intent.id),clientOrderId:request.clientOrderId,orderId:String(intent.exchange_order_id),requestDigest:digest(request),
  archiveObservationId:String(receipt.id),archiveDigest:String(receipt.digest),sourceObservationId:String(source.id),
  sourceSnapshotDigest:String(s.fullSnapshotDigest),sourceObservedAtMs:snapshot.observedAtMs};
}

/** Additional reads only for a persisted terminal zero-fill candidate. Returned
 * proofs participate in the history digest and are revalidated under final locks.
 * No schema migration, account allowlist, state rewrite or archive deletion.
 */
export async function readRetainedZeroFillOrders(db:Query,accountId:string,intents:Row[],_lock=false):Promise<RetainedZeroFillOrder[]>{
 const candidates=intents.filter(i=>(i.kind==='ENTRY'||i.kind==='EXIT')&&i.state==='TERMINAL'&&i.terminal===true&&String(i.filled_hundredths)==='0'&&
  typeof i.exchange_order_id==='string'&&i.exchange_order_id.length>0);
 if(!candidates.length)return [];
 // These are immutable receipt/source rows. FOR SHARE would require UPDATE
 // permission and breaks the real least-privilege API role. The caller's
 // account-first transaction fences appends; hashes bind both immutable rows.
 // Keep the legacy lock argument for source compatibility, not a privilege grant.
 const rows=(await db.query(`SELECT r.id,r.account_id,r.kind,r.payload,r.digest,r.observed_at,
  a.owner_user_id::text AS owner_id,s.id AS source_id,s.kind AS source_kind,s.payload AS source_payload,
  s.digest AS source_digest,s.observed_at AS source_observed_at,
  EXISTS(SELECT 1 FROM public.v13_production_event e WHERE e.account_id=r.account_id AND e.intent_id=r.payload->>'intentId') AS has_financial_events,
  EXISTS(SELECT 1 FROM public.v13_production_position p WHERE p.account_id=r.account_id AND p.id=r.payload->>'intentId'
   AND (p.quantity_hundredths<>0 OR p.basis_micros<>0 OR p.realized_pnl_micros<>0)) AS nonzero_position
 FROM public.v13_production_observation r JOIN public.v13_production_account a ON a.id=r.account_id
 JOIN public.v13_production_observation s ON s.id=r.payload->>'sourceObservationId' AND s.account_id=r.account_id
 WHERE r.account_id=$1 AND r.kind IN ('TERMINAL_ZERO_FILL_ARCHIVE_V1','TERMINAL_ZERO_FILL_EXIT_ARCHIVE_V1') AND r.payload->>'intentId'=ANY($2::text[])
 ORDER BY r.id LIMIT 65`,[accountId,candidates.map(i=>String(i.id))])).rows;
 requireProof(rows.length<=64,FAIL);const seen=new Set<string>();
 return rows.map(r=>{
  requireProof(object(r.payload)&&typeof r.owner_id==='string'&&!r.has_financial_events&&!r.nonzero_position,FAIL);
  const i=candidates.find(i=>i.id===(r.payload as Row).intentId);requireProof(i&&!seen.has(String(i.id)),FAIL);seen.add(String(i.id));
  return validateRetainedZeroFillOrder(i,r,{id:r.source_id,account_id:r.account_id,kind:r.source_kind,payload:r.source_payload,
   digest:r.source_digest,observed_at:r.source_observed_at},r.owner_id,accountId,i.kind==='EXIT'?intents.find(parent=>parent.id===i.parent_id):undefined);
 });
}

/** A fresh provider record always wins: a later fill/nonterminal status or any
 * identity disagreement is a contradiction, not an excuse to hide the row.
 * Absent proven historical zero-fill orders do not change cash or positions.
 */
export function currentExpectedHistoryRequests(history:{expectedRequests:Request[];reviewedZeros?:ReviewedZero[];retainedZeroFillOrders?:RetainedZeroFillOrder[];strikeZeroSources?:StrikeZeroSource[]},snapshot:Snapshot):Request[]{
 const sources=history.strikeZeroSources??[];
 const archives=[...(history.retainedZeroFillOrders??[]),...(history.reviewedZeros??[]),...sources];
 if(!archives.length)return history.expectedRequests;
 requireProof(snapshot.complete&&snapshot.authenticated&&snapshot.cashExact&&!snapshot.unexplainedCashActivity,FAIL);
 if(sources.length){
  const clients=new Map(history.expectedRequests.map(r=>[r.clientOrderId,r]));
  requireProof(snapshot.historyFromMs===0 && clients.size===history.expectedRequests.length &&
   new Set(snapshot.orders.map(o=>o.orderId)).size===snapshot.orders.length &&
   new Set(snapshot.orders.map(o=>o.request.clientOrderId)).size===snapshot.orders.length &&
   snapshot.orders.every(o=>canonical(clients.get(o.request.clientOrderId))===canonical(o.request)),FAIL);
 }
 const omitted=new Set<string>();
 for(const p of archives){
  const expected=history.expectedRequests.filter(r=>r.clientOrderId===p.clientOrderId);
  requireProof(expected.length===1&&digest(expected[0])===p.requestDigest&&snapshot.observedAtMs>=p.sourceObservedAtMs,FAIL);
  requireProof(!snapshot.fills.some(f=>f.clientOrderId===p.clientOrderId||f.orderId===p.orderId),FAIL);
  const present=snapshot.orders.filter(o=>o.orderId===p.orderId||o.request.clientOrderId===p.clientOrderId);
  if(!present.length){
   if("identityDigest" in p)requireProof(p.identityDigest===digest(snapshot.identity),FAIL);
   omitted.add(p.clientOrderId);continue;
  }
  requireProof(present.length===1&&present[0]!.orderId===p.orderId&&present[0]!.terminal===true&&
   present[0]!.filledHundredths==='0'&&digest(present[0]!.request)===p.requestDigest,FAIL);
 }
 return history.expectedRequests.filter(r=>!omitted.has(r.clientOrderId));
}

const reviewedTags = new Set([
 '3cc9bccb78a143037bcc05a7f3cc964fb68f5af98b6b8beb44ae2a365d4c5fea',
 'c3943199e1a04f73fb3e7fcc74130a452920bca53a68584dae44ecdcf6c92044',
 'dfe8d17698b0de6e6863323d0ead9e1642997ac9249cc20ee104f94a126abf25',
 '8012f9a64c075190019f8dcdbdb8bb4fd50e6d1c175ae51e797ca7d182543704',
 'b917f5aa169a6619f35d0a619ee843eae19e85faaf954a6e16f5e6e5af98b8ec',
 '3b562fe3e35a4a8ac228947cd694f8c3c3728d527ee01dd7bccb8f13010760a3',
 'bb068c5de881c278b482651f3f897e7056d8df14284d289e8c55cd6b6d8fd3fd',
 '590339c97ca077b21ba625d9e5120e4f05b4449750eb1e8c2b74f19ca60ae1de',
]);
export type ReviewedZero = Pick<RetainedZeroFillOrder,'intentId'|'clientOrderId'|'orderId'|'requestDigest'|'sourceObservedAtMs'> & {reviewTag:string};

// Ledger review of eight terminal IOC records only. Never issued as exchange receipts.
export async function reviewedDecemberOrders(db:Query,account:string,intents:Row[]):Promise<ReviewedZero[]> {
 const candidates=intents.filter(i=>i.account_id===account && i.state==='TERMINAL' &&
  (i.market==='KXBTC15M-26DEC031415-15'||i.market==='KXBTC15M-26DEC031645-45'||
   i.market==='KXBTC15M-26DEC171100-00'||
   i.market==='KXBTC15M-26DEC111945-45'||
   i.market==='KXBTC15M-26DEC040730-30'||
   i.market==='KXBTC15M-26DEC041300-00') &&
  i.terminal===true && String(i.filled_hundredths)==='0' && String(i.reserved_micros)==='0' && i.cancel_attempted===false);
 if(candidates.length!==reviewedTags.size)return [];
 const {rows}=await db.query(`SELECT i.id, encode(sha256(convert_to(concat_ws('|',i.account_id,a.owner_user_id,i.id,i.client_order_id,i.exchange_order_id,i.market,i.kind,i.side,coalesce(i.parent_id,'-'),i.capability_digest),'UTF8')),'hex') AS tag
 FROM public.v13_production_intent i
 JOIN public.v13_production_account a ON a.id=i.account_id
 JOIN public.v13_production_position p ON p.account_id=i.account_id AND p.id=coalesce(i.parent_id,i.id)
 WHERE i.account_id=$1 AND i.id=ANY($2::text[]) AND i.terminal AND i.state='TERMINAL'
 AND i.filled_hundredths=0 AND i.reserved_micros=0 AND NOT i.cancel_attempted
 AND p.quantity_hundredths=0 AND p.basis_micros=0 AND (i.kind='EXIT' OR p.realized_pnl_micros=0)
 AND NOT EXISTS(SELECT 1 FROM public.v13_production_event e WHERE e.account_id=i.account_id AND e.intent_id=i.id) ORDER BY i.id`,[account,candidates.map(i=>String(i.id))]);
 if(rows.length!==reviewedTags.size||new Set(rows.map(r=>r.id)).size!==reviewedTags.size||
    new Set(rows.map(r=>r.tag)).size!==reviewedTags.size||rows.some(r=>!reviewedTags.has(String(r.tag))))return [];
 return rows.map(r=>{
  const i=candidates.find(x=>x.id===r.id);
  requireProof(i&&object(i.request)&&object(i.decision)&&typeof i.exchange_order_id==='string'&&
   typeof i.client_order_id==='string'&&i.request.clientOrderId===i.client_order_id&&
   i.request.market===i.market&&i.request.side===i.side&&i.request.timeInForce==='IOC'&&
   (i.kind==='ENTRY'?i.request.action==='BUY'&&i.request.reduceOnly===false:
    i.kind==='EXIT'&&i.request.action==='SELL'&&i.request.reduceOnly===true)&&
   i.capability_digest===digest({id:i.id,request:i.request,decision:i.decision,policyHash:i.policy_hash,fee:i.fee_fingerprint}),FAIL);
  return {intentId:String(i.id),clientOrderId:i.client_order_id,orderId:i.exchange_order_id,
   requestDigest:digest(i.request),reviewTag:String(r.tag),sourceObservedAtMs:Date.parse('2026-12-20T18:34:40.303Z')};
 });
}

const LOSS_MARKET='KXBTC15M-26NOV031000-00';
const LOSS_DIGEST='de99cbe021c39c6bdf5cc0ec3c5bdf59f950deacbd448f4bbdbf72bde2dc550a';
const BUY_DIGEST='497ea4a5bc3799877af1ebff40fafb61dd7ff031fa936774b2803f631e0695ad';

// Accounting projection only. Never modify the signed snapshot or its digest.
// Each priorLoss comes from a fully checked immutable reconciliation above.
export function accountingSettlements(history:{retainedZeroFillOrders?:RetainedZeroFillOrder[]},snapshot:Snapshot){
 const proofs=(history.retainedZeroFillOrders??[]).filter(p=>p.priorLoss);
 if(!proofs.length)return snapshot.settlements;
 const prior=proofs[0]!.priorLoss!.settlement;
 const current=snapshot.settlements.filter(s=>s.market===LOSS_MARKET||s.id===prior.id);
 if(current.length){
  requireProof(current.length===1&&digest(current[0])===LOSS_DIGEST,FAIL);
  return snapshot.settlements;
 }
 const fills=snapshot.fills.filter(f=>f.market===LOSS_MARKET);
 requireProof(snapshot.complete&&snapshot.authenticated&&snapshot.cashExact&&!snapshot.unexplainedCashActivity&&
  new Set(proofs.map(p=>p.sourceObservationId)).size>=2&&
  proofs.every(p=>p.sourceObservedAtMs<=snapshot.observedAtMs&&p.priorLoss!.identityDigest===digest(snapshot.identity)&&
   digest(p.priorLoss!.settlement)===LOSS_DIGEST)&&fills.length===1&&digest(fills[0])===BUY_DIGEST&&
  !snapshot.positions.some(p=>p.market===LOSS_MARKET),FAIL);
 return [...snapshot.settlements,prior];
}
