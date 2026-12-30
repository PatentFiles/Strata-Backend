import {digest,requireProof,type Snapshot,type Settlement,type Fill} from '../v13-production/types';
import {CHAMPION_RUNTIME_BOT,ownedRuntimeBot,type RuntimeScopeDb} from './ownedRuntimeScope';
import {type RetainedZeroFillOrder,ZERO_FILL_ARCHIVE_KIND,ZERO_FILL_EXIT_ARCHIVE_KIND} from './retainedZeroFillOrderEvidence';

type Row=Record<string,unknown>;
type Pair={loss:Settlement;buy:Fill;identity:string;last:number;sourceIds:string[];snapshotDigests:string[]};
const fail='champion_archived_loss_unverified';
const at=(v:unknown)=>v instanceof Date?v.getTime():Date.parse(String(v));
const relatedFills=(s:Snapshot,b:Fill)=>s.fills.filter(f=>f.id===b.id||f.market===b.market||f.orderId===b.orderId||f.clientOrderId===b.clientOrderId);

/** Reload only references just validated by readNeverPostedReleaseHistory.
 * A matching cash balance or reconciliation summary alone proves nothing. */
export async function readChampionLossPairs(db:RuntimeScopeDb,owner:string,account:string,
 refs:RetainedZeroFillOrder[]|undefined,events:Row[]):Promise<Pair[]> {
 if(process.env.STRATA_EXECUTION_RUNTIME_ROLE!=='CHAMPION'||!refs||refs.length<2)return [];
 if(await ownedRuntimeBot(db,owner,account)!==CHAMPION_RUNTIME_BOT)return [];
 requireProof(refs.length<=64&&events.length<=3000,fail);
 const byId=new Map(refs.map(p=>[p.archiveObservationId,p]));
 requireProof(byId.size===refs.length,fail);
 const {rows}=await db.query(`SELECT id,payload,digest FROM public.v13_production_observation
  WHERE account_id=$1 AND id=ANY($2::text[]) AND kind IN ($3,$4) ORDER BY id LIMIT 65`,
  [account,[...byId.keys()],ZERO_FILL_ARCHIVE_KIND,ZERO_FILL_EXIT_ARCHIVE_KIND]);
 requireProof(rows.length===refs.length,fail);
 const archives=rows.map(r=>{
  const p=byId.get(String(r.id)),a=r.payload as Row,s=a.snapshot as Snapshot;
  requireProof(p&&p.archiveDigest===r.digest&&r.digest===digest(a)&&a.ownerId===owner&&a.accountId===account&&
   a.intentId===p.intentId&&a.sourceObservationId===p.sourceObservationId&&a.tradingAuthorized===false&&
   a.sourceSnapshotDigest===p.sourceSnapshotDigest&&digest(s)===p.sourceSnapshotDigest&&
   s.observedAtMs===p.sourceObservedAtMs&&s.complete===true&&s.authenticated===true&&s.cashExact===true&&
   s.unexplainedCashActivity===false,fail);
  byId.delete(String(r.id));
  return {p,s};
 });
 const out:Pair[]=[];
 for(const e of events){
  if(e.kind!=='SETTLEMENT'||e.account_id!==account)continue;
  const loss=e.payload as Settlement;
  if(!loss||!/^KXBTC15M-[A-Z0-9-]{4,42}$/.test(loss.market)||!loss.id||
   !['YES','NO'].includes(loss.side)||!['YES','NO'].includes(loss.result)||loss.side===loss.result||
   loss.payoutMicros!=='0'||loss.feeMicros!=='0'||!Number.isSafeInteger(loss.occurredAtMs)||
   e.event_id!=='settlement:'+loss.id||e.digest!==digest(loss)||at(e.occurred_at)!==loss.occurredAtMs||
   String(e.cash_delta_micros)!=='0'||!e.intent_id)continue;
  const related=events.filter(r=>(r.payload as Row)?.market===loss.market);
  const b=related.find(r=>r.kind==='FILL');
  if(related.length!==2||!b||b.account_id!==account||b.intent_id!==e.intent_id)continue;
  const buy=b.payload as Fill;
  if(!buy.id||!buy.orderId||buy.clientOrderId!=='v13p-'+e.intent_id||buy.action!=='BUY'||buy.side!==loss.side||
   buy.quantityHundredths!==loss.quantityHundredths||!/^\d{1,12}$/.test(buy.quantityHundredths)||
   !Number.isSafeInteger(buy.priceMicros)||buy.priceMicros<=0||buy.priceMicros>=1000000||
   !/^[1-9]\d*$/.test(buy.grossMicros)||!/^\d+$/.test(buy.feeMicros)||
   BigInt(buy.quantityHundredths)*BigInt(buy.priceMicros)!==100n*BigInt(buy.grossMicros)||
   !Number.isSafeInteger(buy.occurredAtMs)||buy.occurredAtMs>loss.occurredAtMs||
   b.event_id!=='fill:'+buy.id||b.digest!==digest(buy)||at(b.occurred_at)!==buy.occurredAtMs||
   String(b.pnl_micros)!=='0'||String(b.cash_delta_micros)!==String(-BigInt(buy.grossMicros)-BigInt(buy.feeMicros))||
   String(e.pnl_micros)!==String(b.cash_delta_micros))continue;
  const covers=archives.filter(({s})=>s.observedAtMs>=loss.occurredAtMs&&s.historyFromMs<=buy.occurredAtMs);
  const sources=new Set(covers.map(({p})=>p.sourceObservationId));
  const snapshots=new Set(covers.map(({p})=>p.sourceSnapshotDigest));
  if(sources.size<2||snapshots.size<2||new Set(covers.map(({s})=>s.observedAtMs)).size<2)continue;
  const identity=digest(covers[0]!.s.identity);
  // Disagreement, duplicate IDs, multiple executions and residual inventory
  // disqualify the candidate. Never vote across contradictory captures.
  if(!covers.every(({s})=>{
   const settlements=s.settlements.filter(x=>x.id===loss.id||x.market===loss.market);
   const fills=relatedFills(s,buy);
   return digest(s.identity)===identity&&settlements.length===1&&digest(settlements[0])===e.digest&&
    fills.length===1&&digest(fills[0])===b.digest&&!s.positions.some(x=>x.market===loss.market);
  }))continue;
  out.push({loss,buy,identity,last:Math.max(...covers.map(({s})=>s.observedAtMs)),
   sourceIds:[...sources].sort(),snapshotDigests:[...snapshots].sort()});
 }
 return out;
}

/** Accounting projection only. No change to any signed snapshot or event. */
export function championAccountingLosses(base:Settlement[],snapshot:Snapshot,pairs?:Pair[]){
 if(!pairs?.length||process.env.STRATA_EXECUTION_RUNTIME_ROLE!=='CHAMPION')return base;
 const additional:Settlement[]=[];
 for(const {loss,buy,identity,last,sourceIds,snapshotDigests} of pairs){
  const current=base.filter(s=>s.id===loss.id||s.market===loss.market);
  if(current.length){
   requireProof(current.length===1&&digest(current[0])===digest(loss),fail);
   continue;
  }
  const fills=relatedFills(snapshot,buy);
  const orders=snapshot.orders.filter(o=>o.orderId===buy.orderId||o.request.clientOrderId===buy.clientOrderId);
  requireProof(snapshot.authenticated===true&&snapshot.complete===true&&snapshot.cashExact===true&&
   snapshot.unexplainedCashActivity===false&&snapshot.positions.length===0&&snapshot.orders.every(o=>o.terminal===true)&&
   digest(snapshot.identity)===identity&&Number.isSafeInteger(snapshot.observedAtMs)&&snapshot.observedAtMs>=last&&
   snapshot.historyFromMs<=buy.occurredAtMs&&new Set(sourceIds).size>=2&&new Set(snapshotDigests).size>=2&&
   fills.length===1&&digest(fills[0])===digest(buy)&&orders.length===1&&orders[0]!.orderId===buy.orderId&&
   orders[0]!.request.clientOrderId===buy.clientOrderId&&orders[0]!.request.action==='BUY'&&
   orders[0]!.request.market===buy.market&&orders[0]!.request.side===buy.side&&orders[0]!.filledHundredths===buy.quantityHundredths&&
   !additional.some(p=>p.id===loss.id||p.market===loss.market),fail);
  additional.push(loss);
 }
 return additional.length?[...base,...additional]:base;
}

/** Only inside the caller's existing held transaction. A complete current
 * history and immutable events must agree in BOTH directions. Never put
 * archival rows into the exchange snapshot or the signed cash receipt. */
export async function verifyChampionCashEvents(
 db:RuntimeScopeDb,owner:string,account:string,refs:RetainedZeroFillOrder[],
 snapshot:Snapshot,base:Settlement[],covered:boolean,checkTime:()=>number
){
 checkTime();
 requireProof(process.env.STRATA_EXECUTION_RUNTIME_ROLE==='CHAMPION'&&covered===true&&refs.length>=2&&
  snapshot.complete===true&&snapshot.authenticated===true&&snapshot.cashExact===true&&
  snapshot.unexplainedCashActivity===false&&snapshot.positions.length===0&&snapshot.orders.every(o=>o.terminal===true),fail);
 const {rows}=await db.query(`SELECT event_id,account_id,intent_id,kind,digest,payload,cash_delta_micros,pnl_micros,occurred_at
  FROM public.v13_production_event WHERE account_id=$1 ORDER BY event_id LIMIT 3001 FOR SHARE`,[account]);
 checkTime();
 const actual=new Map(rows.map(r=>[r.event_id,r]));
 requireProof(rows.length<=3000&&actual.size===rows.length&&rows.every(r=>r.account_id===account),fail);
 const pairs=await readChampionLossPairs(db,owner,account,refs,rows);
 checkTime();
 const settlements=championAccountingLosses(base,snapshot,pairs);
 const expected=[...snapshot.fills.map(v=>({key:'fill:'+v.id,kind:'FILL',value:v})),
  ...settlements.map(v=>({key:'settlement:'+v.id,kind:'SETTLEMENT',value:v}))];
 requireProof(expected.length===rows.length&&new Set(expected.map(x=>x.key)).size===rows.length,fail);
 for(const {key,kind,value} of expected){
  const row=actual.get(key);
  requireProof(row&&row.kind===kind&&row.digest===digest(value)&&row.digest===digest(row.payload),fail);
 }
 checkTime();
}
