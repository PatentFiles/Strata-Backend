import {createHash} from 'node:crypto';
import {canonical,digest,hash,int,requireThat,WARREN_VALUE_SPEC_HASH,NO_AUTHORITY} from './spec';
import {initialLifecycle,transition,type LifecycleEvent,type LifecycleState} from './lifecycle';
export type LifecycleJournal={version:'WARREN_VALUE_JOURNAL_V3';dataKind:'RECORDED_EVENTS'|'SYNTHETIC_TEST';specHash:string;
 accountBinding:string;policyHash:string;fence:string;entries:{seq:number;previousHash:string;event:LifecycleEvent;hash:string}[];seal:string;};
export function journalEntryHash(seq:number,previousHash:string,event:LifecycleEvent){return digest({version:'WV3_JOURNAL_ENTRY',seq,previousHash,event});}
/** Restart from original events, not a user-provided claimed cash/state. Chain
 * integrity prevents accidental omissions/edits; not a provider signature.
 * Repeat events replay idempotently. This never executes the returned effects. */
export function replayLifecycle(j:LifecycleJournal){
 requireThat(j?.version==='WARREN_VALUE_JOURNAL_V3'&&j.specHash===WARREN_VALUE_SPEC_HASH&&['RECORDED_EVENTS','SYNTHETIC_TEST'].includes(j.dataKind)&&
  hash(j.accountBinding)&&hash(j.policyHash)&&hash(j.seal)&&Array.isArray(j.entries)&&j.entries.length<=50000,'journal_contract_invalid');
 let state=initialLifecycle(j.accountBinding,j.policyHash,j.fence),previous='0'.repeat(64);const effects=[] as {seq:number;effects:ReturnType<typeof transition>['effects']}[];
 for(let i=0;i<j.entries.length;i++){const e=j.entries[i]!;requireThat(e.seq===i+1&&e.previousHash===previous&&hash(e.hash)&&e.hash===journalEntryHash(e.seq,previous,e.event),'journal_hash_sequence_invalid');
  const next=transition(state,e.event);state=next.state;effects.push({seq:e.seq,effects:next.effects});previous=e.hash;
 }
 requireThat(previous===j.seal,'journal_seal_invalid');
 return {version:'WARREN_VALUE_LIFECYCLE_REPLAY_V3',specHash:WARREN_VALUE_SPEC_HASH,dataKind:j.dataKind,journalDigest:digest(j),
  chainVerified:true,providerAuthenticityVerified:false,events:j.entries.length,state,stateDigest:digest(state),effects,
  previewSubmissions:effects.reduce((n,e)=>n+e.effects.filter(x=>x.type==='SUBMIT_ONCE').length,0),
  previewCancellations:effects.reduce((n,e)=>n+e.effects.filter(x=>x.type==='CANCEL_ONCE').length,0),...NO_AUTHORITY};
}
export function buildSyntheticJournal(scope:{accountBinding:string;policyHash:string;fence:string},events:LifecycleEvent[]):LifecycleJournal{
 let previous='0'.repeat(64);const entries=events.map((event,i)=>{const seq=i+1,h=journalEntryHash(seq,previous,event),entry={seq,previousHash:previous,event,hash:h};previous=h;return entry;});
 return {version:'WARREN_VALUE_JOURNAL_V3',dataKind:'SYNTHETIC_TEST',specHash:WARREN_VALUE_SPEC_HASH,...scope,entries,seal:previous};
}
