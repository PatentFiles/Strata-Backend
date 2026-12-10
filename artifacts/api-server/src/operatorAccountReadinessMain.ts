import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {randomUUID} from 'node:crypto';
import {BUILD_PROVENANCE} from './lib/buildProvenance';

/** Explicit administrator CLI, never an HTTP endpoint or background worker.
 * Run beside the database to retain the normal FIVE-second final snapshot
 * deadline; cross-region operator terminals must not relax that deadline.
 * Records only freshly verified, already-matching cash for a stopped account.
 * No new funds, approvals, financial terms, HOLD binding, ARM/START or orders.
 */
async function main(){
 const args=process.argv.slice(2);
 assert.equal(args.length,8,'explicit_scope_release_and_operator_required');
 assert.equal(args[0],'--record-matching-cash');
 const [owner,account,release,operator]=[args[1],args[3],args[5],args[7]];
 assert.equal(args[2],'--account');assert.equal(args[4],'--expected-sha');assert.equal(args[6],'--operator');
 assert.match(owner!,/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
 assert.match(account!,/^strata-account-[a-f0-9]{24}$/);
 assert.match(release!,/^[a-f0-9]{40}$/);
 assert.ok(operator&&operator.length>=3&&operator.length<=160&&!/[\r\n]/.test(operator));
 assert.ok(BUILD_PROVENANCE,'build_identity_unavailable');
 assert.equal(BUILD_PROVENANCE.revision,release,'build_identity_changed');
 assert.equal(process.env.RAILWAY_GIT_COMMIT_SHA,release,'runtime_identity_changed');
 assert.equal(process.env.NODE_ENV,'production');
 // Process-local denial only. Never rewrite service configuration.
 for(const key of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])process.env[key]='false';
 const originalFetch=globalThis.fetch;let signedGets=0;
 globalThis.fetch=(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
  const request=input instanceof Request?input:null;
  const url=new URL(request?request.url:String(input));
  assert.equal(String(init?.method??request?.method??'GET').toUpperCase(),'GET','maintenance_write_transport_denied');
  assert.equal(url.origin,'https://external-api.kalshi.com','maintenance_unexpected_host');
  assert.ok(++signedGets<=160,'maintenance_read_budget_exceeded');
  const timeout=AbortSignal.timeout(15000),supplied=init?.signal??request?.signal;
  return originalFetch(input,{...init,signal:supplied?AbortSignal.any([timeout,supplied]):timeout});
 }) as typeof fetch;
 const {pool}=await import('@workspace/db');
 const {collectCommissioningCashEvidence}=await import('./lib/strata/ownerSignedExchangeReleaseProof');
 const {commitCommissioningCashEvidence}=await import('./lib/strata/ownerCommissioningCashTransition');
 const {digest}=await import('./lib/v13-production/types');
 const timer=setTimeout(()=>{console.error('operator_readiness_timeout_no_retry');process.exit(2);},60000);
 try{
  const before=(await pool.query(`SELECT id,owner_user_id,policy_id,cash_micros::text,initial_cash_micros::text,reserved_micros::text,
    kill_switch,execution_enabled,blocked_reason,commissioned,owner_held_policy
    FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid`,[account,owner])).rows;
  assert.equal(before.length,1);const a=before[0]!;
  assert.equal(a.kill_switch,true);assert.equal(a.execution_enabled,false);assert.equal(a.commissioned,true);
  assert.equal(a.reserved_micros,'0');assert.equal(a.blocked_reason,null);
  const deadline=performance.now()+15000;
  const {proof,evidence}=await collectCommissioningCashEvidence(owner!);
  assert.ok(proof.ok&&evidence,'signed_history_or_matching_cash_unverified');
  assert.equal(evidence.initialFundingCandidate,false);assert.equal(evidence.account.id,account);
  assert.equal(evidence.snapshot.cashMicros,a.cash_micros,'no_cash_correction_authorized');
  const result=await commitCommissioningCashEvidence(owner!,evidence,null,pool,Date.now,deadline);
  const after=(await pool.query(`SELECT policy_id,cash_micros::text,initial_cash_micros::text,reserved_micros::text,
    kill_switch,execution_enabled,blocked_reason,commissioned,owner_held_policy,reconciled_at
    FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid`,[account,owner])).rows[0];
  assert.ok(after);
  for(const key of ['policy_id','cash_micros','initial_cash_micros','reserved_micros','kill_switch','execution_enabled','blocked_reason','commissioned','owner_held_policy'])
   assert.deepEqual(after[key],a[key],'unrequested_account_change:'+key);
  const receiptId=randomUUID(),payload={version:1,operator,ownerId:owner,accountId:account,releaseSha:release,
   authority:'OPERATOR_MATCHING_CASH_MAINTENANCE_NOT_OWNER_CONSENT',result,historyDigest:evidence.historyDigest,
   snapshotDigest:digest(evidence.snapshot),cashMicros:after.cash_micros,reconciledAt:after.reconciled_at,
   signedGets,tradingAuthorized:false,ordersSubmitted:0,transfersSubmitted:0};
  await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,'OPERATOR_MATCHING_CASH_MAINTENANCE',$3,$4)`,
   [receiptId,account,payload,digest(payload)]);
  console.log(JSON.stringify({event:'operator_matching_cash_result',...payload,receiptId}));
  if(!result.ok)process.exitCode=1;
 }finally{clearTimeout(timer);await pool.end();}
}
main().catch(error=>{
 console.error(JSON.stringify({event:'operator_readiness_failed',reason:typeof error?.message==='string'&&/^[a-zA-Z0-9_: -]{1,160}$/.test(error.message)?error.message:'operator_precondition_or_evidence_failed',tradingAuthorized:false}));process.exitCode=1;
});
