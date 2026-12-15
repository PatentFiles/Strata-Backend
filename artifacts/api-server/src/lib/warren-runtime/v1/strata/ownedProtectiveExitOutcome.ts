import {isDurableProtectiveExitNoSend,type dispatchReviewedProtectiveExitOnce} from "./ownerFeeEmergencyExitSignedDispatch";
import type {TechnicalReleaseEntryGate} from "./technicalReleaseEntryGate";

export class ProtectiveExitOutcomeReadPending extends Error {
 constructor(){super("protective_exit_exchange_reconciliation_unavailable");}
}

/** Trusted supervisor continuation only, never an approval or order entrypoint.
 * A known local no-send may reconcile without latching STOP. Only the supplied
 * existing signed-reconciliation path can reopen the technical gate after
 * proving flatness and all approvals. Only a known signed GET interruption
 * after a witnessed POST uses the scoped temporary hold. Other uncertain
 * results or a failed owner-ledger commit keep the ordinary sticky hold. */
export async function reconcileOwnedProtectiveExitOutcome(input:{
 outcome:Awaited<ReturnType<typeof dispatchReviewedProtectiveExitOnce>>;
 ownerId:string;accountId:string;reservationId:string;
 technicalRelease:Pick<TechnicalReleaseEntryGate,"beginReconciliation">;
 state:{entriesAuthorized?:boolean};
 reconcile:()=>Promise<void>;
 reportStickyEntryHold?:()=>void;
}):Promise<void>{
 input.technicalRelease.beginReconciliation();
 try{
  const outcome=input.outcome;
  if(outcome.state==="UNKNOWN"&&outcome.postAttempted===true&&
     outcome.reason==="protective_exit_exchange_reconciliation_unavailable")
   throw new ProtectiveExitOutcomeReadPending();
  if(outcome.state!=="RECONCILED"&&!isDurableProtectiveExitNoSend(outcome,input))
   throw Error(outcome.reason);
  await input.reconcile();
 }catch(error){
  input.technicalRelease.beginReconciliation();
  if(!(error instanceof ProtectiveExitOutcomeReadPending)){
   if(input.state.entriesAuthorized===true){
    try { input.reportStickyEntryHold?.(); } catch { /* Advisory only. */ }
   }
   input.state.entriesAuthorized=false;
  }
  throw error;
 }
}
