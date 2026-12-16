import {spawnSync} from "node:child_process";
import {automaticResumeAuthorized} from "../lib/strata/autoWithdrawalMaintenance";
import {pool as apiPool} from "@workspace/db";
import {createUserExecutionRouter,type UserScopePort} from "./userExecutionRouter";
import {createDatabaseUserScopePort} from "../lib/strata/userScopeDatabase";
import {ownerArmFence,assertOwnerArmFence} from "../lib/strata/ownerArmContext";
import {readOwnerArmScope} from "../lib/strata/ownerArmScope";
import {CHAMPION_BOT,WARREN_BOT,WARREN_BOT_HASH} from "../lib/strategies/ownerBotCatalog";
import {readCurrentOwnerArm} from "../lib/strata/ownerArmStore";
import {personalTradingControls} from "../lib/strata/sharedPersonalTradingControls";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import {Pool} from "pg";
import express from "express";
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from "jose";
import {maintenanceSchema} from "./maintenanceSchema.fixture";
import {digest} from "../lib/v13-production/types";
import {createStrataAccess,verifySupabaseAccessToken,authenticatedArmSession} from "../lib/strata/supabaseAuth";
import {OWNER_ARM_CONFIRM,OWNER_START_CONFIRM} from "../lib/strata/ownerArmScope";
import {parseOwnerArmBody} from "../lib/strata/ownerArmPreparation";
import {withOwnerArmFence} from "../lib/strata/ownerArmContext";
import {ProductionLedger} from "../lib/v13-production/ledger";
import {ProductionLedger as WarrenLedger} from "../lib/warren-runtime/v1/v13-production/ledger";
import {armTransaction,beginOwnerArm,finishOwnerArm} from "../lib/strata/ownerArmStore";
import {claimWorkerLease as championClaim} from "../lib/strata/personalExecutionSupervisor";
import {claimWorkerLease as warrenClaim} from "../lib/warren-runtime/v1/strata/personalExecutionSupervisor";
import {HEARTBEAT_LEASE_SQL,ACQUIRE_LEASE_SQL,ARM_LEASE_SQL} from "../lib/strata/accountScopedExecution";
import {captureWorkerRelease,
  admitWorkerRelease,assertWorkerWire,type WorkerRelease} from "../lib/strata/sharedReactivation.fixture";
import {BUILD_PROVENANCE} from "../lib/buildProvenance";

const release="2".repeat(40),tree="3".repeat(40),bridge="1".repeat(40);
const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(url,process.env.DATABASE_URL);
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
for(const name of ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"])
 assert.equal(process.env[name],"false");
assert.equal(BUILD_PROVENANCE?.revision,release);
const login=()=>new Pool({connectionString:url.replace("v13_test@","maintenance_successor@")});
if(process.env.STRATA_DISPOSABLE_READY_PROCESS==="true"){
 test("fresh API process uses the database request and the same verified synthetic session",async t=>{
  const owner=process.env.TEST_ARM_OWNER!,session=process.env.TEST_ARM_SESSION!;
  assert.equal(apiPool.totalCount,0);
  apiPool.options.connectionString=url.replace("v13_test@","maintenance_successor@");
  t.after(async()=>{await apiPool.end();});
  const key=await generateKeyPair("ES256"),keys=createLocalJWKSet({keys:[await exportJWK(key.publicKey)]});
  const supabaseUrl="https://fixture.invalid";
  const access=createStrataAccess({verifyToken:v=>verifySupabaseAccessToken(v,{keys,supabaseUrl}),
    roleOf:async id=>(await apiPool.query("SELECT role FROM public.profiles WHERE id=$1",[id])).rows[0]?.role??null});
  const app=express();app.use("/api/strata/me",createUserExecutionRouter(access.requireUser,createDatabaseUserScopePort(apiPool)));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const address=server.address();assert.ok(address&&typeof address==="object");
  for(const sid of [randomUUID(),session]){
   const bearer=await new SignJWT({aal:"aal2",role:"authenticated",session_id:sid})
    .setProtectedHeader({alg:"ES256"}).setSubject(owner).setAudience("authenticated").setIssuer(supabaseUrl+"/auth/v1")
    .setIssuedAt().setExpirationTime("60s").sign(key.privateKey);
   const r=await fetch("http://127.0.0.1:"+address.port+"/api/strata/me/arm/current",
     {redirect:"error",headers:{authorization:"Bearer "+bearer}});
   const b=await r.json() as {ready:boolean;requestId:string};
   assert.equal(r.status,sid===session?200:409);
   if(sid===session){assert.equal(b.ready,true);assert.equal(b.requestId,process.env.TEST_ARM_REQUEST);}
  }
 });
}else if(process.env.STRATA_DISPOSABLE_DISABLE_RESTART==="true"){
 test("recovery refuses an old process after restart",async t=>{
  const db=login(); t.after(async()=>{await db.end();});
  await assert.rejects(db.query("SELECT private.strata_generation_current_v2($1,$2)",[release,tree]),/shared_successor_not_current/);
  assert.equal((await db.query("SELECT count(*)::int n FROM public.v13_production_intent WHERE state='UNKNOWN'")).rows[0].n,2);
  await assert.rejects(db.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='fixture-0'"),
    /shared_successor_not_current/);
  assert.equal((await db.query("SELECT count(*)::int n FROM private.kalshi_account_worker_lease WHERE arm_requested")).rows[0].n,0);
 });
}else test("one-way shared disable, closed generation and synthetic authenticated successor",async t=>{
 const {setup,worker:old,owners,sql}=await maintenanceSchema(t,3);
 const id=randomUUID();
 const phase=(s:string)=>setup.query("SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)",[id,s,bridge,release]);
 // Synthetic owner scopes compatible with the real Wallets review contract.
 await setup.query("UPDATE public.v13_production_account SET minimum_exit_micros=10000");
 await setup.query("INSERT INTO public.profiles(id,role) SELECT id,'STANDARD' FROM auth.users");
 await setup.query(`INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,
   bot_id,bot_fingerprint,policy_hash,release_sha,request_id)
   VALUES('fixture-1',$1,$2,$3,repeat('a',64),$4,$5)`,[owners[1],WARREN_BOT,WARREN_BOT_HASH,release,randomUUID()]);
 await setup.query(sql("shared-disable"));
 await phase("PIN");
 await setup.query("SELECT private.strata_disable_shared_v1($1,$2,$3,1,3,clock_timestamp(),$4)",[id,bridge,release,digest({synthetic:true})]);
 await phase("RELEASE");
 try{await assert.rejects(setup.query(sql("shared-reactivation.fixture")),/shared_successor_not_closed/);}
 finally{await setup.query("ROLLBACK");}
 await phase("CLOSED");
 await setup.query("CREATE ROLE maintenance_successor LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE; GRANT strata_api_runtime TO maintenance_successor");
 await setup.query(sql("shared-reactivation.fixture"));
 // Match directNativeCombined.fixture's read-only registry access. No row is seeded.
 await setup.query(`GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
  CREATE POLICY fixture_registry_read ON private.strata_direct_rounding_authority
    FOR SELECT TO strata_api_runtime USING(true)`);
 const db=login();t.after(async()=>{await db.end();});
 const current="SELECT private.strata_generation_current_v2($1,$2)::text g";
 await assert.rejects(db.query(current,[release,tree]),/shared_successor_not_current/);
 await setup.query(`INSERT INTO private.strata_successor_v2(generation,window_id,release_sha,tree_sha,login_oid)
  SELECT generation,$1,$2,$3,'maintenance_successor'::regrole::oid FROM private.strata_maintenance_serial_v1`,[id,release,tree]);
 assert.equal((await db.query(current,[release,tree])).rows[0].g,"4");
 await assert.rejects(old.query(current,[release,tree]),/permission denied/);
 for(const [sha,object] of [[bridge,tree],[release,bridge]])
   await assert.rejects(db.query(current,[sha,object]),/shared_successor_not_current/);
 const revoke=()=>setup.query("UPDATE private.strata_successor_v2 SET revoked_at=clock_timestamp()");
 // The setup role is never used by the API. The caller, AAL2 middleware and
 // application transaction functions run unchanged against the successor login.
 assert.equal(apiPool.totalCount,0);
 apiPool.options.connectionString=url.replace("v13_test@","maintenance_successor@");
 t.after(async()=>{await apiPool.end();});
 assert.deepEqual((await apiPool.query("SELECT session_user,current_user")).rows,
   [{session_user:"maintenance_successor",current_user:"maintenance_successor"}]);
 assert.equal((await db.query("SELECT count(*)::int n FROM public.live_execution_config WHERE live_execution_enabled AND NOT manual_kill_switch")).rows[0].n,0);
 // Exercise production-mode release selectors only in the orders-disabled,
 // credential-stripped child, using the runner's synthetic build identity.
 Object.assign(process.env,{NODE_ENV:"production",STRATA_PUBLIC_SELF_SERVICE_ENABLED:"true",
  STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA:release,STRATA_WARREN_BUFFETT_LIVE_ENABLED:"true",STRATA_WARREN_BUFFETT_LIVE_SHA:release});
 const port=createDatabaseUserScopePort(apiPool);
 const accounts=owners.map((owner,i)=>({owner,account:"fixture-"+i,session:randomUUID()}));
 const bound=new Map<string,WorkerRelease>();
 const lease=async(account:string)=>(await db.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
 const key=await generateKeyPair("ES256"),keys=createLocalJWKSet({keys:[await exportJWK(key.publicKey)]});
 const supabaseUrl="https://fixture.invalid";
 const token=(owner:string,session:string,aal="aal2",expiry=180)=>new SignJWT({aal,role:"authenticated",session_id:session})
  .setProtectedHeader({alg:"ES256"}).setSubject(owner).setAudience("authenticated").setIssuer(supabaseUrl+"/auth/v1")
  .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+expiry).sign(key.privateKey);
 const app=express();app.use(express.json());
 const auth=createStrataAccess({verifyToken:v=>verifySupabaseAccessToken(v,{keys,supabaseUrl}),
   roleOf:async subject=>(await apiPool.query("SELECT role FROM public.profiles WHERE id=$1",[subject])).rows[0]?.role??null});
 let calls=0;
 let onCash:(()=>Promise<void>)|undefined;
 const diagnostic:string[]=[];
 const record=(e:unknown)=>{
  const m=e instanceof Error?e.message:"fixture_failure";
  diagnostic.push(/^[a-zA-Z_ .":()$0-9-]{1,115}$/.test(m)?m:"fixture_failure");
 };
 // Only the external cash result and the scheduler are stand-ins. No order
 // adapter is installed. No test wrapper supplies a transaction ticket.
 const controlled={...port,reconcileCash:async()=>{
   calls++;if(onCash)await onCash();
   return {ok:true,reason:"synthetic_cash_no_transport"};
  },control:async(owner:string,action:"START")=>{
   calls++;
   const f=ownerArmFence();
   if(!f?.maintenance||action!=="START"||f.ownerId!==owner)throw Error("unscoped_test_control");
   const claim=f.accountId==="fixture-0"?championClaim:warrenClaim;
   const w=await lease(f.accountId),holder="fresh-"+randomUUID();
   const input={ownerUserId:f.ownerId,executionAccountId:f.accountId,holderId:holder,fingerprint:w.credential_fingerprint,
    financialAccountId:w.financial_account_id,providerConnectionId:w.provider_connection_id,vaultSecretId:w.vault_secret_id,
    now:new Date().toISOString(),staleBefore:new Date(Date.now()-60000).toISOString()};
   try{
    if(onCash){
     // STOP mutated the durable epoch while the cash call was in flight.
     // Require the actual refused claim, never an assertion as the refusal.
     const stale=await claim(db,input);
     assert.equal(stale.ok,false);
     if(stale.ok)throw Error("unexpected_late_claim");
     return stale;
    }
    assert.equal((await claim(old,input)).ok,false);
    for(const change of [{epoch:"1"},{sha:bridge},{maintenance:undefined},
      {maintenance:Object.freeze({...f.maintenance,generation:"2"})}]){
      const wrong:typeof f={...f,...change};
      assert.equal((await withOwnerArmFence(wrong,()=>claim(db,input))).ok,false);
    }
    assert.deepEqual(await lease(f.accountId),w);
    // Fail after the first lease write. No ticket is supplied by this fault
    // wrapper and neither statement may survive the transaction.
    let armed=false;
    const fault={query:db.query.bind(db),connect:async()=>{
      const tx=await db.connect();
      return {release:(err?:Error)=>tx.release(err),query:async(q:string,v?:unknown[])=>{
       if(q===ACQUIRE_LEASE_SQL&&armed)throw Error("synthetic_acquire_abort");
       const r=await tx.query(q,v);
       if(q===ARM_LEASE_SQL&&r.rows.length===1)armed=true;
       return r;
      }};
    }};
    assert.equal((await claim(fault,input)).ok,false);
    assert.equal(armed,true);
    assert.deepEqual(await lease(f.accountId),w);
    const got=await claim(db,input);
    if(!got.ok)throw Error(got.reason);
    const b=captureWorkerRelease({owner,account:f.accountId,holder,fence:got.fencingToken});
    assert.ok(b);
    await assert.rejects(armTransaction(db,tx=>admitWorkerRelease(tx,b,"PREPARE",randomUUID())),/shared_attempt_interrupted/);
    assert.equal((await claim(db,input)).ok,false);
    bound.set(f.accountId,b);
    return {ok:true,reason:"synthetic_claim_only",workerStarted:false};
   }catch(e){record(e);throw e;}
  }} as unknown as UserScopePort;
 // Both requests go through the normal owner router. The scheduler probe is
 // isolated on a second mount so that direct controls exercise the real port.
 app.use("/api/strata/me",createUserExecutionRouter(auth.requireUser,port));
 app.use("/claim",createUserExecutionRouter(auth.requireUser,controlled));
 // For the genuine control port only replace the venue cash observation.
 // A refused control must never fall through to the separate scheduler fixture.
 app.use("/disabled",createUserExecutionRouter(auth.requireUser,{...port,reconcileCash:controlled.reconcileCash}));
 // The platform is deliberately disabled. To test post-qualification READY
 // independently, model only the offline activation writes under the actual
 // authenticated fence. No approval, owner-store admission or signature is seeded.
 app.post("/synthetic-ready",auth.requireUser,async(req,res)=>{
  try{
   const owner=res.locals.strata.subject;
   const parsed=parseOwnerArmBody(req.body);if(!parsed)throw Error("missing_confirmation");
   const scope=await readOwnerArmScope(owner);
   if(scope.scopeDigest!==parsed.scopeDigest)throw Error("changed_review");
   const f=await beginOwnerArm({owner,account:scope.accountId,requestId:parsed.requestId,scopeDigest:scope.scopeDigest,
     sha:scope.releaseSha,expectedEpoch:scope.controlEpoch,maintenance:scope.maintenance},db);
   if(!f)throw Error("duplicate");
   await withOwnerArmFence(f,async()=>{
    await armTransaction(db,async tx=>{
     await assertOwnerArmFence(tx,owner);
     await tx.query("UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE execution_account_id=$1 AND state='released' AND NOT arm_requested",[f.accountId]);
     await tx.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false,revision=revision+1 WHERE id=$1 AND owner_user_id=$2",[f.accountId,owner]);
    });
    await finishOwnerArm(f,{policyHash:scope.policyHash,feeDigest:scope.feeDigest,stakeCents:scope.stakeCents,fingerprint:scope.fingerprint},db);
   });
   res.json(await readCurrentOwnerArm(owner,db));
  }catch(e){record(e);res.status(409).json({refused:true});}
 });
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(()=>{server.closeAllConnections();server.close();});
 const address=server.address();assert.ok(address&&typeof address==="object");
 type Actor={owner:string;account:string;session:string};
 const api="api/strata/me/";
 const call=async(a:Actor,path:string,body?:object,aal="aal2",expiry=180)=>{
  const r=await fetch("http://127.0.0.1:"+address.port+"/"+path,{method:body?"POST":"GET",redirect:"error",headers:{
   "content-type":"application/json",authorization:"Bearer "+await token(a.owner,a.session,aal,expiry)},body:body?JSON.stringify(body):undefined});
  const data=await r.json() as {review?:{scopeDigest:string;botId:string;confirmation:string};state:string;reason:string;ready:boolean;ok:boolean};
  return {status:r.status,...data};
 };
 const good=async(a:Actor,path:string,body?:object)=>{
   const r=await call(a,path,body);assert.equal(r.status,200,diagnostic.at(-1)??r.reason);return r;
 };
 const reviewed=async(a:Actor)=>{
   const {review}=await good(a,api+"arm/review");assert.ok(review);
   assert.equal(review.botId,a.account==="fixture-1"?WARREN_BOT:CHAMPION_BOT);
   assert.equal(review.confirmation,OWNER_ARM_CONFIRM);
   assert.equal("maintenance" in review,false);
   return {scopeDigest:review.scopeDigest,requestId:randomUUID(),confirmation:review.confirmation};
 };
 const start=(requestId:string)=>({requestId,confirmation:OWNER_START_CONFIRM});
 await t.test("closed generation 4 alone leaves all three accounts disabled, no approvals or owner decisions",async()=>{
  const check=await setup.query(`SELECT count(*)::int n,
   (SELECT count(*)::int FROM private.strata_owner_maintenance_v1) decisions,
   (SELECT count(*)::int FROM private.strata_direct_rounding_authority) grants
   FROM public.v13_production_account WHERE kill_switch AND NOT execution_enabled AND owner_control_epoch=1`);
  assert.deepEqual(check.rows,[{n:3,decisions:0,grants:0}]);
  await assert.rejects(db.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false"),
    /shared_request_unbound/);
  await assert.rejects(old.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false"),
    /shared_successor_login_required/);
  await assert.rejects(beginOwnerArm({owner:accounts[0]!.owner,account:accounts[0]!.account,requestId:randomUUID(),
   scopeDigest:"a".repeat(64),sha:release,expectedEpoch:"1"},db),/maintenance_generation_unverified/);
 });
 await t.test("AAL1, missing session, expired auth, stale release, wrong owner or session cannot prepare",async()=>{
  const a=accounts[0]!;
  assert.equal((await call(a,api+"arm/review",undefined,"aal1")).status,401);
  assert.equal((await call(a,api+"arm/review",undefined,"aal2",-1)).status,401);
  assert.equal((await call({...a,session:""},api+"arm/review")).status,409);
  const review=await reviewed(a);
  assert.equal((await call(accounts[1]!,api+"arm",review)).status,409);
  assert.equal((await call({...a,session:randomUUID()},api+"arm",review)).status,409);
  assert.equal((await call(a,api+"arm",{...review,generation:"4"})).status,409);
  process.env.RAILWAY_GIT_COMMIT_SHA=bridge;
  try{assert.equal((await call(a,api+"arm",review)).status,409);}finally{process.env.RAILWAY_GIT_COMMIT_SHA=release;}
  assert.equal((await setup.query("SELECT count(*)::int n FROM private.strata_generation_run_v2")).rows[0].n,0);
 });
 await t.test("failed owner request insertion and server-side ROLLBACK cannot leave an epoch or a run",async()=>{
   const a=accounts[0]!;
   const review=await reviewed(a);
   // Fixture fault after BEGIN admission, before the request can commit.
   assert.match(review.requestId,/^[0-9a-f-]{36}$/);
   await setup.query("ALTER TABLE private.strata_owner_arm_attempt ADD CONSTRAINT test_abort_insert CHECK(request_id <> '"+review.requestId+"'::uuid)");
   try{
    const failed=await call(a,api+"arm",review);assert.equal(failed.status,409);
    assert.equal(failed.reason,"owner_arm_outcome_unconfirmed");
   }finally{await setup.query("ALTER TABLE private.strata_owner_arm_attempt DROP CONSTRAINT test_abort_insert");}
   await assert.rejects(armTransaction(db,async tx=>{
     await tx.query("SELECT 1/0").catch(()=>undefined);
   }),/owner_arm_commit_unknown/);
   const r=await setup.query(`SELECT owner_control_epoch::text AS epoch,
      (SELECT count(*)::int FROM private.strata_generation_run_v2) runs,
      (SELECT count(*)::int FROM private.strata_owner_arm_attempt) attempts
      FROM public.v13_production_account WHERE id='fixture-0'`);
   assert.deepEqual(r.rows,[{epoch:"1",runs:0,attempts:0}]);
 });
 await t.test("unbound legacy ARM and START including automatic withdrawal resume cannot reach signer or scheduler",async()=>{
  const a=accounts[0]!;
  const prev=process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED;
  process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED="true";
  try{
   for(const action of ["ARM","START"]){
    const response=await call(a,api+"control",{action});
    assert.equal(response.status,409,response.reason);assert.equal(response.reason,"owner_prepared_start_required");
   }
   const trap=createDatabaseUserScopePort({query:async()=>{throw Error("unexpected_query");}});
   assert.equal((await trap.control(a.owner,"START")).reason,"owner_prepared_start_required");
   assert.equal(automaticResumeAuthorized({wasRunning:true,wasArmed:true,initialKillSwitch:false,
     ownerInterrupted:false,ruleEnabled:true,ruleMatches:true}),true);
   assert.equal((await personalTradingControls.control(a.owner,"START")).reason,"owner_prepared_start_required");
  }finally{if(prev===undefined)delete process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED;else process.env.STRATA_AUTOMATIC_WITHDRAWALS_ENABLED=prev;}
  assert.equal(calls,0);
  assert.equal((await lease(a.account)).arm_requested,false);
 });
 for(const [index,a] of accounts.slice(0,2).entries()){
  const lane=index?"Warren":"Champion";
  await t.test(lane+" authenticated Wallets review and ARM reach the disabled trading gate, duplicate reads the same receipt",async()=>{
   const review=await reviewed(a);
   const before=calls;
   const view=await port.settings(a.owner);
   assert.equal(view.workerLeaseState,"released");assert.equal(view.workerRunning,false);
   const first=await call(a,api+"arm",review);
   assert.equal(first.status,409);assert.equal(first.reason,"owner_arm_platform_trading_disabled");
   const second=await good(a,api+"arm",review);
   assert.equal(second.state,"BLOCKED");
   assert.equal((await good(a,api+"arm/current")).ready,false);
   assert.equal((await lease(a.account)).arm_requested,false);
   const persisted=await setup.query("SELECT generation::text,epoch::text,reviewed_scope FROM private.strata_generation_run_v2 WHERE request=$1",[review.requestId]);
   assert.deepEqual(persisted.rows,[{generation:"4",epoch:"2",reviewed_scope:review.scopeDigest}]);
   assert.equal(calls,before);
  });
  await t.test(lane+" bound START reaches the real platform kill gate and remains stopped",async()=>{
   const review=await reviewed(a);
   assert.equal((await good(a,"synthetic-ready",review)).state,"READY");
   const before=calls;
   const r=await call(a,"disabled/start-prepared",start(review.requestId));
   assert.equal(r.status,409);
   assert.equal(r.reason,"global_kill_switch");
   assert.equal(calls,before+1);
   const after=await lease(a.account);
   assert.equal(after.state,"released");assert.equal(after.arm_requested,false);
   assert.equal((await good(a,api+"arm/current")).state,"BLOCKED");
  });
  await t.test(lane+" offline READY, actual START API, unwrapped claim and single committed STARTED",async()=>{
   const review=await reviewed(a);
   assert.equal((await good(a,"synthetic-ready",review)).state,"READY");
   assert.equal((await good(a,api+"arm/current")).ready,true);
   if(!index){
    // A new process has no prior request context. Only synthetic IDs cross.
    const child=spawnSync(process.execPath,[__filename],{timeout:12000,encoding:"utf8",env:{
      ...process.env,STRATA_DISPOSABLE_READY_PROCESS:"true",TEST_ARM_OWNER:a.owner,
      TEST_ARM_SESSION:a.session,TEST_ARM_REQUEST:review.requestId}});
    assert.equal(child.status,0,"fresh_process_readback_failed");
    assert.match(child.stdout,/fresh API process uses the database/);
    console.info("VERIFIED_COLD_API_SESSION_AND_READY");
   }
   const prepared=start(review.requestId);
   const before=calls;
   assert.equal((await call(accounts[1-index]!,"claim/start-prepared",prepared)).status,409);
   const other={...a,session:randomUUID()};
   assert.equal((await call(other,api+"arm/current")).status,409);
   assert.equal((await call(other,"claim/start-prepared",prepared)).status,409);
   assert.equal((await call(a,"claim/start-prepared",prepared,"aal2",-1)).status,401);
   assert.equal((await call(a,"claim/start-prepared",{...prepared,epoch:"3"})).status,409);
   process.env.STRATA_SHARED_REACTIVATION_SHA=bridge;
   try{assert.equal((await call(a,"claim/start-prepared",prepared)).status,409);}finally{process.env.STRATA_SHARED_REACTIVATION_SHA=release;}
   assert.equal(calls,before);
   const results=await Promise.all([call(a,"claim/start-prepared",prepared),call(a,"claim/start-prepared",prepared)]);
   assert.deepEqual(results.map(r=>r.status).sort(),[200,409],diagnostic.at(-1)??results.map(r=>r.reason).join(","));
   assert.equal((await call(a,"claim/start-prepared",prepared)).status,409);
   assert.equal(calls,before+2);
   const row=await good(a,api+"arm/current");
   assert.equal(row.state,"STARTED");assert.equal(row.ready,false);
   const b=bound.get(a.account)!;
   assert.equal(b.epoch,"4");assert.equal(b.generation,"4");
   assert.equal(b.fence,"11");assert.equal((await lease(a.account)).holder_id,b.holder);
  });
 }
 if(bound.size!==2)throw Error("missing_bound_runs");
 for(const [index,a] of accounts.slice(0,2).entries())await t.test((index?"Warren":"Champion")+" ledger PREPARE / claim / FINAL bound to original run and one synchronous check",async()=>{
  const w=bound.get(a.account)!;
  const ledger=index?new WarrenLedger(db,a.account):new ProductionLedger(db,a.account);
  const intent=randomUUID(),ticker="SYNTHETIC-"+index;
  await setup.query(`INSERT INTO public.strata_direct_entry_source(id,account_id,market_ticker,crossing_key,
   observed_at,oldest_source_at,closes_at,evidence_bytes,evidence_sha256)
   VALUES($1,$2,$3,$3||':first',now(),now(),now()+interval '1 minute','{}',
    encode(sha256(convert_to('{}','UTF8')),'hex'))`,[intent,a.account,ticker]);
  const entry=`INSERT INTO public.v13_production_intent(id,account_id,direct_source_id,crossing_key,kind,market,
   side,state,request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,reserved_micros,exit_fee_micros)
   VALUES($1,$2,$1,$3||':first','ENTRY',$3,'YES','PREPARED','{}','{}',repeat('a',64),repeat('a',64),repeat('a',64),$1,0,0)`;
  const args=[intent,w.account,ticker];
  const dispatch="UPDATE public.v13_production_intent SET state='DISPATCHED',dispatch_at=clock_timestamp() WHERE id=$1";
  const original=process.env.STRATA_SHARED_REACTIVATION_SHA;
  delete process.env.STRATA_SHARED_REACTIVATION_SHA;
  try{
   await assert.rejects(ledger.transaction(tx=>admitWorkerRelease(tx,w,"PREPARE",intent)),/maintenance_generation_unverified/);
  }finally{process.env.STRATA_SHARED_REACTIVATION_SHA=original;}
  await assert.rejects(db.query(entry,args),/shared_transaction_unbound/);
  for(const bad of [{holder:"old"},{generation:"2"},{epoch:"1"},{fence:"7"},{request:randomUUID()},{release:bridge},{tree:bridge}])
   await assert.rejects(ledger.transaction(tx=>admitWorkerRelease(tx,{...w,...bad},"PREPARE",intent)),
    /shared_(worker_stale|generation_invalid|owner_epoch_changed|request_unbound)|maintenance_generation_unverified/);
  await assert.rejects(ledger.transaction(async tx=>{
   await admitWorkerRelease(tx,w,"PREPARE",intent);await tx.query(entry,args);throw Error("test_abort");
  }),/test_abort/);
  assert.equal((await setup.query("SELECT count(*)::int n FROM private.strata_generation_entry_v2 WHERE intent_id=$1",[intent])).rows[0].n,0);
  await ledger.transaction(async tx=>{await admitWorkerRelease(tx,w,"PREPARE",intent);await tx.query(entry,args);});
  await assert.rejects(db.query(dispatch,[intent]),/shared_transaction_unbound/);
  await assert.rejects(ledger.transaction(tx=>admitWorkerRelease(tx,w,"FINAL",intent,ledger.currentWireScopeToken())),/shared_dispatch_unbound/);
  await ledger.transaction(async tx=>{await admitWorkerRelease(tx,w,"DISPATCH",intent);await tx.query(dispatch,[intent]);});
  let count=0;
  await ledger.transaction(async tx=>{
   const scope=ledger.currentWireScopeToken();
   assert.throws(()=>assertWorkerWire(tx,w,scope),/maintenance_generation_unverified/);
   await admitWorkerRelease(tx,w,"FINAL",intent,scope);
   assert.throws(()=>assertWorkerWire(tx,w,{}),/maintenance_generation_unverified/);
   // Gate only. No adapter, network request, order or fill.
   ledger.setFinalWireClock(()=>{count++;});
   assertWorkerWire(ledger.currentTransaction(),w,scope);
   ledger.assertFinalWireClock();
   assert.throws(()=>assertWorkerWire(tx,w,scope),/maintenance_generation_unverified/);
  });
  assert.equal(count,1);
  await assert.rejects(ledger.transaction(tx=>admitWorkerRelease(tx,w,"FINAL",intent,ledger.currentWireScopeToken())),/shared_dispatch_unbound/);
  await db.query("UPDATE public.v13_production_intent SET state='UNKNOWN' WHERE id=$1",[intent]);
  await assert.rejects(ledger.transaction(tx=>admitWorkerRelease(tx,w,"FINAL",intent,ledger.currentWireScopeToken())),/shared_dispatch_unbound/);
  const beatArgs=[w.account,w.owner,new Date(),w.holder,w.fence,(await lease(w.account)).credential_fingerprint];
  await assert.rejects(old.query(HEARTBEAT_LEASE_SQL,beatArgs),/shared_successor_login_required/);
  assert.equal((await db.query(HEARTBEAT_LEASE_SQL,beatArgs)).rowCount,1);
 });

 await t.test("STOP during reconciliation invalidates START, DISARM remains available",async()=>{
  const a=accounts[2]!;
  const review=await reviewed(a);
  assert.equal((await good(a,"synthetic-ready",review)).state,"READY");
  let stop:string|undefined;
  onCash=async()=>{const r=await call(a,api+"control",{action:"STOP"});stop=r.reason;assert.equal(r.status,200,r.reason);};
  const r=await call(a,"claim/start-prepared",start(review.requestId));
  onCash=undefined;
  assert.equal(r.status,409);assert.equal(r.reason,"owner_start_interrupted_or_lease_unavailable");assert.ok(stop);assert.equal(bound.has(a.account),false);
  const w=await lease(a.account);assert.equal(w.arm_requested,false);assert.equal(w.state,"released");
  assert.equal((await good(a,api+"arm/current")).state,"INTERRUPTED");
  await good(a,api+"control",{action:"DISARM"});
 });
 await t.test("maintenance cannot advance during uncertainty, STOP and retained reconciliation stay available",async()=>{
  const w=bound.get("fixture-0")!;
  await assert.rejects(setup.query("SELECT private.strata_maintenance_phase_v1($1,'PIN',$2,$3)",
    [randomUUID(),release,"8".repeat(40)]),/maintenance_unresolved/);
  await db.query("UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1 WHERE id=$1",[w.account]);
  await assert.rejects(armTransaction(db,tx=>admitWorkerRelease(tx,w,"PREPARE",randomUUID())),/shared_owner_epoch_changed/);
  await assert.rejects(db.query("UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch-1 WHERE id=$1",[w.account]),/shared_disable_account/);
  await db.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id=$1",[w.account]);
  const readback=await lease(w.account);
  assert.equal(readback.state,"owned");assert.equal(readback.arm_requested,false);
 });
 await t.test("locked generation excludes concurrent revocation, then blocks old request and heartbeat",async()=>{
  const w=bound.get("fixture-1")!;
  const tx=await setup.connect();
  try{
    await armTransaction(db,async gate=>{
     await admitWorkerRelease(gate,w,"PREPARE",randomUUID());
     await tx.query("BEGIN");
     await tx.query("SET LOCAL lock_timeout='100ms'");
     await assert.rejects(tx.query("UPDATE private.strata_successor_v2 SET revoked_at=clock_timestamp()"),{code:"55P03"});
     await tx.query("ROLLBACK");
    });
  }finally{tx.release();}
  await revoke();
  assert.equal((await call(accounts[2]!,api+"arm/review")).status,409);
  await assert.rejects(setup.query("UPDATE private.strata_successor_v2 SET revoked_at=null"),/shared_release_immutable/);
  await assert.rejects(armTransaction(db,gate=>admitWorkerRelease(gate,w,"PREPARE",randomUUID())),/shared_successor_not_current/);
  const hb=[w.account,w.owner,new Date(),w.holder,w.fence,(await lease(w.account)).credential_fingerprint];
  await assert.rejects(db.query(HEARTBEAT_LEASE_SQL,hb),/shared_successor_not_current/);
  await db.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id=$1",[w.account]);
  assert.equal((await lease(w.account)).arm_requested,false);
  await good(accounts[2]!,api+"control",{action:"KILL"});
  assert.equal((await lease("fixture-2")).arm_requested,false);
  assert.equal((await lease("fixture-2")).account_kill,true);
  const counts=await setup.query(`SELECT (SELECT count(*)::int FROM private.strata_owner_maintenance_v1) decisions,
     (SELECT count(*)::int FROM private.strata_direct_rounding_authority) approvals,
     (SELECT count(*)::int FROM public.v13_production_intent WHERE state='UNKNOWN') unresolved,
     (SELECT count(*)::int FROM private.strata_generation_entry_v2 WHERE admitted IS NOT NULL) checked`);
  assert.deepEqual(counts.rows,[{decisions:0,approvals:0,unresolved:2,checked:2}]);
 });
});
