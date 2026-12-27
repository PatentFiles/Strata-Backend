// Restricted, non-public entry only. The proof host supplies the authenticated
// quota connection and owns its cleanup. Never import the managed operator.
import {connectRestrictedHandoff} from './renewal-observer.review';
import type {Link,Pin} from './renewal-wire.review';
export * from './renewal-observer.review';

export async function prepareRenewalProofHost(proof:Link,input:Omit<Pin,'spki'>){
 try{
   const handoff=await connectRestrictedHandoff(proof,Object.freeze({...input}));
   const key=handoff.spki;
   if(typeof key!=='string'||!/^302a300506032b6570032100[0-9a-f]{64}$/.test(key)){
     await handoff.close();
     throw Error('observer_key_refused');
   }
   let spent=false;
   const close=async()=>{
     if(spent)return;
     spent=true;
     try{await handoff.close()}catch{throw Error('renewal_delivery_close_unconfirmed')}
   };
   return Object.freeze({
     kind:'AWAITING_REVIEW' as const,spki:key,authority:'NONE' as const,close,
     // The host receives only the independently verified public key and
     // reviewed digest. The original delivery adapter obtains the challenge
     // directly from the scoped inbox and enforces its five-second deadline.
     async observe(verifiedSpki:string,reviewedDigest:string,signalReady?:()=>Promise<void>){
       if(spent)throw Error('renewal_observer_spent');
       if(verifiedSpki!==key||typeof reviewedDigest!=='string'||!/^[0-9a-f]{64}$/.test(reviewedDigest)){
         await close();
         throw Error('renewal_review_scope_required');
       }
       spent=true;
       try{
         // The protected handoff closes its own delivery client in finally.
         const receipt=signalReady?await handoff.observe(reviewedDigest,signalReady):await handoff.observe(reviewedDigest);
         if(receipt.status!=='OBSERVATION_ONLY'||receipt.authority!=='NONE')
           throw Error('renewal_observation_refused');
         return Object.freeze({status:'OBSERVATION_ONLY',authority:'NONE'} as const);
       }catch{throw Error('renewal_observation_unconfirmed_no_retry')}
     }
   });
 }catch{throw Error('renewal_proof_host_unavailable')}
}
