# Fixture-only locked shadow 

Exact passing source against existing venue-boundary fixture. New filename: artifacts/api-server/src/lib/v13-production/terminalZeroLockedShadow.fixture.ts. Mac native PostgreSQL 17.11 result: one would-evaluate telemetry, default off, wrong fence and policy refused, worker STOP refused, no real orders or runtime wiring. Uses current real account row and normalized signed test reads; not a separate approved deployment policy, durable claim, or executable crossing/market-order authority.

```diff
index 9da6d83..7f239a6 100644
--- a/artifacts/api-server/src/lib/strata/heldSupervisorDispatch.postgres.fixture.ts
+++ b/artifacts/api-server/src/lib/strata/heldSupervisorDispatch.postgres.fixture.ts
@@ -27,6 +27,7 @@ import {pool,type Pool} from '@workspace/db';
 import {installRestrictedProtectiveRuntime,assertRestrictedAuthority,assertRestrictedOutcome,restrictedRuntimeDiagnostics,beginRestrictedRuntimeDiagnostics} from './restrictedProtectiveRuntime.fixture';
 import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
 import {digest,type Request,type Snapshot} from '../v13-production/types';
+import {inspectTerminalZeroUnderWorkerLock} from '../v13-production/terminalZeroLockedShadow.fixture';
 import {inspectFreshCommittedTerminalZero} from '../v13-production/terminalZeroVenueBoundary.fixture';
 import {reconciliationObservation} from '../v13-production/reconciliationObservation';
 import {conservativeExitFeeMicros} from '../v13-production/fractionalExitFee';
@@ -1300,7 +1301,7 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
   }
   for(const migration of ['20261125205247_owner_arm_preparation','20261126004500_economic_settlement_receipt','20261126113609_economic_exit_obligation_discharge'])
    await setup.query(readFileSync('../../supabase/migrations/'+migration+'.sql','utf8'));
-  if(priceRetry){
+  if(priceRetry||zeroRecross){
    await setup.query("DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN CREATE ROLE strata_api_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_paper_runtime') THEN CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$; GRANT USAGE ON SCHEMA private TO strata_api_runtime");
    await setup.query(readFileSync('../../supabase/migrations/20261127021634_direct_price_refusal_retry.sql','utf8'));
    const privileges=(await setup.query("SELECT has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','SELECT') api_read,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','INSERT') api_insert,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','UPDATE') api_update,has_table_privilege('strata_api_runtime','private.strata_direct_price_refusal','DELETE') api_delete,has_table_privilege('anon','private.strata_direct_price_refusal','SELECT') anon_read,has_table_privilege('authenticated','private.strata_direct_price_refusal','INSERT') browser_insert,has_table_privilege('strata_paper_runtime','private.strata_direct_price_refusal','SELECT') paper_read")).rows[0];
@@ -1506,14 +1507,32 @@ export async function runEconomicDischargeFullCycle(priceRetry=false,replay?: "s
     recrossOffer=true;btc=99990;
     const priorReads=reads;
     await until(async()=>reads>=priorReads+2,describe);btc=100010;
-    const blocked=async()=> (await setup.query(`SELECT facts FROM private.strata_live_decision_log_v1
+    const blocked=async()=> (await setup.query(`SELECT id,facts FROM private.strata_live_decision_log_v1
       WHERE execution_account_id=$1 AND reason_code='crossing_already_consumed'
       AND facts->>'qualifyingTrigger'='true' AND facts->>'freshCross'='true' AND (facts->>'entryOffer')::numeric=.46`,[account])).rows;
     await until(async()=>(await blocked()).length>0,describe,8500);
+    const [{id:candidateObservedId}]=await blocked();
+    const lease=(await setup.query(`SELECT holder_id,fencing_token,credential_fingerprint
+     FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1`,[account])).rows[0];
+    const opts={scope:{accountId:account,ownerId:owner,market:successor,policyHash,releaseSha:sha,
+      holderId:lease.holder_id,fencingToken:String(lease.fencing_token),credentialFingerprint:lease.credential_fingerprint,
+      priorIntentId:first[0].id,earlierZeroObservedAtMs:verified.sourceObservedAtMs,candidateObservedId},
+      fixtureSnapshots:signedWorkerSnapshots,now:Date.now};
+    const ledger=new ProductionLedger(setup,account);
+    assert.deepEqual(await inspectTerminalZeroUnderWorkerLock(ledger,opts),{outcome:'REFUSED',reason:'shadow_disabled',executionAuthority:'NONE'});
+    const locked=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true});
+    assert.deepEqual(locked,{outcome:'SHADOW_WOULD_EVALUATE',executionAuthority:'NONE'});
+    const staleFence=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true,scope:{...opts.scope,fencingToken:'-1'}});
+    assert.equal(staleFence.reason,'worker_lease_changed');
+    const wrongPolicy=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true,scope:{...opts.scope,policyHash:'other'}});
+    assert.equal(wrongPolicy.outcome,'REFUSED');
     assert.equal(submitted.length,1);assert.deepEqual(await state(),first);assert.equal(first[0].sources,1);
     assert.equal(httpErrors.length,0,JSON.stringify(httpErrors));assert.equal(fills.length,0);
     const stopped=await control.stop({userId:owner,accountId:account,action:'STOP'});
     assert.equal(stopped.workerStopped,true);
+    const afterStop=await inspectTerminalZeroUnderWorkerLock(ledger,{...opts,enabled:true});
+    assert.equal(afterStop.outcome,'REFUSED');
+    console.log('STRATA_LOCKED_TERMINAL_ZERO_SHADOW_PASS',JSON.stringify({shadowWouldEvaluate:1,defaultOff:true,wrongFenceDenied:true,wrongPolicyDenied:true,afterStopDenied:true,realOrders:0}));
     console.log('STRATA_494_TERMINAL_ZERO_RECROSS',JSON.stringify({durable,signedZeroHistoryReads,venueState:'TERMINAL_ZERO',qualifiedSecondCross:46,guard:'crossing_already_consumed',ledgerIntents:1,interceptedWrites:1,realOrders:0}));
     return;
    }

```
