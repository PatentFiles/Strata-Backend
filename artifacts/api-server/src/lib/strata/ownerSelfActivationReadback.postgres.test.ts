import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {readFileSync} from 'node:fs';
import {pool} from '@workspace/db';
import {createIsolatedLedgerTestDatabase} from './isolatedLedgerTestDatabase';
import {ownerSelfActivationOutcome,OWNER_SELF_ACTIVATION_OUTCOME_SQL} from './ownerSelfAccountActivation';

// A new database on the explicitly fenced local test cluster. No production
// records, exchange credentials, activation writer, or worker are involved.
after(()=>pool.end());
const ownerA='11111111-1111-4111-8111-111111111111';
const ownerB='22222222-2222-4222-8222-222222222222';
const foreignOwner='99999999-9999-4999-8999-999999999999';
const sha='a'.repeat(40),otherSha='b'.repeat(40),policyA='c'.repeat(64),policyB='d'.repeat(64);
const approvalA='33333333-3333-4333-8333-333333333333',approvalB='55555555-5555-4555-8555-555555555555';
const qualificationA='44444444-4444-4444-8444-444444444444',qualificationB='66666666-6666-4666-8666-666666666666';
const INDEX_NAME='strata_owner_activation_readback_lookup_v1';
const migration=readFileSync('../../supabase/migrations/20261222002555_owner_activation_readback_progress.sql','utf8');
type Row=Record<string,unknown>;
type Plan=Row&{Plans?:Plan[]};
function nodes(plan:Plan):Plan[]{return [plan,...(plan.Plans??[]).flatMap(nodes)];}

async function fixture(){
 const db=await createIsolatedLedgerTestDatabase();
 try{
  await db.exec(`CREATE SCHEMA private;
   DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;END$$;
   CREATE TABLE private.strata_owner_arm_attempt(request_id uuid PRIMARY KEY,stage text NOT NULL,state text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL,
    policy_id text NOT NULL,execution_enabled boolean NOT NULL,kill_switch boolean NOT NULL);
   CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text NOT NULL,
    state text NOT NULL,policy_hash text NOT NULL);
   CREATE TABLE private.strata_owner_sha_approvals(approval_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,
    execution_account_id text NOT NULL,release_commit_sha text NOT NULL,qualification_id uuid NOT NULL,revoked_at timestamptz);
   CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid NOT NULL,
    state text NOT NULL,account_kill boolean NOT NULL,arm_requested boolean NOT NULL);
   CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text NOT NULL,
    kind text NOT NULL,payload jsonb NOT NULL,digest text NOT NULL,observed_at timestamptz NOT NULL DEFAULT now());`);
  for(const [owner,account,policy,approval,qualification] of [
   [ownerA,'activation-account-a',policyA,approvalA,qualificationA],
   [ownerB,'activation-account-b',policyB,approvalB,qualificationB],
  ]){
   await db.query('INSERT INTO public.v13_production_account VALUES($1,$2,$1,true,false)',[account,owner]);
   await db.query("INSERT INTO public.v13_live_money_policy VALUES($1,$1,'APPROVED',$2)",[account,policy]);
   await db.query('INSERT INTO private.strata_owner_sha_approvals VALUES($1,$2,$3,$4,$5,NULL)',[approval,owner,account,sha,qualification]);
   await db.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'released',false,false)",[account,owner]);
   const payload={ownerId:owner,accountId:account,sha,policyHash:policy,approvalId:approval,qualificationId:qualification};
   await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    VALUES($1,$2,'OWNER_SELF_ACCOUNT_ACTIVATED',$3::jsonb,$4)`,[account+'-receipt',account,JSON.stringify(payload),'e'.repeat(64)]);
  }
  // Most observations are runtime history. Some deliberately have the right
  // kind but a different owner or release, so a kind-only index is insufficient.
  await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
   SELECT 'unrelated-'||n,'activation-account-a',
    CASE WHEN n%8=0 THEN 'OWNER_SELF_ACCOUNT_ACTIVATED' ELSE 'RECONCILIATION' END,
    jsonb_build_object('ownerId',CASE WHEN n%16=0 THEN $1::text ELSE $2::text END,
     'sha',CASE WHEN n%16=0 THEN $3::text ELSE $4::text END,
     'sample',n,'details',repeat('unrelated runtime observation ',8)),repeat('f',64)
   FROM generate_series(1,40000) n`,[ownerA,foreignOwner,otherSha,sha]);
  await db.exec(`ANALYZE public.v13_production_observation;ANALYZE public.v13_production_account;
   ANALYZE public.v13_live_money_policy;ANALYZE private.strata_owner_sha_approvals;
   ANALYZE private.kalshi_account_worker_lease;`);
  return db;
 }catch(error){await db.close();throw error;}
}

test('native activation readback avoids scanning accumulated history and retains exact authority checks',async t=>{
 const db=await fixture();
 const explain=async()=>{
  const result=await db.query('EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) '+OWNER_SELF_ACTIVATION_OUTCOME_SQL,[ownerA,sha]);
  const documents=result.rows[0]?.['QUERY PLAN'] as Array<{Plan:Plan;'Execution Time':number}>;
  assert.equal(documents.length,1);
  return documents[0]!;
 };
 try{
  await t.test('reproduce the unindexed history scan, then verify the narrow index removes it',async()=>{
   const before=await explain();
   const scans=nodes(before.Plan).filter(p=>p['Node Type']==='Seq Scan'&&p['Relation Name']==='v13_production_observation');
   assert.ok(scans.length>0,'baseline must reproduce the observation table scan');
   const discarded=scans.reduce((n,p)=>n+Number(p['Rows Removed by Filter']??0)*Number(p['Actual Loops']??1),0);
   assert.ok(discarded>=39990,'baseline must inspect the substantial unrelated history');
   const receiptsBefore=await db.query("SELECT id,payload,digest FROM public.v13_production_observation WHERE id IN ('activation-account-a-receipt','activation-account-b-receipt') ORDER BY id");
   await db.exec(migration);await db.exec(migration);
   assert.deepEqual((await db.query("SELECT id,payload,digest FROM public.v13_production_observation WHERE id IN ('activation-account-a-receipt','activation-account-b-receipt') ORDER BY id")).rows,
    receiptsBefore.rows,'the repeatable additive migration must preserve activation history');
   await db.exec('ANALYZE public.v13_production_observation');
   const indexed=await explain(),indexedNodes=nodes(indexed.Plan);
   assert.ok(indexedNodes.some(p=>p['Index Name']===INDEX_NAME),'the actual production lookup must use the receipt index');
   assert.equal(indexedNodes.some(p=>p['Node Type']==='Seq Scan'&&p['Relation Name']==='v13_production_observation'),false);
   assert.ok(indexed['Execution Time']<1000,'receipt lookup must finish well inside the owner ARM budget');
   console.info(JSON.stringify({event:'activation_readback_native_plan',noiseRows:40000,
    baselineMs:before['Execution Time'],indexedMs:indexed['Execution Time'],baselineDiscarded:discarded,index:INDEX_NAME}));
  });
  await t.test('the actual migration records stage timings durably and rejects replacement history',async()=>{
   const request='77777777-7777-4777-8777-777777777777';
   await db.query(`INSERT INTO private.strata_owner_arm_attempt(request_id,stage,state,progress_events)
    VALUES($1,'account','PREPARING','[{"stage":"forged-ready"}]')`,[request]);
   const progress=async()=>{
    const row=(await db.query('SELECT progress_events FROM private.strata_owner_arm_attempt WHERE request_id=$1',[request])).rows[0];
    assert.ok(row);return row.progress_events as Array<{stage:string;startedAt:string;completedAt:string|null}>;
   };
   const initial=await progress();assert.equal(initial.length,1);assert.equal(initial[0]!.stage,'account');
   assert.equal(initial[0]!.completedAt,null);assert.ok(Number.isFinite(Date.parse(initial[0]!.startedAt)));
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='reconciling',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const reconciled=await progress();assert.equal(reconciled.length,2);
   assert.equal(reconciled[0]!.startedAt,initial[0]!.startedAt);
   assert.equal(reconciled[0]!.completedAt,reconciled[1]!.startedAt);
   assert.equal(reconciled[1]!.completedAt,null);
   assert.deepEqual(await progress(),reconciled,'another read or refresh sees the same committed timing');
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='activation_readback',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   await db.query("UPDATE private.strata_owner_arm_attempt SET state='BLOCKED',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const blocked=await progress();assert.equal(blocked.length,3);
   assert.ok(blocked.every(event=>event.completedAt!==null));
   for(const event of blocked)assert.ok(Date.parse(event.completedAt!)>=Date.parse(event.startedAt));
   await db.query("UPDATE private.strata_owner_arm_attempt SET progress_events='[]'::jsonb WHERE request_id=$1",[request]);
   assert.deepEqual(await progress(),blocked,'a caller cannot overwrite the measured stage history');
   await db.exec(migration);assert.deepEqual(await progress(),blocked,'migration reapplication preserves timing history');
  });
  await t.test('later START records cannot rewrite an already completed ARM stage',async()=>{
   const request='88888888-8888-4888-8888-888888888888';
   const progress=async()=>(await db.query('SELECT progress_events FROM private.strata_owner_arm_attempt WHERE request_id=$1',[request])).rows[0]!.progress_events as Array<{stage:string;startedAt:string;completedAt:string|null}>;
   await db.query("INSERT INTO private.strata_owner_arm_attempt(request_id,stage,state) VALUES($1,'account','PREPARING')",[request]);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='ready',state='READY',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const ready=await progress();assert.equal(ready.length,2);assert.equal(ready[1]!.stage,'ready');
   assert.notEqual(ready[1]!.completedAt,null);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='start_checks',state='STARTING',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const starting=await progress();assert.equal(starting.length,3);
   assert.deepEqual(starting.slice(0,2),ready,'waiting for the owner to press START is not ARM validation time');
   assert.equal(starting[2]!.stage,'start_checks');assert.equal(starting[2]!.completedAt,null);
   await db.query("UPDATE private.strata_owner_arm_attempt SET stage='started',state='STARTED',updated_at=clock_timestamp() WHERE request_id=$1",[request]);
   const started=await progress();assert.equal(started.length,4);assert.deepEqual(started.slice(0,2),ready);
   assert.ok(started.every(event=>event.completedAt!==null));
  });
  await t.test('two owners read only their exact current activation and never authorize execution',async()=>{
   for(const [owner,account] of [[ownerA,'activation-account-a'],[ownerB,'activation-account-b']]){
    const result=await ownerSelfActivationOutcome(owner!,sha,db);
    assert.equal(result.outcome,'RECORDED');
    if(result.outcome!=='RECORDED')assert.fail('current receipt must be recorded');
    assert.equal(result.accountId,account);assert.equal(result.activationId,account+'-receipt');
    assert.equal(result.eligibilityCurrent,true);assert.equal(result.tradingAuthorized,false);
    assert.equal(result.workerStarted,false);assert.equal(result.ordersSubmitted,false);
   }
   const foreign=await ownerSelfActivationOutcome(foreignOwner,sha,db);
   assert.equal(foreign.outcome,'UNKNOWN');assert.equal('reason' in foreign?foreign.reason:undefined,'activation_receipt_missing');
   const wrongSha=await ownerSelfActivationOutcome(ownerA,otherSha,db);
   assert.equal(wrongSha.outcome,'UNKNOWN');assert.equal('reason' in wrongSha?wrongSha.reason:undefined,'activation_receipt_missing');
  });
  await t.test('current policy, approval, qualification and owner bindings remain mandatory',async()=>{
   const mutations:[string,unknown[],string,unknown[]][]=[
    ["UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id='activation-account-a'",[policyB],
     "UPDATE public.v13_live_money_policy SET policy_hash=$1 WHERE id='activation-account-a'",[policyA]],
    ["UPDATE public.v13_live_money_policy SET state='REVOKED' WHERE id='activation-account-a'",[],
     "UPDATE public.v13_live_money_policy SET state='APPROVED' WHERE id='activation-account-a'",[]],
    ['UPDATE private.strata_owner_sha_approvals SET revoked_at=now() WHERE approval_id=$1',[approvalA],
     'UPDATE private.strata_owner_sha_approvals SET revoked_at=NULL WHERE approval_id=$1',[approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET qualification_id=$1 WHERE approval_id=$2',[qualificationB,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET qualification_id=$1 WHERE approval_id=$2',[qualificationA,approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET owner_user_id=$1 WHERE approval_id=$2',[ownerB,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET owner_user_id=$1 WHERE approval_id=$2',[ownerA,approvalA]],
    ['UPDATE private.strata_owner_sha_approvals SET release_commit_sha=$1 WHERE approval_id=$2',[otherSha,approvalA],
     'UPDATE private.strata_owner_sha_approvals SET release_commit_sha=$1 WHERE approval_id=$2',[sha,approvalA]],
   ];
   for(const [change,args,restore,restoreArgs] of mutations){
    await db.query(change,args);
    try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
     assert.equal('reason' in result?result.reason:undefined,'activation_receipt_missing');}
    finally{await db.query(restore,restoreArgs);}
   }
   await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    SELECT 'forged-foreign-owner',account_id,kind,jsonb_set(payload,'{ownerId}',to_jsonb($1::text)),digest
    FROM public.v13_production_observation WHERE id='activation-account-b-receipt'`,[ownerA]);
   try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);
    assert.equal(result.outcome,'RECORDED');if(result.outcome==='RECORDED')assert.equal(result.accountId,'activation-account-a');}
   finally{await db.exec("DELETE FROM public.v13_production_observation WHERE id='forged-foreign-owner'");}
  });
  await t.test('recorded activation never overrides account kill or an armed, owned or killed worker',async()=>{
   const mutations:[string,string][]=[
    ["UPDATE public.v13_production_account SET execution_enabled=false WHERE id='activation-account-a'",
     "UPDATE public.v13_production_account SET execution_enabled=true WHERE id='activation-account-a'"],
    ["UPDATE public.v13_production_account SET kill_switch=true WHERE id='activation-account-a'",
     "UPDATE public.v13_production_account SET kill_switch=false WHERE id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET state='owned' WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET state='released' WHERE execution_account_id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET account_kill=true WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET account_kill=false WHERE execution_account_id='activation-account-a'"],
    ["UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='activation-account-a'",
     "UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='activation-account-a'"],
   ];
   for(const [change,restore] of mutations){await db.exec(change);
    try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'RECORDED');
     if(result.outcome==='RECORDED')assert.equal(result.eligibilityCurrent,false);}
    finally{await db.exec(restore);}
   }
  });
  await t.test('multiple current receipts remain ambiguous rather than accepting the latest one',async()=>{
   await db.exec(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at)
    SELECT 'duplicate-current-receipt',account_id,kind,payload,digest,now()+interval '1 second'
    FROM public.v13_production_observation WHERE id='activation-account-a-receipt'`);
   try{const result=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(result.outcome,'UNKNOWN');
    assert.equal('reason' in result?result.reason:undefined,'activation_receipt_ambiguous');}
   finally{await db.exec("DELETE FROM public.v13_production_observation WHERE id='duplicate-current-receipt'");}
  });
  await t.test('an actual PostgreSQL timeout differs from an absent receipt and never becomes authority',async()=>{
   // This timeout is injected into a read-only local query. It proves the
   // original failure class without waiting minutes or mutating money state.
   await db.exec("SET statement_timeout='20ms'");
   try{
    const delayed={query:async()=>db.query('SELECT pg_sleep(0.2)')};
    const result=await ownerSelfActivationOutcome(ownerA,sha,delayed);
    assert.equal(result.outcome,'UNKNOWN');assert.equal('reason' in result?result.reason:undefined,'activation_readback_query_failed');
    assert.equal('eligibilityCurrent' in result,false);assert.equal('tradingAuthorized' in result,false);
   }finally{await db.exec("SET statement_timeout='10s'");}
   const recovered=await ownerSelfActivationOutcome(ownerA,sha,db);assert.equal(recovered.outcome,'RECORDED');
  });
 }finally{await db.close();}
});
