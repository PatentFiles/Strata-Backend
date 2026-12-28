import { takeFillOrderObservation } from './personalReadObservation';
import {canonical,digest,type Identity,type Request,type Snapshot} from '../v13-production/types';
import type {OwnedKalshiRead} from './personalExchangeRead';
import {fillOrderGap,acknowledgedEntryGapStillMissing,acknowledgedEntryGapResolved,type AcknowledgedEntry,type FillOrderGap} from './acknowledgedEntryHistoryGap';
import {createBoundedUnknownEntryReadRunner} from './boundedUnknownEntryReadRunner';

type Refused={ok:false;reason:string};
type Row=Record<string,unknown>;
const row=(x:unknown):Row=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Row:{};
const identifier=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
export const ACK_READ_BUDGET_MS=5500;
const retryOffsets=[0,1750,3650] as const;
const no=(reason:string,transportAbandoned=false)=>({ok:false as const,reason,transportAbandoned});

function exactFillSet(read:OwnedKalshiRead,gap:FillOrderGap){
 const fills=read.fills.map(row).filter(f=>f.order_id===gap.orderId);
 const ids=fills.map(f=>f.trade_id??f.fill_id);
 return ids.length>0&&ids.every(identifier)&&new Set(ids).size===ids.length&&
  canonical(fills.map(digest).sort())===canonical(gap.fillDigests);
}
function uniqueRawOrder(read:OwnedKalshiRead,entry:AcknowledgedEntry){
 const hits=read.orders.map(row).filter(o=>o.order_id===entry.orderId||o.client_order_id===entry.request.clientOrderId);
 return hits.length===1&&hits[0]?.order_id===entry.orderId&&hits[0]?.client_order_id===entry.request.clientOrderId;
}
function wait(ms:number,signal:AbortSignal):Promise<void>{
 if(ms<=0){signal.throwIfAborted();return Promise.resolve();}
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(signal.reason);return;}
  const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
  const abort=()=>{finish();reject(signal.reason);};
  const timer=setTimeout(()=>{finish();resolve();},ms);
  signal.addEventListener('abort',abort,{once:true});
 });
}

/** Champion-only. The caller still owns the entry fence and commits through
 * normal native reconciliation. No order, ledger, rearm or lease-write port. */
export async function retryChampionAcknowledgedSnapshot(input:{
 initial:OwnedKalshiRead;identity:Identity;requests:Request[];now:()=>number;externalSignal:AbortSignal;
 authorize:(gap:FillOrderGap,signal:AbortSignal)=>Promise<AcknowledgedEntry|null>;
 read:(signal:AbortSignal)=>Promise<OwnedKalshiRead|Refused>;
 map:(identity:Identity,read:OwnedKalshiRead,requests:Request[])=>Snapshot|Refused;
 isFillOrderError:(refusal:Refused)=>boolean;
 waitUntil?:(remainingMs:number,signal:AbortSignal)=>Promise<void>;
}):Promise<{ok:true;snapshot:Snapshot;attempts:number}|ReturnType<typeof no>>{
 const noteValidated=takeFillOrderObservation(input.initial,input.identity,input.requests);
 const gap=fillOrderGap(input.initial);
 if(!gap||!exactFillSet(input.initial,gap))return no('acknowledged_snapshot_gap_unverified');
 const start=input.now();
 if(!Number.isSafeInteger(start)||start<=0||!Number.isSafeInteger(start+ACK_READ_BUDGET_MS))return no('acknowledged_snapshot_clock_invalid');
 let pinned:AcknowledgedEntry|null=null,attempt=0;
 const stillMissing=new Set<Error>();
 const result=await createBoundedUnknownEntryReadRunner({
  now:input.now,deadlineMs:start+ACK_READ_BUDGET_MS,externalSignal:input.externalSignal,
  authorizeRead:async signal=>{
   signal.throwIfAborted();
   const target=start+retryOffsets[attempt++]!;
   let remaining=target-input.now();
   while(remaining>0){
    await (input.waitUntil??wait)(remaining,signal);
    signal.throwIfAborted();
    const next=target-input.now();
    // Backwards/stalled wall clocks do not reset the bounded read budget.
    if(next>=remaining)throw Error('acknowledged_snapshot_backoff_clock_invalid');
    remaining=next;
   }
   const entry=await input.authorize(gap,signal);signal.throwIfAborted();
   const request=entry&&input.requests.filter(r=>r.clientOrderId===entry.request.clientOrderId);
   if(!entry||!request||request.length!==1||canonical(request[0])!==canonical(entry.request)||
     !acknowledgedEntryGapStillMissing(input.initial,gap,entry)||
     pinned&&canonical(entry)!==canonical(pinned))throw Error('acknowledged_snapshot_scope_changed');
   pinned=entry;
  },
  read:async signal=>{
   const read=await input.read(signal);signal.throwIfAborted();
   if(!read.ok||!pinned||!exactFillSet(read,gap))throw Error('acknowledged_snapshot_evidence_changed');
   const snapshot=input.map(input.identity,read,input.requests);
   if(!('identity' in snapshot)){
    if(input.isFillOrderError(snapshot)&&acknowledgedEntryGapStillMissing(read,gap,pinned)){
     const error=Error('acknowledged_snapshot_order_not_visible');stillMissing.add(error);throw error;
    }
    throw Error('acknowledged_snapshot_evidence_changed');
   }
   if(!uniqueRawOrder(read,pinned)||!acknowledgedEntryGapResolved(read,snapshot,gap,pinned))
    throw Error('acknowledged_snapshot_evidence_unverified');
   const current=await input.authorize(gap,signal);signal.throwIfAborted();
   if(!current||canonical(current)!==canonical(pinned))throw Error('acknowledged_snapshot_scope_changed');
   return snapshot;
  },
  retryReadFailure:error=>error instanceof Error&&stillMissing.has(error),
 })();
 if(result.ok){
  noteValidated?.();
  return {ok:true,snapshot:result.snapshot,attempts:result.attempts};
 }
 return no(result.reason,result.reason==='recovery_deadline_transport_abandoned');
}
