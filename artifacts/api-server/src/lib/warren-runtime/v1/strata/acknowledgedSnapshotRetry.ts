import {canonical,type Identity,type Request,type Snapshot} from '../v13-production/types';
import {emptySnapshot,type OwnedKalshiRead} from './personalExchangeRead';
import {fillOrderGap,acknowledgedEntryGapStillMissing,acknowledgedEntryGapResolved,type AcknowledgedEntry} from './acknowledgedEntryHistoryGap';
import {createBoundedUnknownEntryReadRunner} from './boundedUnknownEntryReadRunner';

/** Warren-only read consistency repair. This has no ledger, order, lease-write,
 * rearm or worker-start port. The caller keeps its normal entry gate closed
 * until the returned full signed snapshot commits through the native ledger.
 * The persistent held fallback is left intact for unproved/persistent gaps. */
export async function retryAcknowledgedSnapshot(input:{
 initial:OwnedKalshiRead;identity:Identity;requests:Request[];now:()=>number;
 authorize:(signal:AbortSignal)=>Promise<AcknowledgedEntry|null>;
 read:(signal:AbortSignal)=>Promise<OwnedKalshiRead|{ok:false;reason:string}>;
}):Promise<{ok:true;snapshot:Snapshot;attempts:number}|{ok:false;reason:string;transportAbandoned:boolean}>{
 const gap=fillOrderGap(input.initial);
 if(!gap)return {ok:false,reason:'acknowledged_snapshot_gap_unverified',transportAbandoned:false};
 let pinned:AcknowledgedEntry|null=null;
 const missing=new Set<Error>();
 const result=await createBoundedUnknownEntryReadRunner({now:input.now,
  authorizeRead:async signal=>{
   signal.throwIfAborted();const entry=await input.authorize(signal);signal.throwIfAborted();
   if(!entry||!acknowledgedEntryGapStillMissing(input.initial,gap,entry)||
     pinned&&canonical(entry)!==canonical(pinned))throw Error('acknowledged_snapshot_scope_changed');
   pinned=entry;
  },
  read:async signal=>{
   const read=await input.read(signal);signal.throwIfAborted();
   if(!read.ok)throw Error('acknowledged_snapshot_read_unavailable');
   const snapshot=emptySnapshot(input.identity,read,input.requests);
   if(!('identity' in snapshot)){
    if(pinned&&acknowledgedEntryGapStillMissing(read,gap,pinned)){
     const error=Error('acknowledged_snapshot_order_not_visible');missing.add(error);throw error;
    }
    throw Error('acknowledged_snapshot_evidence_changed');
   }
   if(!pinned||!acknowledgedEntryGapResolved(read,snapshot,gap,pinned))throw Error('acknowledged_snapshot_evidence_unverified');
   // Recheck the same owner, exact lease and durable acknowledgment after GETs.
   const current=await input.authorize(signal);signal.throwIfAborted();
   if(!current||canonical(current)!==canonical(pinned))throw Error('acknowledged_snapshot_scope_changed');
   return snapshot;
  },
  retryReadFailure:error=>error instanceof Error&&missing.has(error),
 })();
 if(result.ok)return {ok:true,snapshot:result.snapshot,attempts:result.attempts};
 return {ok:false,reason:result.reason,transportAbandoned:result.reason==='recovery_deadline_transport_abandoned'};
}
