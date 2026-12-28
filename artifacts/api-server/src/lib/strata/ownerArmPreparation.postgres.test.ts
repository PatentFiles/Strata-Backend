import './ownerPolicyReleaseRenewal.test';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {ARM_PREPARATION_MS,ownerArmProgress,beginOwnerArm,finishOwnerArm,beginPreparedStart,readOwnerArmOutcome,armTransaction,blockOwnerArm,safeArmReason} from './ownerArmStore';
import {withOwnerArmFence,assertOwnerArmFence,cancelOwnerArmInTransaction,ownerArmFence,withoutOwnerArmFence} from './ownerArmContext';
import {runOwnerArmStages,parseOwnerArmBody} from './ownerArmPreparation';
import {OWNER_ARM_CONFIRM} from './ownerArmScope';

const ownerA='11111111-1111-4111-8111-111111111111',ownerB='22222222-2222-4222-8222-222222222222';
const sha='a'.repeat(40),policy='b'.repeat(64),fee='c'.repeat(64),key='d'.repeat(64),digest='e'.repeat(64);
const rewrite=(sql:string)=>sql.replaceAll('public.','arm_public.').replaceAll('private.','arm_private.').replaceAll('auth.','arm_auth.');
const db={query:(sql:string,args?:unknown[])=>pool.query(rewrite(sql),args),connect:async()=>{
 const tx=await pool.connect();return {query:(sql:string,args?:unknown[])=>tx.query(rewrite(sql),args),release:(error?:Error)=>tx.release(error)};
}};

test('native owner preparation: two tenants, cancellation, duplicate requests, one-use START, unchanged scope and migration guards',async()=>{
 assert.ok(process.env.V13_DISPOSABLE_DATABASE_URL,'fresh local database required');
 try{
  await pool.query(`CREATE SCHEMA arm_public;CREATE SCHEMA arm_private;CREATE SCHEMA arm_auth;
   DO $$BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
   IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;END$$;
   CREATE TABLE arm_auth.users(id uuid PRIMARY KEY);
   CREATE TABLE arm_public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL,policy_id text,
    subaccount int DEFAULT 1,exchange_index int DEFAULT 2,execution_enabled boolean DEFAULT true,kill_switch boolean DEFAULT false,
    blocked_reason text,reserved_micros bigint DEFAULT 0,key_fingerprint text,fee_artifact_digest text);
   CREATE TABLE arm_public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text,state text,policy_hash text);
   CREATE TABLE arm_public.strata_configured_stake(execution_account_id text PRIMARY KEY,configured_stake_cents int);
   CREATE TABLE arm_private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,
    account_kill boolean DEFAULT false,arm_requested boolean DEFAULT false);`);
  await db.query('INSERT INTO auth.users VALUES($1),($2)',[ownerA,ownerB]);
  for(const [owner,id] of [[ownerA,'account-a'],[ownerB,'account-b']]){
   await db.query(`INSERT INTO public.v13_production_account(id,owner_user_id,policy_id,key_fingerprint,fee_artifact_digest)
     VALUES($1,$2,$1,$3,$4)`,[id,owner,key,fee]);
   await db.query("INSERT INTO public.v13_live_money_policy VALUES($1,$1,'APPROVED',$2)",[id,policy]);
   await db.query('INSERT INTO public.strata_configured_stake VALUES($1,500)',[id]);
   await db.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state) VALUES($1,$2,'released')",[id,owner]);
  }
  const migration=readFileSync('../../supabase/migrations/20261125205247_owner_arm_preparation.sql','utf8');
  await db.query(migration);
  await db.query(`CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text,
   kind text,payload jsonb,observed_at timestamptz DEFAULT clock_timestamp())`);
  const progressMigration=readFileSync('../../supabase/migrations/20261222002555_owner_activation_readback_progress.sql','utf8');
  await db.query(progressMigration);
  // Reproduce an interrupted prebuild only inside the fenced local fixture.
  // Both the quoted regclass lookup and REINDEX identifier must be rewritten
  // to arm_public; the ordinary public schema is not part of this fixture.
  assert.match(String((await pool.query('SELECT current_database() AS name')).rows[0]!.name),/^v13_disposable_[0-9]+$/);
  await db.query(`UPDATE pg_index SET indisvalid=false WHERE indexrelid=
   'public.strata_owner_activation_readback_lookup_v1'::regclass`);
  await db.query(progressMigration);
  const repairedIndex=(await db.query(`SELECT i.indisvalid,i.indisready,n.nspname
   FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE i.indexrelid='public.strata_owner_activation_readback_lookup_v1'::regclass`)).rows[0]!;
  assert.deepEqual(repairedIndex,{indisvalid:true,indisready:true,nspname:'arm_public'});
  assert.equal((await pool.query("SELECT to_regclass('public.strata_owner_activation_readback_lookup_v1') IS NULL AS untouched")).rows[0]!.untouched,true);
  const input={owner:ownerA,account:'account-a',requestId:randomUUID(),scopeDigest:digest,sha,expectedEpoch:'0'};
  const fence=await beginOwnerArm(input,db);assert.ok(fence);
  const accepted=await readOwnerArmOutcome(ownerA,input.requestId,db);assert.ok(accepted.ok);
  assert.equal(accepted.progress.stages.length,1);
  await ownerArmProgress(fence,'reconciling',db);
  const progressing=await readOwnerArmOutcome(ownerA,input.requestId,db);assert.ok(progressing.ok);
  assert.equal(progressing.progress.startedAt,accepted.progress.startedAt);
  assert.equal(progressing.progress.stages.length,2);
  assert.equal(progressing.stage,'reconciling');
  await assert.rejects(ownerArmProgress({...fence,ownerId:ownerB},'qualifying',db),/interrupted/);
  assert.deepEqual((await readOwnerArmOutcome(ownerA,input.requestId,db)),progressing,
   'cross-owner progress does not rewrite the durable receipt');
  const blocker=await db.connect();
  try{
   await blocker.query('BEGIN');
   await blocker.query('SELECT request_id FROM private.strata_owner_arm_attempt WHERE request_id=$1::uuid FOR UPDATE',[input.requestId]);
   const waitingSince=Date.now();
   await assert.rejects(ownerArmProgress(fence,'qualifying',db),{code:'55P03'},
    'progress metadata must retain the database lock timeout');
   assert.ok(Date.now()-waitingSince<6000,'metadata lock contention cannot become a minutes-long spinner');
  }finally{await blocker.query('ROLLBACK');blocker.release();}
  assert.deepEqual((await readOwnerArmOutcome(ownerA,input.requestId,db)),progressing,
   'a timed-out metadata transaction preserves the original stage');
  const timeWindow=await db.query(`SELECT extract(epoch FROM (expires_at-created_at))*1000 AS duration_ms
    FROM private.strata_owner_arm_attempt WHERE request_id=$1::uuid`,[input.requestId]);
  assert.ok(Math.abs(Number(timeWindow.rows[0]?.duration_ms)-ARM_PREPARATION_MS)<1500,
    'durable ARM lease must outlast the actual signed release qualification');
  // Reproduce the production $10 x 40% failure against the ORIGINAL migration.
  await db.query("UPDATE public.strata_configured_stake SET configured_stake_cents=400 WHERE execution_account_id='account-a'");
  await assert.rejects(withOwnerArmFence(fence,()=>finishOwnerArm(fence,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:400},db)),
    {code:'23514',constraint:'strata_owner_arm_attempt_final_stake_cents_check'});
  const beforeUpgrade=(await db.query('SELECT to_jsonb(r) AS row FROM private.strata_owner_arm_attempt r ORDER BY request_id')).rows;
  const effectiveStakeMigration=readFileSync('../../supabase/migrations/20261212170852_owner_arm_effective_stake_range.sql','utf8');
  await db.query(effectiveStakeMigration);await db.query(effectiveStakeMigration);
  assert.deepEqual((await db.query('SELECT to_jsonb(r) AS row FROM private.strata_owner_arm_attempt r ORDER BY request_id')).rows,beforeUpgrade,
    'migration is repeatable and never rewrites historical attempts or grants readiness');
  await db.query("UPDATE public.strata_configured_stake SET configured_stake_cents=500 WHERE execution_account_id='account-a'");

  assert.equal(await beginOwnerArm(input,db),null,'duplicate is readback, never another preparation');
  assert.equal((await readOwnerArmOutcome(ownerB,input.requestId,db)).ok,false,'foreign owner cannot read receipt');
  await assert.rejects(beginOwnerArm({...input,owner:ownerB,account:'account-b'},db),/scope_changed/);
  await assert.rejects(beginOwnerArm({...input,requestId:randomUUID(),expectedEpoch:'1'},db),/already_preparing/);
  await withOwnerArmFence(fence,()=>finishOwnerArm(fence,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:500},db));
  const ready=await readOwnerArmOutcome(ownerA,input.requestId,db);assert.ok(ready.ok&&ready.ready);
  const start=await beginPreparedStart(ownerA,input.requestId,sha,db);
  await withOwnerArmFence(start,()=>armTransaction(db,tx=>assertOwnerArmFence(tx,ownerA)));
  await assert.rejects(beginPreparedStart(ownerA,input.requestId,sha,db),/not_current/,'START receipt consumed once');
  await armTransaction(db,tx=>cancelOwnerArmInTransaction(tx,ownerA));
  await assert.rejects(ownerArmProgress(fence,'qualifying',db),/interrupted/,
   'a delayed diagnostic update cannot advance a cancelled preparation');
  await assert.rejects(withOwnerArmFence(start,()=>armTransaction(db,tx=>assertOwnerArmFence(tx,ownerA))),/interrupted/);
  assert.equal((await db.query('SELECT owner_control_epoch FROM public.v13_production_account WHERE id=$1',['account-b'])).rows[0].owner_control_epoch,'0');
  const interrupted=await readOwnerArmOutcome(ownerA,input.requestId,db);assert.ok(interrupted.ok&&interrupted.state==='INTERRUPTED');
  await assert.rejects(beginOwnerArm({...input,requestId:randomUUID(),expectedEpoch:'1'},db),/review_interrupted/,'delayed pre-STOP review cannot revive account');
  const second=await beginOwnerArm({...input,requestId:randomUUID(),expectedEpoch:'2'},db);assert.ok(second);
  await withOwnerArmFence(second,()=>finishOwnerArm(second,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:500},db));
  await db.query("UPDATE public.strata_configured_stake SET configured_stake_cents=1000 WHERE execution_account_id='account-a'");
  const changed=await readOwnerArmOutcome(ownerA,second.requestId,db);assert.ok(changed.ok&&!changed.ready);
  await assert.rejects(beginPreparedStart(ownerA,second.requestId,sha,db),/not_current/);
  await db.query("UPDATE public.strata_configured_stake SET configured_stake_cents=500 WHERE execution_account_id='account-a'");
  const third=await beginOwnerArm({...input,requestId:randomUUID(),expectedEpoch:'3'},db);assert.ok(third);
  await db.query("UPDATE private.strata_owner_arm_attempt SET expires_at=created_at+interval '1 microsecond' WHERE request_id=$1",[third.requestId]);
  const expired=await readOwnerArmOutcome(ownerA,third.requestId,db);assert.ok(expired.ok&&expired.state==='EXPIRED');
  await assert.rejects(beginPreparedStart(ownerA,second.requestId,sha,db),/not_current/);
  await assert.rejects(db.query('DELETE FROM private.strata_owner_arm_attempt WHERE request_id=$1',[input.requestId]),/history retained/);
  await assert.rejects(db.query('UPDATE private.strata_owner_arm_attempt SET owner_user_id=$1 WHERE request_id=$2',[ownerB,input.requestId]),/immutable scope/);
  const privileges=await pool.query("SELECT has_table_privilege('anon','arm_private.strata_owner_arm_attempt','SELECT') AS anon,has_table_privilege('authenticated','arm_private.strata_owner_arm_attempt','INSERT') AS browser");
  assert.deepEqual(privileges.rows[0],{anon:false,browser:false});
  const other=await beginOwnerArm({owner:ownerB,account:'account-b',requestId:randomUUID(),scopeDigest:digest,sha,expectedEpoch:'0'},db);assert.ok(other);
  const order:string[]=[];
  // Hold the account lock across an authority write while STOP waits. Whichever
  // transaction wins, no later write can resurrect the canceled preparation.
  const tx=await db.connect();await tx.query('BEGIN');
  await withOwnerArmFence(other,()=>assertOwnerArmFence(tx,ownerB));
  let canceled=false;
  const stopping=armTransaction(db,async c=>{await cancelOwnerArmInTransaction(c,ownerB);canceled=true;order.push('stop');});
  await new Promise(r=>setTimeout(r,30));assert.equal(canceled,false);
  order.push('authority');await tx.query('COMMIT');tx.release();await stopping;
  assert.deepEqual(order,['authority','stop']);
  await assert.rejects(withOwnerArmFence(other,()=>armTransaction(db,c=>assertOwnerArmFence(c,ownerB))),/interrupted/);
  await blockOwnerArm(other,'owner_arm_interrupted',db);
  await withOwnerArmFence(other,async()=>{
   assert.equal(ownerArmFence()?.ownerId,ownerB);
   await withoutOwnerArmFence(async()=>{await new Promise(r=>setTimeout(r,0));assert.equal(ownerArmFence(),undefined);});
   assert.equal(ownerArmFence()?.ownerId,ownerB);
  });

  // Actual durable READY -> STARTING bookkeeping, not live workers or orders.
  // Include the reported 400 cents, sub-$5 boundaries, legacy $5, and upper bound.
  for(const stake of [1,120,200,400,499,500,2000,5262,2500000]) {
    const epoch=(await db.query("SELECT owner_control_epoch::text AS epoch FROM public.v13_production_account WHERE id='account-b'")).rows[0].epoch;
    await db.query("UPDATE public.strata_configured_stake SET configured_stake_cents=$1 WHERE execution_account_id='account-b'",[stake]);
    const f=await beginOwnerArm({owner:ownerB,account:'account-b',requestId:randomUUID(),scopeDigest:digest,sha,expectedEpoch:epoch},db);assert.ok(f);
    await assert.rejects(withOwnerArmFence(f,()=>finishOwnerArm(f,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:stake===400?401:400},db)),/final_readback_failed/);
    for(const invalid of [0,-1,0.5,2500001,NaN])await assert.rejects(finishOwnerArm(f,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:invalid},db),/saved_stake_invalid/);
    for(const invalid of [0,-1,2500001])await assert.rejects(db.query('UPDATE private.strata_owner_arm_attempt SET final_stake_cents=$2 WHERE request_id=$1',[f.requestId,invalid]),{code:'23514'});
    await withOwnerArmFence(f,()=>finishOwnerArm(f,{policyHash:policy,feeDigest:fee,fingerprint:key,stakeCents:stake},db));
    const r=await readOwnerArmOutcome(ownerB,f.requestId,db);assert.ok(r.ok&&r.ready);
    const sf=await beginPreparedStart(ownerB,f.requestId,sha,db);
    await withOwnerArmFence(sf,()=>armTransaction(db,tx=>assertOwnerArmFence(tx,ownerB)));
    await assert.rejects(beginPreparedStart(ownerB,f.requestId,sha,db),/not_current/);
    await blockOwnerArm(sf,'synthetic_test_completed',db);
  }
  console.info('EFFECTIVE_STAKE_10_DOLLARS_40_PERCENT_READY_AND_ONE_USE_START_PASSED');
 }finally{await pool.query('DROP SCHEMA IF EXISTS arm_private CASCADE;DROP SCHEMA IF EXISTS arm_public CASCADE;DROP SCHEMA IF EXISTS arm_auth CASCADE');await pool.end();}
});

test('ARM orchestration is ordered, fail-closed, and has no START or transfer phase',async()=>{
 const sequence:string[]=[];
 await runOwnerArmStages({progress:async s=>{sequence.push(s)},hold:async()=>{},reconcile:async()=>({ok:true,reason:'ok'}),
  fee:async()=>{},qualify:async()=>({ok:true,reason:'ok'}),final:async()=>{sequence.push('ready')}});
 assert.deepEqual(sequence,['stopping_boundary','reconciling','fee_authorization','qualifying','final_checks','ready']);
 let afterFailure=false;
 await assert.rejects(runOwnerArmStages({progress:async()=>{},hold:async()=>{},reconcile:async()=>({ok:false,reason:'signed_cash_mismatch'}),
  fee:async()=>{afterFailure=true},qualify:async()=>({ok:true,reason:'ok'}),final:async()=>{afterFailure=true}}),/signed_cash_mismatch/);
 assert.equal(afterFailure,false);
 const valid={confirmation:OWNER_ARM_CONFIRM,requestId:randomUUID(),scopeDigest:digest};assert.ok(parseOwnerArmBody(valid));
 for(const extra of [{ownerId:ownerA},{accountId:'account-b'},{start:true},{skipReconciliation:true}])assert.equal(parseOwnerArmBody({...valid,...extra}),null);
});


test('ARM constraint diagnostics are specific, bounded and never leak database detail',()=>{
 const e=Object.assign(new Error('secret SQL and account values'),{code:'23514',constraint:'strata_owner_arm_attempt_final_stake_cents_check',detail:'private'});
 assert.equal(safeArmReason(e),'owner_arm_effective_stake_schema_outdated');
 assert.equal(safeArmReason(Object.assign(e,{constraint:'another_check'})),'owner_arm_outcome_unconfirmed');
 assert.equal(safeArmReason({get code(){throw Error('secret')}}),'owner_arm_outcome_unconfirmed');
});


test('ARM refreshes evidence after a confirmed pre-commit expiry and bounds every retry',async()=>{
 const expiry='economic_discharge_final_snapshot_expired';
 const success={ok:true,reason:'ok'},stale={ok:false,reason:expiry};
 const trace:string[]=[];let reads=0,qualifications=0;
 await runOwnerArmStages({
  progress:async s=>{trace.push(s)},hold:async()=>{},
  reconcile:async()=>++reads===1?stale:success,
  fee:async()=>{trace.push('fee')},
  qualify:async()=>++qualifications===1?stale:success,
  final:async()=>{trace.push('ready')},
 });
 assert.equal(reads,2);assert.equal(qualifications,2);
 assert.deepEqual(trace,['stopping_boundary','reconciling','reconciling','fee_authorization','fee',
  'qualifying','qualifying','final_checks','ready']);
 for(const reason of [expiry,'commissioning_cash_commit_unknown_refresh_records','owner_self_activation_commit_outcome_unknown','signed_cash_mismatch','owner_arm_interrupted']){
  let attempts=0,advanced=false;
  await assert.rejects(runOwnerArmStages({
   progress:async()=>{},hold:async()=>{},
   reconcile:async()=>{attempts++;return {ok:false,reason}},
   fee:async()=>{advanced=true},qualify:async()=>success,final:async()=>{advanced=true},
  }),new RegExp(reason));
  assert.equal(attempts,reason===expiry?3:1);assert.equal(advanced,false);
 }
 let fencedReads=0,ready=false;
 await assert.rejects(runOwnerArmStages({
  progress:async stage=>{if(stage==='reconciling'&&fencedReads>0)throw Error('owner_arm_interrupted')},
  hold:async()=>{},reconcile:async()=>{fencedReads++;return stale},
  fee:async()=>{},qualify:async()=>success,final:async()=>{ready=true},
 }),/owner_arm_interrupted/);
 assert.equal(fencedReads,1);assert.equal(ready,false);
});
