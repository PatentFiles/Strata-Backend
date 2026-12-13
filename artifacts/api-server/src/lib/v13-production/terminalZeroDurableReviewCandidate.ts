import {ProductionLedger,type Account} from './ledger';
import type {Snapshot} from './types';
import {inspectFreshCommittedTerminalZero} from './terminalZeroVenueBoundary.fixture';
type Db=NonNullable<ReturnType<ProductionLedger['currentTransaction']>>;
type Row=Record<string,unknown>;
type ClaimScope=Readonly<{accountId:string;ownerId:string;market:string;policyHash:string;releaseSha:string;
 reviewId:string;holderId:string;fencingToken:string;originalIntentId:string;orderId:string;
 priorReconciliationId:string;reconciliationId:string;laterCrossingId:string;intentId:string}>;
type Input=Readonly<{enabled?:boolean;scope:ClaimScope;currentSnapshot:Snapshot;priorSnapshot:Snapshot;
 now:()=>number;writeInertWitness?:(tx:Db,scope:ClaimScope)=>Promise<void>}>;
/** Internal review candidate. The passed snapshots must come directly from the worker's
 * authenticated reader and immutable reconciliation records, not a boundary request.
 * Requires a scoped reviewed DB eligibility row and a same-transaction terminal BLOCKED witness.
 * Missing gate or evidence rejects; no production import/startup/write role or order path included.
 */
export async function stageTerminalZeroCandidate(ledger:ProductionLedger,input:Input){
 const {scope:s}=input;
 if(input.enabled!==true||ledger.accountId!==s.accountId||!input.writeInertWitness)
  return {state:'DISABLED' as const,executionAuthority:'NONE' as const};
 return ledger.transaction(async(tx,a)=>{
  const row=(await tx.query(`SELECT to_jsonb(i) intent,to_jsonb(o) observation,to_jsonb(q) earlier_observation,
      (SELECT count(*)::int FROM public.v13_production_intent j WHERE j.account_id=i.account_id AND NOT j.terminal
         AND NOT (j.kind='EXIT' AND private.strata_has_economic_exit_discharge(j.account_id,j.client_order_id))) unresolved,
      (SELECT count(*)::int FROM public.v13_production_position p WHERE p.account_id=i.account_id AND p.quantity_hundredths<>0) positions
     FROM public.v13_production_intent i
     JOIN public.v13_production_observation o ON o.id=$3 AND o.account_id=i.account_id
     JOIN public.v13_production_observation q ON q.id=$4 AND q.account_id=i.account_id
     WHERE i.account_id=$1 AND i.id=$2 AND i.market=$5 AND i.exchange_order_id=$6
       AND i.policy_hash=$7`,[s.accountId,s.originalIntentId,s.reconciliationId,s.priorReconciliationId,s.market,s.orderId,s.policyHash])).rows[0];
  if(!row)throw new Error('terminal_zero_candidate_evidence_missing');
  const flat=(account:Account|Row,observation:Row,snapshot:Snapshot,nowMs:number)=>inspectFreshCommittedTerminalZero({
    accountId:s.accountId,ownerId:s.ownerId,intentId:s.originalIntentId,account:account as unknown as Row,intent:row.intent,
    observation,snapshot,nowMs,localNonterminalCount:row.unresolved,localPositionCount:row.positions,
  });
  const current=flat(a,row.observation,input.currentSnapshot,input.now());
  if(!current.ok)throw new Error(current.reason);
  const earlier=flat({...a,evidence_digest:row.earlier_observation.payload.fullSnapshotDigest,
    reconciled_at:new Date(input.priorSnapshot.observedAtMs),cash_micros:input.priorSnapshot.cashMicros},
    row.earlier_observation,input.priorSnapshot,Date.parse(row.earlier_observation.observed_at));
  if(!earlier.ok)throw new Error(earlier.reason);
  const claim=await tx.query(`INSERT INTO strata_terminal_zero_candidate.claim
   (account_id,market,owner_id,policy_hash,release_sha,review_id,holder_id,fencing_token,
      original_intent_id,original_order_id,original_snapshot_digest,prior_reconciliation_id,reconciliation_id,intent_id,later_crossing_id)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
   ON CONFLICT DO NOTHING RETURNING intent_id`,
   [s.accountId,s.market,s.ownerId,s.policyHash,s.releaseSha,s.reviewId,s.holderId,s.fencingToken,
    s.originalIntentId,s.orderId,current.snapshotDigest,s.priorReconciliationId,s.reconciliationId,s.intentId,s.laterCrossingId]);
  if(claim.rowCount!==1)return {state:'ALREADY_CLAIMED' as const,executionAuthority:'NONE' as const};
  await input.writeInertWitness!(tx,s);
  // Forced now so no candidate claim can be returned before PostgreSQL validates
  // the immutable non-orderable intent relationship in this same transaction.
  await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
  return {state:'REVIEW_WITNESS_ONLY' as const,executionAuthority:'NONE' as const};
 },{lockTimeoutMs:1200});
}

