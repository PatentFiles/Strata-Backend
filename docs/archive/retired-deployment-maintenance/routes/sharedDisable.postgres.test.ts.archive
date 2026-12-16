import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {ARM_LEASE_SQL,ACQUIRE_LEASE_SQL,KILL_LEASE_SQL} from "../lib/strata/accountScopedExecution";
import {Pool} from "pg";
import {maintenanceSchema} from "./maintenanceSchema.fixture";
import {createMaintenanceService} from "../lib/strata/ownerMaintenance";
import {loadScope} from "../lib/strata/ownerMaintenanceScope";
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from "../lib/strata/ownerSignedExchangeReleaseProof";
import {digest} from "../lib/v13-production/types";

function offline(){
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 assert.equal(process.env.STRATA_RESTRICTED_RUNTIME_AUTH,"true");
 for(const name of ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"])
  assert.equal(process.env[name],"false");
 const url=process.env.DATABASE_URL!;
 assert.equal(process.env.V13_DISPOSABLE_DATABASE_URL,url);
 assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 return url;
}

if(process.env.STRATA_DISPOSABLE_DISABLE_RESTART==="true"){
 test("fresh process after immediate PG stop and recovery, no stale lease, intent or enable",async t=>{
  const url=offline();
  const db=new Pool({connectionString:url.replace("v13_test@","maintenance_fixture@")});
  const observer=new Pool({connectionString:url});
  t.after(async()=>{await db.end();await observer.end();});
  const state=(await observer.query(`SELECT
    (SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) phase,
    (SELECT count(*)::int FROM private.strata_disable_receipt_v1 WHERE generation=2 AND account_count=5) receipts,
    (SELECT count(*)::int FROM private.strata_owner_maintenance_v1) owner_pins,
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority) approvals,
    (SELECT count(*)::int FROM public.v13_production_intent) intents,
    (SELECT count(*)::int FROM public.v13_production_account WHERE NOT execution_enabled AND kill_switch AND reserved_micros=0) disabled,
    (SELECT count(*)::int FROM private.kalshi_account_worker_lease WHERE NOT arm_requested AND fencing_token>=8 AND state='released') released,
    (SELECT count(*)::int FROM private.kalshi_account_worker_lease WHERE account_kill AND NOT arm_requested AND state='killed') killed,
    (SELECT count(*)::int FROM pg_trigger WHERE tgfoid='private.strata_disable_guard_v1()'::regprocedure AND tgenabled='O') guards`)).rows[0];
  assert.deepEqual(state,{phase:"CLOSED",receipts:1,owner_pins:0,approvals:0,intents:0,disabled:5,released:3,killed:1,guards:5});
  const w=(await db.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id='fixture-2'")).rows[0];
  await assert.rejects(db.query(ARM_LEASE_SQL,[w.execution_account_id,w.owner_user_id,w.credential_fingerprint,
     w.vault_secret_id,new Date(),w.provider_connection_id,w.financial_account_id]),/shared_disable_claim/);
  await assert.rejects(db.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id='fixture-3'"),
    /shared_disable_account/);
 });
}else test("shared disable, isolated PostgreSQL 17",async t=>{
 offline();
 const {setup,worker,owners,sql,url}=await maintenanceSchema(t,4);
 const other=new Pool({connectionString:url,max:2});
 t.after(async()=>{await other.end();});
 const id=randomUUID(),bridge="1".repeat(40),target="2".repeat(40);
 const args=[id,bridge,target,"1"];
 const phase=(action:string)=>setup.query("SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)",[id,action,bridge,target]);
 const lock="SELECT private.strata_disable_lock_v1($1,$2,$3,$4)";
 const disable="SELECT private.strata_disable_shared_v1($1,$2,$3,$4,$5,$6,$7) AS generation";
 const legacy=`INSERT INTO public.v13_production_account(id,subaccount,exchange_index,key_fingerprint,
    cash_micros,initial_cash_micros) VALUES('legacy',1,2,repeat('a',64),0,0)`;
 const arm=`INSERT INTO private.strata_owner_arm_attempt(request_id,owner_user_id,execution_account_id,control_epoch,
    scope_digest,release_commit_sha,state,stage,reason,expires_at,created_at)
    SELECT gen_random_uuid(),owner_user_id,id,owner_control_epoch,repeat('c',64),repeat('1',40),
    'PREPARING','prepared','fixture',now()-interval '1 day',now()-interval '2 days'
    FROM public.v13_production_account WHERE id='fixture-0'`;
 const source=`INSERT INTO public.strata_direct_entry_source(id,account_id,market_ticker,crossing_key,
   observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
   VALUES('source','fixture-0','SYNTHETIC','SYNTHETIC:first',now(),now(),now()+interval '1 minute','{}',
   encode(sha256(convert_to('{}','UTF8')),'hex'))`;
 const entry=`INSERT INTO public.v13_production_intent(id,account_id,direct_source_id,crossing_key,kind,market,
   side,state,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
   VALUES('test-id','fixture-0','source','SYNTHETIC:first','ENTRY','SYNTHETIC','YES','PREPARED','{}','{}',
          repeat('a',64),repeat('a',64),repeat('a',64),'synthetic-id',0,0)`;
 const lease=(await setup.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id='fixture-0'")).rows[0];
 const armArgs=["fixture-0",owners[0],lease.credential_fingerprint,lease.vault_secret_id,new Date(),
     lease.provider_connection_id,lease.financial_account_id];
 const reset=async()=>{await setup.query("ROLLBACK");};
 const testArgs=()=>[...args,5,new Date(),digest({offline:true})];
 const snapshot=async()=> (await other.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a) accounts,
    (SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w) leases,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p) policies,
    (SELECT count(*) FROM private.strata_owner_maintenance_v1) decisions,
    (SELECT count(*) FROM private.strata_direct_rounding_authority) approvals,
    (SELECT count(*) FROM public.v13_production_intent) intents,
    (SELECT count(*) FROM public.v13_production_position) positions,
    (SELECT count(*) FROM private.strata_disable_receipt_v1) receipts,
    (SELECT generation FROM private.strata_maintenance_serial_v1) generation`)).rows[0];
 await setup.query(sql("shared-disable"));
 await setup.query(legacy);
 await setup.query(source);
 await setup.query("UPDATE public.v13_production_account SET owner_control_epoch=1 WHERE owner_user_id IS NOT NULL");
 await t.test("default inactive, runtime unprivileged, installer still refuses saved execution",async()=>{
  await assert.rejects(worker.query(disable,testArgs()),/permission denied for function strata_disable_shared_v1/);
  await assert.rejects(worker.query("SELECT * FROM private.strata_disable_receipt_v1"),/permission denied/);
  await assert.rejects(setup.query(lock,args),/shared_disable_scope_changed/);
  await setup.query("BEGIN");
  try{
   assert.equal((await setup.query(ARM_LEASE_SQL,armArgs)).rowCount,1);
   await assert.rejects(phase("PIN"),/maintenance_unresolved/);
  }finally{await reset();}
  try{await assert.rejects(setup.query(sql("champion-v2-install")),/drained_baseline_required/);}
  finally{await reset();}
 });
 await t.test("expired READY is still a veto, preserves request",async()=>{
  await setup.query("BEGIN");
  try{
   await setup.query(arm);
   await setup.query(`UPDATE private.strata_owner_arm_attempt SET state='READY',final_policy_hash=repeat('a',64),
     final_fee_digest=repeat('a',64),final_key_fingerprint=repeat('a',64),final_stake_cents=1500`);
   await assert.rejects(phase("PIN"),/maintenance_unresolved/);
  }finally{await reset();}
 });
 await phase("PIN");
 const syntheticOwner={owner:owners[0]!,session:randomUUID(),expires:Date.now()+120000,connected:()=>true};
 const ownerService=createMaintenanceService({db:worker,scheduled:async()=>false,
  window:()=>({action:"PIN",build:bridge,target}),
  reader:{read:async(_k,at)=>({ok:true as const,observedAtMs:at,cashMicros:"45000000",
    historicalCoverageComplete:true,orders:[],positions:[],fills:[],settlements:[]})}});
 const earlyPreview=await ownerService.preview(syntheticOwner,"PIN");
 const baseline=await snapshot();
 const noChange=async()=>assert.deepEqual(await snapshot(),baseline);
 const reject=async(change:string,reason:RegExp,params:unknown[]=testArgs())=>{
  await setup.query("BEGIN");
  try{
   if(change)await setup.query(change);
   await assert.rejects(setup.query(disable,params),reason);
  }finally{await reset();}
  await noChange();
 };
 for(const [name,sqlChange] of [
   ["nonzero reserve","UPDATE public.v13_production_account SET reserved_micros=1 WHERE id='fixture-3'"],
   ["cash mismatch","UPDATE public.v13_production_account SET cash_micros=cash_micros-1 WHERE id='fixture-2'"],
   ["account blocked","UPDATE public.v13_production_account SET blocked_reason='blocked' WHERE id='fixture-1'"],
   ["killed lease", "UPDATE private.kalshi_account_worker_lease SET account_kill=true,state='killed' WHERE execution_account_id='fixture-1'"],
   ["ambiguous exit",entry.replace("'source','SYNTHETIC:first','ENTRY'","null,null,'EXIT'").replace("id,account_id","parent_id,id,account_id").replace("VALUES('test-id'","VALUES('old-id','test-id'").replace("'PREPARED'","'UNKNOWN'")],
   ["unresolved withdrawal",`INSERT INTO private.strata_manual_profit_withdrawals
    (owner_user_id,execution_account_id,state,amount_cents,retain_cents,bot_before_cents,cashier_before_cents,authority_fingerprint)
    SELECT owner_user_id,id,'uncertain',1,1,1,1,repeat('a',64) FROM public.v13_production_account WHERE id='fixture-0'`],
   ["position",entry.replace("'PREPARED'","'TERMINAL'")+
      "; UPDATE public.v13_production_intent SET terminal=true; INSERT INTO public.v13_production_position(id,account_id,market,side,quantity_hundredths,basis_micros) VALUES('test-id','fixture-0','SYNTHETIC','YES',700,3500000)"]
 ] as const)await t.test(name,()=>reject(sqlChange,/shared_disable_not_drained/));
 await t.test("exact window, both builds, complete census, generation, 5s and no future times",async()=>{
  for(let i=0;i<4;i++){
   const a=testArgs();a[i]=[randomUUID(),"4".repeat(40),"5".repeat(40),"0"][i]!;
   await reject("",/shared_disable_scope_changed/,a);
  }
  for(const [count,ms] of [[4,0],[5,-5001],[5,5000]] as const)
   await reject("",/shared_disable_observation_changed/,[...args,count,new Date(Date.now()+ms),digest({offline:true})]);
 });
 await t.test("technical phase alone cannot unlock original installer",async()=>{
  try{await assert.rejects(setup.query(sql("champion-v2-install")),/drained_baseline_required/);}
  finally{await reset();}
 });
 // Crossing the trust boundary is deliberately possible ONLY in this
 // disposable test. The operator never receives a key or venue payload.
 const observations=new WeakSet<object>();
 const observe=async(owner:string,covered=true)=>{
  const window={action:"PIN" as const,build:bridge,target};
  const initial=await loadScope(worker,owner,window);
  let evidence:MaintenanceFlatEvidence|undefined;
  const proof=await inspectOwnerSignedExchangeReleaseProof(owner,{
   db:worker,captureMaintenanceFlat:e=>{evidence=e;},
   read:async(_creds,at)=>({ok:true as const,observedAtMs:at,cashMicros:"45000000",
     historicalCoverageComplete:covered,orders:[],positions:[],fills:[],settlements:[]})
  });
  const e=evidence;
  if(!proof.ok||!proof.authenticatedExchangeFlat||!proof.exchangeCashMatchesLedger||!e||
     e.ownerId!==owner||e.accountId!==initial.row.id||e.fingerprint!==initial.row.key_fingerprint||
     e.historyDigest!==initial.historyDigest||e.cashMicros!==initial.row.cash_micros)
   throw Error("unproven observation");
  const observation=Object.freeze({scope:initial.scope,owner,e:Object.freeze(e)});
  observations.add(observation);
  return observation;
 };
 type Observation=Awaited<ReturnType<typeof observe>>;
 const observeAll=()=>Promise.all(owners.map(owner=>observe(owner)));
 const stage=async(tx:import("pg").PoolClient,bundle:Observation[])=>{
  await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await tx.query("SET LOCAL lock_timeout='1200ms';SET LOCAL statement_timeout='4s'");
  await tx.query(lock,args);
  const census=await tx.query("SELECT id,owner_user_id::text AS owner FROM public.v13_production_account ORDER BY id");
  const owned=census.rows.filter(a=>a.owner);
  if(!owned.length||owned.length!==bundle.length)throw Error("missing observation");
  for(const account of owned){
   const found=bundle.filter(o=>o.owner===account.owner&&o.e.accountId===account.id);
   const fresh=await loadScope(worker,account.owner,{action:"PIN",build:bridge,target});
   if(found.length!==1||!observations.has(found[0]!)||found[0]!.scope!==fresh.scope||found[0]!.e.observedAtMs>Date.now())
    throw Error("changed observation");
  }
  const oldest=new Date(Math.min(...bundle.map(b=>b.e.observedAtMs)));
  return tx.query(disable,[...args,census.rowCount,oldest,digest({args,bundle})]);
 };
 await t.test("missing, duplicate, incomplete or changed evidence fails without a partial disable",async()=>{
  await assert.rejects(observe(owners[2]!,false),/unproven observation/);
  const b=await observeAll();
  for(const bad of [b.slice(1),[b[0]!,...b.slice(0,3)],b.map((v,i)=>i? v:{...v,scope:b[1]!.scope})]){
   const tx=await setup.connect();
   try{await assert.rejects(stage(tx,bad),/missing observation|changed observation/);}
   finally{await tx.query("ROLLBACK");tx.release();}
   await noChange();
  }
 });
 await t.test("late failure rolls back epoch, lease, generation and guard DDL",async()=>{
  await reject(`CREATE FUNCTION private.abort_receipt() RETURNS trigger LANGUAGE plpgsql AS
   $$ BEGIN RAISE EXCEPTION 'fixture_abort_receipt'; END $$;
   CREATE TRIGGER abort_receipt BEFORE INSERT ON private.strata_disable_receipt_v1
   FOR EACH ROW EXECUTE FUNCTION private.abort_receipt()`,/fixture_abort_receipt/);
  assert.equal((await setup.query("SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE 'shared_disable_%'")).rows[0].n,0);
 });
 await t.test("deadline rechecked at commit, no half-installed guards",async()=>{
  const tx=await other.connect();
  try{
   await tx.query("BEGIN");
   await tx.query(disable,[...args,5,new Date(Date.now()-3200),digest({offline:true})]);
   await tx.query("SELECT pg_sleep(1.85)");
   await assert.rejects(tx.query("COMMIT"),/shared_disable_commit_expired/);
  }finally{await tx.query("ROLLBACK");tx.release();}
  await noChange();
 });
 await t.test("operator disconnect before commit cannot strand a partial batch",async()=>{
  const client=await other.connect();
  try{
   await client.query("BEGIN");
   await client.query(disable,testArgs());
   await assert.rejects(setup.query(lock,args),/shared_disable_operator_unavailable/);
  }finally{client.release(true);}
  await noChange();
 });
 const stale=await worker.connect();
 try{
  await stale.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  assert.equal((await stale.query("SELECT generation FROM private.strata_maintenance_serial_v1")).rows[0].generation,"1");
  await t.test("one batch, concurrent operator and queued old worker, no owner PIN",async()=>{
   const b=await observeAll();
   const tx=await setup.connect();
   try{
    assert.equal((await stage(tx,b)).rows[0].generation,"2");
    await assert.rejects(other.query(disable,testArgs()),/shared_disable_operator_unavailable/);
    const contender=await worker.connect();
    try{
     const pid=(await contender.query("SELECT pg_backend_pid() pid")).rows[0].pid;
     const blocked=assert.rejects(contender.query(ARM_LEASE_SQL,armArgs),/owner_maintenance_pinned|shared_disable_claim/);
     const deadline=Date.now()+1200;
     while(!(await other.query("SELECT cardinality(pg_blocking_pids($1))>0 AS waiting",[pid])).rows[0].waiting){
      assert.ok(Date.now()<deadline,"claim did not queue on the operator lock");
      await new Promise(resolve=>setTimeout(resolve,5));
     }
     await tx.query("COMMIT");
     await blocked;
    }finally{contender.release();}
   }finally{await tx.query("ROLLBACK");tx.release();}
   const after=await snapshot();
   assert.deepEqual(after,{...baseline,receipts:"1",generation:"2",
    accounts:baseline.accounts.map((a:Record<string,unknown>)=>!a.owner_user_id?a:
     {...a,execution_enabled:false,kill_switch:true,owner_control_epoch:2,revision:Number(a.revision)+1}),
    leases:baseline.leases.map((l:Record<string,unknown>)=>({...l,fencing_token:8}))});
   assert.equal(after.decisions,"0");assert.equal(after.approvals,"0");
   const receipt=(await other.query("SELECT * FROM private.strata_disable_receipt_v1")).rows;
   assert.equal(receipt.length,1);
   assert.deepEqual([receipt[0].window_id,receipt[0].bridge_sha,receipt[0].target_sha,receipt[0].generation,
     receipt[0].account_count,receipt[0].observed_digest],[id,bridge,target,"2",5,digest({args,bundle:b})]);
   await assert.rejects(setup.query(disable,testArgs()),/shared_disable_scope_changed/);
   assert.deepEqual(await snapshot(),after);
  });
  await t.test("stale preview and same-window mixed owner PIN cannot overwrite the technical batch",async()=>{
   const before=await snapshot();
   await assert.rejects(ownerService.confirm(syntheticOwner,earlyPreview.challenge,earlyPreview.confirmation),
     /maintenance_preview_changed/);
   const current=await ownerService.preview(syntheticOwner,"PIN");
   await assert.rejects(ownerService.confirm(syntheticOwner,current.challenge,current.confirmation),
     /shared_disable_no_owner_receipts/);
   assert.deepEqual(await snapshot(),before);
  });
  await t.test("unchanged V2 up and pre-consent down preserve disabled ledger and original HOLD",async()=>{
   const before=await snapshot();
   await setup.query(sql("champion-v2-install"));
   await setup.query(sql("champion-v2-preconsent-down"));
   assert.deepEqual(await snapshot(),before);
  });
  await phase("RELEASE");
  await phase("CLOSED");
  await t.test("pre-disable repeatable read snapshot cannot acquire on CLOSED",async()=>{
   await assert.rejects(stale.query(ARM_LEASE_SQL,armArgs),{code:"40001"});
  });
 }finally{await stale.query("ROLLBACK");stale.release();}
 const restarted=new Pool({connectionString:url.replace("v13_test@","maintenance_fixture@")});
 t.after(async()=>{await restarted.end();});
 await t.test("fresh inherited session still cannot enable, regress a fence or claim after CLOSED",async()=>{
  const inventory=await restarted.query(sql("owner-maintenance-worker")) as unknown as {rows:unknown[]}[];
  assert.deepEqual(inventory.flatMap(r=>r.rows),[{restricted:true,limited:true,decision_guards:true,control_guards:5}]);
  const state=await snapshot();
  assert.equal(state.generation,"4");
  await assert.rejects(restarted.query(ARM_LEASE_SQL,armArgs),/shared_disable_claim/);
  assert.equal((await restarted.query(ACQUIRE_LEASE_SQL,["fixture-0","old-worker",new Date(),lease.credential_fingerprint,
    lease.vault_secret_id,lease.provider_connection_id,lease.financial_account_id,owners[0],new Date()])).rowCount,0);
  for(const change of ["execution_enabled=true,kill_switch=false","owner_control_epoch=1","revision=0"])
   await assert.rejects(restarted.query("UPDATE public.v13_production_account SET "+change+" WHERE id='fixture-0'"),/shared_disable_account/);
  for(const change of ["fencing_token=7","holder_id='replacement'","state='owned',released_at=null,arm_requested=true"])
   await assert.rejects(restarted.query("UPDATE private.kalshi_account_worker_lease SET "+change+
     " WHERE execution_account_id='fixture-0'"),/shared_disable_claim/);
  await assert.rejects(restarted.query(`INSERT INTO public.v13_production_account
    (id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,
     owner_user_id,execution_enabled,kill_switch)
     VALUES('new',1,2,repeat('a',64),0,0,gen_random_uuid(),true,false)`),/shared_disable_account/);
  await assert.rejects(restarted.query(arm),/shared_disable_arm/);
  await assert.rejects(restarted.query(entry),/shared_disable_entry/);
  await assert.rejects(restarted.query(entry.replace("'PREPARED'","'DISPATCHED'")),/shared_disable_entry/);
  assert.deepEqual(await snapshot(),state);
 });
 await t.test("original source immutability blocks identity-only promotion, EXIT history remains writable",async()=>{
  const client=await restarted.connect();
  try{
   await client.query("BEGIN");
   await client.query(entry.replace("'source','SYNTHETIC:first','ENTRY'","null,null,'EXIT'")
     .replace("id,account_id","parent_id,id,account_id").replace("VALUES('test-id'","VALUES('old-id','test-id'"));
   await assert.rejects(client.query(`UPDATE public.v13_production_intent SET kind='ENTRY',
    direct_source_id='source',crossing_key='SYNTHETIC:first',parent_id=null WHERE id='test-id'`),/intent_source_immutable/);
  }finally{await client.query("ROLLBACK");client.release();}
 });
 await t.test("revocation stays writable, no affirmative authority created",async()=>{
  const tx=await other.connect();
  try{
   await tx.query("BEGIN");
   await tx.query(`INSERT INTO private.strata_direct_rounding_authority(account_id,owner_user_id,scope_generation,
      documentation_policy_digest,execution_fingerprint,verification_fingerprint,state)
     SELECT id,owner_user_id,1,repeat('a',64),repeat('b',64),repeat('c',64),'PENDING_REVIEW'
      FROM public.v13_production_account WHERE id='fixture-0'`);
   assert.equal((await tx.query(`UPDATE private.strata_direct_rounding_authority SET state='REVOKED',
    revoked_at=clock_timestamp() WHERE account_id='fixture-0' AND state='PENDING_REVIEW'`)).rowCount,1);
  }finally{await tx.query("ROLLBACK");tx.release();}
 });
 await t.test("stop and emergency kill remain available, no reactivation",async()=>{
  assert.equal((await restarted.query("UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true,owner_control_epoch=owner_control_epoch+1 WHERE id='fixture-0'")).rowCount,1);
  assert.equal((await restarted.query(KILL_LEASE_SQL,["fixture-0",owners[0],new Date()])).rows[0].fencing_token,"9");
  await assert.rejects(restarted.query("UPDATE private.kalshi_account_worker_lease SET state='released',account_kill=false WHERE execution_account_id='fixture-0'"),/shared_disable_claim/);
  const after=await snapshot();
  assert.equal(after.decisions,"0");assert.equal(after.approvals,"0");assert.equal(after.intents,"0");
  assert.equal(after.positions,"0");
  assert.ok(after.accounts.every((a:Record<string,unknown>)=>!a.execution_enabled&&a.kill_switch&&a.reserved_micros===0));
 });
});
