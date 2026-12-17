import type {DirectEvaluation} from "./directEntrySource";

// Audit only. The original refusal and ledger semantics never change.
// Only a failed check at the signed-order fence can attach elapsed times.
const expired="native_recross_signed_evidence_expired";
const mismatch="native_recross_signed_order_changed";
const fixed=new Set([
 "native_recross_before_commit","native_recross_claim_changed","native_recross_class_authority_changed",
 "native_recross_dispatch_custody","native_recross_durable_source_mismatch","native_recross_final_authority_missing",
 "native_recross_final_history_expired","native_recross_observation_invalid","native_recross_original_or_slot_invalid",
 "native_recross_original_source_invalid","native_recross_owner_or_reconciliation_changed",
 "native_recross_release_or_clock_changed","native_recross_requires_new_worker_observation",
 "native_recross_read_binding_changed","native_recross_risk_or_activation_changed",mismatch,"native_recross_slot_spent",
 "native_recross_staged_source_expired","native_recross_unowned_source","native_recross_worker_stopped"
]);
export type RecrossMismatch='age'|'missing_unique_terminal_zero'|'order_identity'|'request_content'|'account_identity'|'history_coverage'|'snapshot_clock'|'unclassified';
const detailCodes=new Set<RecrossMismatch>(['age','missing_unique_terminal_zero','order_identity','request_content','account_identity','history_coverage','snapshot_clock','unclassified']);
type Fence="prepare"|"claim"|"final";
type Sample="earlier"|"current"|"final";
type Failure=Readonly<{
 code:string;sourceId:string;owner:string|null;account:string;release:string|undefined;
 facts:Readonly<{recrossCheck:Fence;recrossSample:Sample;recrossEarlierAgeMs:number|null;
   recrossCurrentAgeMs:number|null;recrossFinalAgeMs:number|null;recrossMismatch:RecrossMismatch}>;
}>;
const issued=new WeakMap<Error,Failure>();
const verified=new WeakSet<Failure>();
export function signedRecrossFailure(source:DirectEvaluation,fence:Fence,sample:Sample,
 timedOut:boolean,now:number,earlier:number,current:number,final?:number,detail:RecrossMismatch='unclassified'):Error {
 const error=new Error(mismatch);
 const age=(t?:number)=>t!==undefined&&Number.isSafeInteger(t)&&Number.isSafeInteger(now)&&
   t>0&&now>=t&&now-t<=900000 ? now-t : null;
 const facts=Object.freeze({recrossCheck:fence,recrossSample:sample,recrossEarlierAgeMs:age(earlier),
   recrossCurrentAgeMs:age(current),recrossFinalAgeMs:age(final),recrossMismatch:timedOut?'age' as const:detailCodes.has(detail)?detail:'unclassified' as const});
 const failure=Object.freeze({code:timedOut?expired:mismatch,sourceId:source.id,
   owner:source.owner_user_id,account:source.account_id,release:source.worker_pin?.releaseSha,facts});
 issued.set(error,failure);
 verified.add(failure);
 return error;
}
export function nativeFailure(error:unknown) {
 return error instanceof Error?issued.get(error):undefined;
}
export function nativeAuditReason(error:Error):string|undefined {
 return issued.get(error)?.code??(fixed.has(error.message)?error.message:undefined);
}
export function nativeFailureFacts(failure:Failure|undefined, input:{
 sourceId?:string|null;ownerId:string;accountId:string;releaseSha:string;reasonCode:string;stage:string
}) {
 if(!failure||!verified.has(failure)||failure.sourceId!==input.sourceId||failure.owner!==input.ownerId||
    failure.account!==input.accountId||failure.release!==input.releaseSha||failure.code!==input.reasonCode||
    input.stage!==(failure.facts.recrossCheck==="prepare"?"PREPARE":"DISPATCH"))return undefined;
 return failure.facts;
}
