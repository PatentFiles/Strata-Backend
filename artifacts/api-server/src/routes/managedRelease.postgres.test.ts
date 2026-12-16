import {type UserScopePort} from "./userExecutionRouter";
import {ownerArmFence,assertOwnerArmFence,withOwnerArmFence} from "../lib/strata/ownerArmContext";
import {readOwnerArmScope} from "../lib/strata/ownerArmScope";
import {readCurrentOwnerArm,armTransaction,beginOwnerArm,finishOwnerArm} from "../lib/strata/ownerArmStore";
import {parseOwnerArmBody} from "../lib/strata/ownerArmPreparation";
import {claimWorkerLease as championClaim} from "../lib/strata/personalExecutionSupervisor";
import {claimWorkerLease as warrenClaim} from "../lib/warren-runtime/v1/strata/personalExecutionSupervisor";
import {OWNER_START_CONFIRM} from "../lib/strata/ownerArmScope";
import {pool as apiPool} from "@workspace/db";
import {createUserExecutionRouter} from "./userExecutionRouter";
import {createDatabaseUserScopePort} from "../lib/strata/userScopeDatabase";
import {createStrataAccess,verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {CHAMPION_BOT,WARREN_BOT,WARREN_BOT_HASH} from "../lib/strategies/ownerBotCatalog";
import {OWNER_ARM_CONFIRM} from "../lib/strata/ownerArmScope";
import {once} from "node:events";
import express from "express";
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from "jose";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {Pool} from "pg";
import {maintenanceSchema} from "./maintenanceSchema.fixture";
import {runCustodyTests} from "../direct-review/managedCustody.fixture";
import {collectDisposableDrain,collectSharedDrain} from "../lib/strata/sharedMaintenanceCollector";

const env=process.env;
const url=env.V13_DISPOSABLE_DATABASE_URL!;
assert.equal(url,env.DATABASE_URL);
assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(env.NODE_ENV,"test");
assert.equal(env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
for (const key of ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"])
 assert.equal(env[key],"false");
const db=new URL(url);
const sql=(name:string)=>readFileSync("../../docs/qualification/"+name+".sql","utf8");
const one={bridge:"1".repeat(40),bridgeTree:"a".repeat(40),target:"2".repeat(40),targetTree:"b".repeat(40)};
const two={bridge:one.target,bridgeTree:one.targetTree,target:"3".repeat(40),targetTree:"c".repeat(40)};
const login=(pair:typeof one)=>"strata_successor_"+pair.target;
const connect=(role:string,name="postgres")=>new Pool({connectionString:
 "postgresql://"+role+"@127.0.0.1:"+db.port+"/"+name,max:4,connectionTimeoutMillis:2000});
const current="SELECT private.strata_generation_current_v2($1,$2)::text AS generation";
const activate="UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id='fixture-0'";
const fail=/shared_|permission denied|maintenance_|drain_/;
const check=async(p:Pool,pair:typeof one,g:number,windowId?:string)=>{
 const c=await p.connect();
 try{
  const out=await c.query(sql("shared-worker-preflight"));
  const rows=(Array.isArray(out)?out:[out]).flatMap(r=>r.rows);
  assert.equal(rows.length,1);
  for(const k of ["restricted","isolated","writer_confined","guards","current_release"])assert.equal(rows[0][k],true,k);
  assert.equal(rows[0].release_sha,pair.target);
  assert.equal(rows[0].tree_sha,pair.targetTree);
  if(windowId)assert.equal(rows[0].window_id,windowId);
  assert.equal(String(rows[0].generation),String(g));
 }finally{c.release(true);}
};
if(env.STRATA_DISPOSABLE_DRAIN_OFF_PROBE==="true"){
 test("ordinary cold boot creates no drain scheduler, challenge or connection",async()=>{
  assert.equal(env.STRATA_SHARED_DRAIN_ENABLED,undefined);
  const {sharedDrainBoot,sharedDrainOnly}=await import("../lib/strata/sharedMaintenanceMode");
  const {startSharedDrainScheduler}=await import("../lib/strata/sharedMaintenanceScheduler");
  assert.equal(sharedDrainOnly,false);assert.equal(sharedDrainBoot,null);
  assert.equal(startSharedDrainScheduler(),null);assert.equal(apiPool.totalCount,0);
 });
}else if(env.STRATA_DISPOSABLE_DISABLE_RESTART==="true"){
 test("cold PostgreSQL and process restart preserve receipt, revocation, replacement and denial",async t=>{
  const first=connect(login(one)),second=connect(login(two)),operator=connect("postgres"),old=connect("maintenance_fixture");
  t.after(async()=>{await Promise.all([first.end(),second.end(),operator.end(),old.end()]);});
  await assert.rejects(first.query(current,[one.target,one.targetTree]),fail);
  await assert.rejects(old.query(activate),fail);
  await assert.rejects(second.query(activate),fail);
  await check(second,two,8);
  assert.deepEqual((await operator.query(`SELECT
    (SELECT count(*)::int FROM private.strata_disable_receipt_v1) AS receipts,
    (SELECT count(*)::int FROM private.strata_successor_v2) AS releases,
    (SELECT count(*)::int FROM private.strata_successor_revocation_v2) AS revocations,
    (SELECT count(*)::int FROM public.v13_production_account WHERE NOT execution_enabled AND kill_switch AND reserved_micros=0) AS off,
    (SELECT count(*)::int FROM private.kalshi_account_worker_lease WHERE state='released' AND NOT arm_requested AND fencing_token>=9) AS released,
    (SELECT count(*)::int FROM private.strata_owner_maintenance_v1) AS consent,
    (SELECT count(*)::int FROM public.v13_production_intent) AS intents`)).rows[0],
    {receipts:2,releases:2,revocations:1,off:4,released:4,consent:0,intents:0});
 });
}else test("managed release on an isolated PG17 cluster only",async t=>{
 let publicKey="";
 await t.test("bootstrap disposable platform",async tt=>{publicKey=(await maintenanceSchema(tt,4)).publicKey;});
 // The launcher's fresh local cluster has no other clients or data.
 // The managed scripts below are read as-is. They never run as a superuser.
 const bootstrap=connect("supabase_admin","template1");
 try{
  const probe=await bootstrap.query(`SELECT 1 FROM pg_roles WHERE oid=10 AND rolname=session_user
   AND session_user='supabase_admin' AND current_user=session_user AND current_database()='template1'
   AND inet_server_port()=$1 AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
   AND current_setting('server_version_num')::int/10000=17 AND EXISTS(SELECT FROM pg_database WHERE datname=$2)
   AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE datname IN ('postgres',$2))`,[Number(db.port),db.pathname.slice(1)]);
  assert.equal(probe.rowCount,1);
  await bootstrap.query("ALTER DATABASE postgres RENAME TO untouched_empty_template");
  await bootstrap.query("ALTER DATABASE "+db.pathname.slice(1)+" RENAME TO postgres");
 }finally{await bootstrap.end();}
 const root=connect("supabase_admin");
 try{
  await root.query(`CREATE ROLE postgres LOGIN INHERIT CREATEROLE NOSUPERUSER NOBYPASSRLS;
   REASSIGN OWNED BY v13_test,unknown_recovery_backend,combined_auth_owner TO postgres;
   GRANT CONNECT ON DATABASE postgres TO postgres;
   ALTER TABLE public.strata_configured_stake ENABLE ROW LEVEL SECURITY;
   UPDATE public.v13_production_account SET minimum_exit_micros=10000;
   INSERT INTO public.profiles(id,role) SELECT id,'STANDARD' FROM auth.users;
   GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
   CREATE POLICY fixture_registry_read ON private.strata_direct_rounding_authority FOR SELECT TO strata_api_runtime USING(true);
   CREATE ROLE ${login(one)} LOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
   CREATE ROLE ${login(two)} LOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
   GRANT strata_api_runtime TO ${login(one)},${login(two)} WITH SET FALSE, INHERIT TRUE;`);
  await root.query(`INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,
    bot_id,bot_fingerprint,policy_hash,release_sha,request_id) SELECT id,owner_user_id,$1,$2,repeat('a',64),$3,$4
    FROM public.v13_production_account WHERE id='fixture-1'`,[WARREN_BOT,WARREN_BOT_HASH,one.target,randomUUID()]);
  // Mirror the platform operator's existing ability to inspect the calling
  // TLS session from SECURITY DEFINER code. No observer, uploader or app
  // receives this role. The installer itself never grants it.
  if(env.STRATA_DISPOSABLE_HANDOFF)await root.query("GRANT pg_read_all_stats TO postgres");
 }finally{await root.end();}
 const op=connect("postgres"),worker=connect("maintenance_fixture"),observer=connect("strata_maintenance_observer");
 const first=connect(login(one)),second=connect(login(two));
 t.after(async()=>{await Promise.all([op,worker,observer,first,second].map(p=>p.end()));});
 const schedulerOnly=env.STRATA_SCHEDULER_DISPOSABLE_ONLY==="true";
 if(!schedulerOnly)await t.test("technical renewal, synthetic custody and retained decisions",async tt=>runCustodyTests(tt,op,worker));
 const install=async(name:string)=>{
  const c=await op.connect();
  try{await c.query(sql(name));}finally{c.release(true);}
 };
 const accounting=async()=> (await op.query(`SELECT
   (SELECT jsonb_agg(jsonb_build_array(id,cash_micros,reserved_micros,policy_id,owner_held_policy) ORDER BY id)
       FROM public.v13_production_account) AS accounts,
   (SELECT count(*) FROM private.strata_owner_maintenance_v1) AS decisions,
   (SELECT count(*) FROM private.strata_direct_rounding_authority) AS approvals,
   (SELECT count(*) FROM private.strata_direct_rounding_review_audit) AS audits,
   (SELECT count(*) FROM public.v13_production_intent) AS intents,
   (SELECT count(*) FROM public.v13_production_position) AS positions`)).rows[0];
 const original=await accounting();
 if(env.STRATA_DISPOSABLE_HANDOFF==="success"){
  await op.query(readFileSync("../../supabase/migrations/20261127021634_direct_price_refusal_retry.sql","utf8"));
  await install("terminal-zero-native-registration");
 }
 await install("shared-disable-managed");
 if(schedulerOnly){
  const {verifyScheduler,checkSuccessorSession}=await import("./sharedScheduler.fixture");
  await verifyScheduler(t,op,worker,db,one,install,publicKey);
  if(env.STRATA_DISPOSABLE_HANDOFF==="success")await t.test("continued generation enrolls only the restricted successor, with no automatic enable",async()=>{
   const {rows:[{id}]}=await op.query("SELECT next_window AS id FROM private.strata_pin_continuation_v1 WHERE singleton");
   await install("shared-reactivation-managed");
   const enroll="SELECT private.strata_enroll_successor_v2($1,$2,$3,$4,$5) AS generation";
   const args=[id,one.bridge,one.target,one.targetTree,login(one)];
   await assert.rejects(worker.query(enroll,args),/permission denied/);
   await assert.rejects(op.query(enroll,[id,one.bridge,one.target,two.targetTree,login(one)]),fail);
   assert.equal((await op.query(enroll,args)).rows[0].generation,"5");
   await check(first,one,5,id);
   await checkSuccessorSession(db,one,id,"enrolled");
   await assert.rejects(op.query(enroll,args),fail);
   for(const p of [worker,first,second])await assert.rejects(p.query(activate),fail);
   assert.equal((await op.query("SELECT count(*)::int n FROM public.v13_production_account WHERE NOT kill_switch OR execution_enabled")).rows[0].n,0);
  });
  assert.deepEqual(await accounting(),original);
  return;
 }
 await t.test("installation inert, reinstallation fails, restricted worker has no operator grants",async()=>{
  await assert.rejects(install("shared-disable-managed"),/shared_install_scope_refused/);
  await assert.rejects(install("shared-reactivation-managed"),/shared_/);
  assert.equal((await op.query("SELECT count(*)::int n FROM public.v13_production_account WHERE execution_enabled")).rows[0].n,4);
  assert.equal((await op.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='strata_maintenance_observer'")).rows[0].rolcanlogin,false);
  await assert.rejects(worker.query("SELECT private.strata_drain_scope_v1()"),/permission denied/);
 });
 // Isolated loopback authentication only. The installer leaves the observer NOLOGIN.
 await op.query("ALTER ROLE strata_maintenance_observer LOGIN");
 await assert.rejects(observer.query("SELECT id FROM public.v13_production_account"),/permission denied/);
 await assert.rejects(collectSharedDrain(observer),/maintenance_window_closed|drain_bridge_unverified/);
 const window1=randomUUID(),window2=randomUUID();
 const phase=(id:string,x:typeof one,p:string)=>op.query(
  "SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)",[id,p,x.bridge,x.target]);
 const plan=(id:string,x:typeof one)=>op.query(`INSERT INTO private.strata_drain_plan_v1
  (window_id,bridge_sha,target_sha,bridge_tree,target_tree) VALUES ($1,$2,$3,$4,$5)`,
  [id,x.bridge,x.target,x.bridgeTree,x.targetTree]);
 const disable="SELECT private.strata_disable_shared_v1($1,$2,$3,$4,$5) AS generation";
 const enroll="SELECT private.strata_enroll_successor_v2($1,$2,$3,$4,$5) AS generation";
 const revoke="SELECT private.strata_revoke_successor_v2($1,$2)";
 const args=(id:string,x:typeof one)=>[id,x.bridge,x.target,x.targetTree,login(x)];
 const collect=(x:typeof one)=>collectDisposableDrain(observer,worker,x);
 const bind=(observationId:string)=>[window1,one.bridge,one.target,"1",observationId];
 await plan(window1,one);
 await phase(window1,one,"PIN");
 await t.test("a SET-disabled inherited elevated role is rejected before any credential read",async()=>{
  const admin=connect("supabase_admin");
  try{
   await admin.query(`CREATE ROLE test_only_elevated NOLOGIN CREATEDB;
    GRANT test_only_elevated TO maintenance_fixture WITH SET FALSE, INHERIT TRUE;`);
   let signed=0;
   await assert.rejects(collectDisposableDrain(observer,worker,{...one,onVerifiedGet:()=>{signed++;}}),
    /drain_database_unverified/);
   assert.equal(signed,0);
  }finally{
   await admin.query("REVOKE test_only_elevated FROM maintenance_fixture");
   await admin.end();
  }
 });
 await t.test("untrusted, replayed and expired inventory or scheduling fails closed",async()=>{
  for(const inventory of ["absent","incomplete","replay","expired","tampered","wrong-build","changed"] as const)
   await assert.rejects(collectDisposableDrain(observer,worker,{...one,inventory}),/drain_inventory_|drain_evidence_expired/);
  await assert.rejects(collectDisposableDrain(observer,worker,{...one,scheduled:()=>true}),/drain_worker_scheduled/);
  await assert.rejects(collectDisposableDrain(observer,worker,{...one,
    read:async(_m,at)=>({ok:true,observedAtMs:at,cashMicros:"45000000",historicalCoverageComplete:false,
      orders:[],positions:[],fills:[],settlements:[]})}),/drain_signed_flat_required/);
  await assert.rejects(collectDisposableDrain(observer,worker,{...one,targetTree:two.targetTree}),/drain_observation_refused/);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_drain_observation_v1")).rows[0].n,0);
 });
 const touch=async()=>{await op.query("UPDATE public.strata_configured_stake SET revision=revision+1 WHERE execution_account_id='fixture-0'");};
 await t.test("mutation during collection and after observation both fail",async()=>{
  await assert.rejects(collectDisposableDrain(observer,worker,{...one,beforeInsert:touch}),/drain_observation_refused/);
  const old=await collect(one);
  await touch();
  await assert.rejects(op.query(disable,bind(old.observationId)),/shared_disable_observation_changed/);
 });
 await t.test("late commit expires under the real database clock with no residual flags",async()=>{
  const observation=await collect(one);
  const c=await op.connect();
  try{
   await c.query("BEGIN");
   await c.query(disable,bind(observation.observationId));
   await new Promise(resolve=>setTimeout(resolve,5010));
   await assert.rejects(c.query("COMMIT"),/shared_disable_commit_expired/);
  }finally{c.release(true);}
  assert.equal((await op.query("SELECT count(*)::int n FROM public.v13_production_account WHERE execution_enabled")).rows[0].n,4);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_disable_receipt_v1")).rows[0].n,0);
  await assert.rejects(op.query(disable,bind(observation.observationId)),/shared_disable_observation_changed/);
 });
 const flow=async()=>{
  let gets=0;
  const receipt=await collectDisposableDrain(observer,worker,{...one,onVerifiedGet:()=>{gets++;}});
  assert.equal(receipt.accountCount,4);assert.equal(gets,28);
  console.info("SIGNED_DRAIN_REHEARSAL",JSON.stringify({accounts:receipt.accountCount,verifiedSyntheticGets:gets,
    observedToReceiptMs:Date.now()-receipt.oldestObservationMs,externalRequests:0,executionAuthority:receipt.executionAuthority}));
  assert.equal(receipt.executionAuthority,"NONE");
  const params=bind(receipt.observationId);
  await assert.rejects(worker.query(disable,params),/permission denied/);
  await assert.rejects(observer.query(disable,params),/permission denied/);
  const c=await op.connect();
  try{
   await c.query("BEGIN");await c.query(disable,params);
   await c.query("ROLLBACK");
  }finally{c.release(true);}
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_disable_receipt_v1")).rows[0].n,0);
  const results=await Promise.allSettled([op.query(disable,params),op.query(disable,params)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  for(const r of results)if(r.status==="rejected")assert.match(String(r.reason),/shared_disable/);
  await assert.rejects(op.query(disable,params),/shared_disable_scope_changed/);
  assert.deepEqual(await accounting(),original);
 };
 await flow();
 await t.test("four signed flat accounts, 28 verified GETs, rollback and concurrent single commit",async()=>{
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_disable_receipt_v1 WHERE generation=2")).rows[0].n,1);
  await assert.rejects(worker.query(activate),fail);
  await assert.rejects(op.query("UPDATE private.strata_drain_plan_v1 SET planned_at=now()"),/immutable/);
  await assert.rejects(install("shared-reactivation-managed"),/shared_/);
 });
 await phase(window1,one,"RELEASE");
 await phase(window1,one,"CLOSED");
 await assert.rejects(worker.query(activate),fail);
 await install("shared-reactivation-managed");
 await t.test("wrong inherited principal, wrong tree, stale request and unbound enable are denied",async()=>{
  await assert.rejects(op.query(enroll,[window1,one.bridge,one.target,one.targetTree,"maintenance_fixture"]),fail);
  await assert.rejects(op.query(enroll,[window1,one.bridge,one.target,two.targetTree,login(one)]),fail);
  await assert.rejects(worker.query(enroll,args(window1,one)),/permission denied/);
  await assert.rejects(first.query(current,[one.target,one.targetTree]),fail);
 });
 await t.test("a changed credential incarnation after closure vetoes enrollment without overwriting the receipt",async()=>{
  const c=await op.connect();
  try{
   await c.query("BEGIN");
   const change=await c.query("UPDATE private.kalshi_connection_credentials SET verified_at=clock_timestamp() WHERE role='verification'");
   assert.equal(change.rowCount,4);
   await assert.rejects(c.query(enroll,args(window1,one)),/shared_successor_not_closed/);
  }finally{await c.query("ROLLBACK");c.release();}
 });
 assert.equal((await op.query(enroll,args(window1,one))).rows[0].generation,"4");
 await check(first,one,4,window1);
 await t.test("exact successor activation inventory alone cannot start",async()=>{
  await assert.rejects(first.query(current,[two.target,two.targetTree]),fail);
  await assert.rejects(first.query(activate),fail);
  await assert.rejects(first.query("UPDATE private.strata_successor_v2 SET login_name='postgres'"),/permission denied/);
  await assert.rejects(first.query(revoke,[window1,"4"]),/permission denied/);
  await assert.rejects(op.query(enroll,args(window1,one)),fail);
  assert.deepEqual(await accounting(),original);
 });

 await t.test("managed login, authenticated platform-off gate and isolated scheduler controls",async tt=>{
  assert.equal(apiPool.totalCount,0);
  apiPool.options.connectionString="postgresql://"+login(one)+"@127.0.0.1:"+db.port+"/postgres";
  const release=one.target;
  const before={...process.env};
  tt.after(async()=>{for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];
    Object.assign(process.env,before);await apiPool.end();});
  Object.assign(process.env,{NODE_ENV:"production",STRATA_PUBLIC_SELF_SERVICE_ENABLED:"true",
   STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA:release,RAILWAY_GIT_COMMIT_SHA:release,STRATA_SHARED_REACTIVATION_SHA:release,
   STRATA_WARREN_BUFFETT_LIVE_ENABLED:"true",STRATA_WARREN_BUFFETT_LIVE_SHA:release});
  const port=createDatabaseUserScopePort(apiPool);
  const accounts=(await op.query("SELECT id AS account,owner_user_id::text AS owner FROM public.v13_production_account ORDER BY id LIMIT 2")).rows;
  const diagnostic:string[]=[];
 const key=await generateKeyPair("ES256"),keys=createLocalJWKSet({keys:[await exportJWK(key.publicKey)]});
 const supabaseUrl="https://fixture.invalid";
 const token=(owner:string,session:string,aal="aal2",expiry=180)=>new SignJWT({aal,role:"authenticated",session_id:session})
  .setProtectedHeader({alg:"ES256"}).setSubject(owner).setAudience("authenticated").setIssuer(supabaseUrl+"/auth/v1")
  .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+expiry).sign(key.privateKey);
 const app=express();app.use(express.json());
 const auth=createStrataAccess({verifyToken:v=>verifySupabaseAccessToken(v,{keys,supabaseUrl}),
   roleOf:async subject=>(await apiPool.query("SELECT role FROM public.profiles WHERE id=$1",[subject])).rows[0]?.role??null});

  app.use("/api/strata/me",createUserExecutionRouter(auth.requireUser,port));
   const lease=async(id:string)=>(await first.query("SELECT * FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[id])).rows[0];
  const record=(e:unknown)=>diagnostic.push(e instanceof Error&&/^[a-zA-Z_ .":()$0-9-]{1,100}$/.test(e.message)?e.message:"offline_failure");
  // Exercise the same managed transaction functions and real worker claims.
  // Only cash, synthetic readiness and scheduling are inert stand-ins.
  const simulated={...port,reconcileCash:async()=>({ok:true,reason:"offline_cash"}),
   control:async(owner:string,action:string)=>{
    const f=ownerArmFence();
    if(!f?.maintenance||action!=="START"||f.ownerId!==owner)throw Error("unexpected_action");
    const claim=f.accountId==="fixture-0"?championClaim:warrenClaim;
    const w=await lease(f.accountId),holder="synthetic-"+randomUUID();
    const input={ownerUserId:owner,executionAccountId:f.accountId,holderId:holder,fingerprint:w.credential_fingerprint,
      financialAccountId:w.financial_account_id,providerConnectionId:w.provider_connection_id,vaultSecretId:w.vault_secret_id,
      now:new Date().toISOString(),staleBefore:new Date(Date.now()-60000).toISOString()};
    const old=await claim(worker,input);
    assert.equal(old.ok,false);
    const admitted=await claim(first,input);
    if(!admitted.ok)throw Error(admitted.reason);
    return {ok:true,reason:"offline_claim_only",workerStarted:false};
   }} as unknown as UserScopePort;
  app.use("/claim",createUserExecutionRouter(auth.requireUser,simulated));
 app.post("/synthetic-ready",auth.requireUser,async(req,res)=>{
  try{
   const owner=res.locals.strata.subject;
   const parsed=parseOwnerArmBody(req.body);if(!parsed)throw Error("missing_confirmation");
   const scope=await readOwnerArmScope(owner);
   if(scope.scopeDigest!==parsed.scopeDigest)throw Error("changed_review");
   const f=await beginOwnerArm({owner,account:scope.accountId,requestId:parsed.requestId,scopeDigest:scope.scopeDigest,
     sha:scope.releaseSha,expectedEpoch:scope.controlEpoch,maintenance:scope.maintenance},first);
   if(!f)throw Error("duplicate");
   await withOwnerArmFence(f,async()=>{
    await armTransaction(first,async tx=>{
     await assertOwnerArmFence(tx,owner);
     await tx.query("UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1 WHERE execution_account_id=$1 AND state='released' AND NOT arm_requested",[f.accountId]);
     await tx.query("UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false,revision=revision+1 WHERE id=$1 AND owner_user_id=$2",[f.accountId,owner]);
    });
    await finishOwnerArm(f,{policyHash:scope.policyHash,feeDigest:scope.feeDigest,stakeCents:scope.stakeCents,fingerprint:scope.fingerprint},first);
   });
   res.json(await readCurrentOwnerArm(owner,first));
  }catch(e){record(e);res.status(409).json({refused:true});}
 });
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 tt.after(()=>{server.closeAllConnections();server.close();});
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

  for(const row of accounts){
   const a={...row,session:randomUUID()};
   const review=await reviewed(a);
   assert.equal((await call(a,api+"arm",review,"aal1")).status,401);
   const blocked=await call(a,api+"arm",review);
   assert.equal(blocked.status,409);assert.equal(blocked.reason,"owner_arm_platform_trading_disabled");
   assert.equal((await good(a,api+"arm",review)).state,"BLOCKED");
   assert.equal((await good(a,api+"arm/current")).ready,false);
  }
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_generation_run_v2 WHERE generation=4 AND claimed_at IS NULL")).rows[0].n,2);
  for (const row of accounts)await tt.test(row.account==="fixture-0"?"Champion claim once then STOP":"Warren claim once then STOP",async()=>{
    const a={...row,session:randomUUID()};
    const next=await reviewed(a);
    assert.equal((await good(a,"synthetic-ready",next)).state,"READY");
    const request={requestId:next.requestId,confirmation:OWNER_START_CONFIRM};
    const responses=await Promise.all([call(a,"claim/start-prepared",request),call(a,"claim/start-prepared",request)]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409],diagnostic.at(-1)??responses.map(r=>r.reason).join(","));
    assert.equal((await good(a,api+"arm/current")).state,"STARTED");
    assert.equal((await lease(a.account)).state,"owned");
    await assert.rejects(phase(window2,two,"PIN"),/maintenance_unresolved/);
    await good(a,api+"control",{action:"STOP"});
    assert.equal((await lease(a.account)).state,"released");
    assert.equal((await call(a,"claim/start-prepared",request)).status,409);
  });
 });
 await plan(window2,two);
 await phase(window2,two,"PIN");
 await assert.rejects(first.query(current,[one.target,one.targetTree]),fail);
 const r2=await collect(two);
 assert.equal((await op.query(disable,[window2,two.bridge,two.target,5,r2.observationId])).rows[0].generation,"6");
 await phase(window2,two,"RELEASE");await phase(window2,two,"CLOSED");
 await t.test("previous principal blocked even before retirement, no automatic reuse",async()=>{
  await assert.rejects(first.query(activate),fail);
  await assert.rejects(op.query(enroll,args(window2,two)),fail);
  await assert.rejects(op.query(revoke,[window2,4]),fail);
 });
 await op.query(revoke,[window1,4]);
 await assert.rejects(first.query(current,[one.target,one.targetTree]),fail);
 assert.equal((await op.query(enroll,args(window2,two))).rows[0].generation,"8");
 await check(second,two,8,window2);
 await assert.rejects(check(first,one,4,window1),/permission denied/);
 await t.test("append-only second handoff remains stopped with historical decisions intact",async()=>{
  await assert.rejects(op.query("DELETE FROM private.strata_disable_receipt_v1"),/immutable/);
  await assert.rejects(second.query(activate),fail);
  assert.deepEqual(await accounting(),original);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_disable_receipt_v1")).rows[0].n,2);
 });
});
