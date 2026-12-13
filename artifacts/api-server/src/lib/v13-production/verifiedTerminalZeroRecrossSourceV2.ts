import {randomUUID} from 'node:crypto';
import {readRecrossProducerWitness,assertDirectEntryQuoteEvidence,type V2RecrossProducerWitness} from './directEntrySource';
import {ProductionLedger} from './ledger';
import {digest,type Snapshot} from './types';
import {inspectFreshCommittedTerminalZero} from './terminalZeroVenueBoundary.fixture';
type Args=Readonly<{enabled?:boolean; witness:V2RecrossProducerWitness; accountId:string;ownerId:string;market:string;
 policyHash:string;releaseSha:string;reviewId:string;holderId:string;fencingToken:string;originalIntentId:string;
 supersedesSourceId?:string;priorReceiptId:string;currentReceiptId:string;priorSnapshot:Snapshot;currentSnapshot:Snapshot;now:()=>number}>;
const blocked=(reason:string)=>({status:'REFUSED' as const,reason,executionAuthority:'NONE' as const});
const at=(t:unknown)=>t instanceof Date?t.getTime():Date.parse(String(t));
/** Candidate persistence only. Declares no intent, ownership capability, or send permission. */
export async function recordVerifiedRecrossSourceV2(ledger:ProductionLedger,p:Args){
 if(p.enabled!==true)return blocked('v2_disabled');
 const w=readRecrossProducerWitness(p.witness);
 if(!w||ledger.accountId!==p.accountId||w.source.account_id!==p.accountId||w.source.owner_user_id!==p.ownerId||
    w.source.market_ticker!==p.market||w.source.worker_pin?.releaseSha!==p.releaseSha||
    w.source.worker_pin?.holderId!==p.holderId||w.source.worker_pin?.fencingToken!==p.fencingToken||
    w.source.price_retry_of||w.source.fresh_cross!==true||w.source.qualifying_trigger!==true)
  return blocked('v2_producer_scope_invalid');
 return ledger.transaction(async(tx,a)=>{
  const now=p.now();
  const old=at(w.source.evaluated_at);
  if(!Number.isSafeInteger(now)||old>now||now-w.source.original_oldest_ms>5000||now>=w.source.market_close_ms)
   return blocked('v2_crossing_stale');
  try{assertDirectEntryQuoteEvidence(w.source,now);}catch{return blocked('v2_book_invalid');}
  if(w.prevProviderMs<=p.priorSnapshot.observedAtMs||w.prevReceivedMs<=p.priorSnapshot.observedAtMs||
    w.source.original_oldest_ms<=p.priorSnapshot.observedAtMs)
   return blocked('v2_crossing_not_after_zero_reconciliation');
  if(a.owner_user_id!==p.ownerId||a.key_fingerprint!==w.source.worker_pin?.credentialFingerprint||
    a.kill_switch!==false||a.execution_enabled!==true||a.blocked_reason!==null)
   return blocked('v2_account_scope');
  const [lease]=(await tx.query(`SELECT * FROM private.kalshi_account_worker_lease
     WHERE execution_account_id=$1 FOR SHARE`,[p.accountId])).rows;
  if(!lease||lease.owner_user_id!==p.ownerId||lease.holder_id!==p.holderId||String(lease.fencing_token)!==p.fencingToken||
    lease.credential_fingerprint!==a.key_fingerprint||lease.state!=='owned'||lease.account_kill||!lease.arm_requested||
    !Number.isSafeInteger(at(lease.heartbeat_at))||at(lease.heartbeat_at)>now||now-at(lease.heartbeat_at)>5000)
   return blocked('v2_lease_scope');
  const [eligible]=(await tx.query(`SELECT 1 FROM strata_terminal_zero_candidate.eligibility WHERE
    account_id=$1 AND market=$2 AND owner_id=$3 AND policy_hash=$4 AND release_sha=$5 AND review_id=$6
    AND enabled AND expires_at>clock_timestamp() FOR SHARE`,[p.accountId,p.market,p.ownerId,p.policyHash,p.releaseSha,p.reviewId])).rows;
  if(!eligible)return blocked('v2_review_missing');
  const [r]=(await tx.query(`SELECT to_jsonb(i) intent,to_jsonb(o) current_observation,to_jsonb(q) prior_observation,
    (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND NOT j.terminal
      AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))) unresolved,
    (SELECT count(*)::int FROM public.v13_production_position pn WHERE pn.account_id=i.account_id AND pn.quantity_hundredths<>0) positions
    FROM public.v13_production_intent i JOIN public.strata_direct_entry_source src ON src.id=i.direct_source_id
    AND src.account_id=i.account_id AND src.market_ticker=i.market AND src.entry_generation=1
    JOIN public.v13_production_observation o ON o.id=$3 AND o.account_id=i.account_id
    JOIN public.v13_production_observation q ON q.id=$4 AND q.account_id=i.account_id
    WHERE i.account_id=$1 AND i.id=$2 AND i.market=$5 AND i.policy_hash=$6
      AND src.id<>$7 AND q.observed_at<to_timestamp($8::double precision/1000)`,
    [p.accountId,p.originalIntentId,p.currentReceiptId,p.priorReceiptId,p.market,p.policyHash,w.source.id,w.prevProviderMs])).rows;
  if(!r)return blocked('v2_distinct_original_missing');
  const proof=(snap:Snapshot,obs:Record<string,unknown>,account:Record<string,unknown>,clock:number)=>inspectFreshCommittedTerminalZero({
    accountId:p.accountId,ownerId:p.ownerId,intentId:p.originalIntentId,account,intent:r.intent,observation:obs,
    snapshot:snap,nowMs:clock,localNonterminalCount:r.unresolved,localPositionCount:r.positions,
  });
  const aobj=a as unknown as Record<string,unknown>;
  const current=proof(p.currentSnapshot,r.current_observation,aobj,now);
  const prior=proof(p.priorSnapshot,r.prior_observation,{...aobj,
    reconciled_at:new Date(p.priorSnapshot.observedAtMs),evidence_digest:digest(p.priorSnapshot),cash_micros:p.priorSnapshot.cashMicros},
    at(r.prior_observation.observed_at));
  if(!current.ok||!prior.ok)return blocked('v2_terminal_zero_or_flat_unverified');
  const [priorSource]=(await tx.query(`SELECT * FROM strata_terminal_zero_candidate.verified_v2_source
     WHERE account_id=$1 AND market=$2 ORDER BY fencing_token DESC LIMIT 1`,[p.accountId,p.market])).rows;
  if(priorSource){
   if(!p.supersedesSourceId)return blocked('v2_crossing_already_recorded');
   const freshProofAt=Math.min(w.prevProviderMs,w.prevReceivedMs,w.source.original_oldest_ms);
   if(priorSource.id!==p.supersedesSourceId||priorSource.original_intent_id!==p.originalIntentId||
     priorSource.body_digest!==digest(priorSource.body)||priorSource.body?.ownerId!==p.ownerId||
     priorSource.body?.policyHash!==p.policyHash||priorSource.body?.releaseSha!==p.releaseSha||
     priorSource.body?.reviewId!==p.reviewId||BigInt(p.fencingToken)<=BigInt(priorSource.fencing_token)||
     p.holderId===priorSource.body?.holderId||!Number.isSafeInteger(priorSource.body?.originalOldestAtMs)||
     !Number.isSafeInteger(priorSource.body?.observedAtMs)||
     freshProofAt<=Math.max(priorSource.body.originalOldestAtMs,priorSource.body.observedAtMs))
    return blocked('v2_replacement_requires_fresh_proof_and_new_fence');
   // Signed expiry releases cash, never the one later ENTRY. A native attempt
   // has no shadow claim. Count it under the same locked account, including a
   // terminal BLOCKED row, without depending on optional rehearsal columns.
   const attempt=await tx.query(`SELECT 1 FROM strata_terminal_zero_candidate.prepare_claim
     WHERE account_id=$1 AND market=$2
     UNION ALL SELECT 1 FROM strata_terminal_zero_candidate.claim WHERE account_id=$1 AND market=$2
     UNION ALL SELECT 1 FROM public.v13_production_intent
       WHERE account_id=$1 AND market=$2 AND kind='ENTRY' AND id<>$3
     LIMIT 1`,[p.accountId,p.market,p.originalIntentId]);
   if(attempt.rowCount)return blocked('v2_replacement_attempt_already_claimed');
  }else if(p.supersedesSourceId)return blocked('v2_replacement_prior_source_missing');
  const id=randomUUID();
  const receipt={schema:'TERMINAL_ZERO_RECROSS_SOURCE_V2',id,accountId:p.accountId,ownerId:p.ownerId,market:p.market,
    policyHash:p.policyHash,releaseSha:p.releaseSha,reviewId:p.reviewId,fencingToken:p.fencingToken,holderId:p.holderId,previousSourceId:priorSource?.id??null,
    priorReceiptId:prior.observationId,currentReceiptId:current.observationId,originalIntentId:p.originalIntentId,
    producerObservationId:w.source.id,observedAtMs:old,previousProviderAtMs:w.prevProviderMs,originalOldestAtMs:w.source.original_oldest_ms,
    direction:w.source.direction,quoteDigest:w.source.direct_quote_evidence.normalizedBookDigest,entryOffer:w.source.entry_offer,
    executionAuthority:'NONE'};
  const result=await tx.query(`INSERT INTO strata_terminal_zero_candidate.verified_v2_source
   (id,account_id,market,original_intent_id,producer_observation_id,prior_receipt_id,current_receipt_id,body,body_digest,fencing_token,previous_source_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
   [id,p.accountId,p.market,p.originalIntentId,w.source.id,prior.observationId,current.observationId,JSON.stringify(receipt),digest(receipt),p.fencingToken,priorSource?.id??null]);
  return result.rowCount===1?{status:'VERIFIED_SOURCE_ONLY' as const,id,executionAuthority:'NONE' as const}:blocked('v2_crossing_already_recorded');
 },{lockTimeoutMs:1200});
}
