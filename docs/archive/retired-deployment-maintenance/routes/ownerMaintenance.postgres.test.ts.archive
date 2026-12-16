import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID} from "node:crypto";
import {once} from "node:events";
import type {AddressInfo} from "node:net";
import express from "express";
import pg from "pg";
import {generateKeyPair,exportJWK,createLocalJWKSet,SignJWT} from "jose";
import {pool} from "@workspace/db";
import {createStrataAccess,verifySupabaseAccessToken} from "../lib/strata/supabaseAuth";
import {readOwnerArmOutcome} from "../lib/strata/ownerArmStore";
import {cancelOwnerArmInTransaction} from "../lib/strata/ownerArmContext";
import {dedicatedSignerFingerprint} from "../lib/strata/commissioning";
import {createMaintenanceService,maintenanceWindow} from "../lib/strata/ownerMaintenance";
import type {Window} from "../lib/strata/ownerMaintenanceScope";
import {createOwnerMaintenanceRouter} from "./ownerMaintenance";

test("maintenance owner decisions under PostgreSQL 17",async t=>{
 const env=process.env,url=env.DATABASE_URL!;
 assert.match(url,/^postgresql:\/\/maintenance_fixture@127\.0\.0\.1:\d+\/v13_disposable_maintenance_\d+$/);
 assert.equal(env.NODE_ENV,"test");
 assert.equal(env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 for(const k of ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"])
  assert.equal(env[k],"false");
 assert.throws(maintenanceWindow,/maintenance_window_closed/);
 const admin=new pg.Pool({connectionString:url.replace("maintenance_fixture@","v13_test@")});
 t.after(async()=>{await Promise.all([admin.end(),pool.end()]);});
 assert.equal((await pool.query("SELECT current_user||'/'||session_user AS who")).rows[0].who,"maintenance_fixture/maintenance_fixture");
 const rows=async(sql:string,params:unknown[]=[])=>(await admin.query(sql,params)).rows;
 const owners=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
 const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"}});
 const key=(i:number)=>({keyId:"synthetic-"+i,privateKey});
 for(const [i,owner] of owners.entries()){
  const k=key(i),fingerprint=dedicatedSignerFingerprint(k.keyId,k.privateKey);
  const id="fixture-"+i,fin=randomUUID(),provider=randomUUID();
  await rows("INSERT INTO private.strata_runtime_auth_user_v1 VALUES ($1,now(),NULL)",[owner]);
  await rows("INSERT INTO public.financial_accounts VALUES ($1,$2,'kalshi')",[fin,owner]);
  await rows("INSERT INTO private.provider_connections VALUES ($1,$2,gen_random_uuid())",[provider,fin]);
  await rows(`INSERT INTO private.kalshi_connection_credentials SELECT gen_random_uuid(),$1,$2,$3,
       CASE WHEN role='restricted_execution' THEN $4 ELSE repeat(md5(role),2) END,
       role,NULL,now(),'credential_verified',gen_random_uuid()
       FROM unnest(ARRAY['verification','provisioning','account_setup_execution','restricted_execution']) role`,[owner,fin,provider,fingerprint]);
  await rows(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,key_fingerprint,policy_id,execution_enabled,kill_switch)
    VALUES ($1,$2,$3,$4,$1,$5,$6)`,[id,owner,fin,fingerprint,i!==3,i===3]);
  await rows(`INSERT INTO public.v13_live_money_policy(id,execution_account_id,state,created_by,approved_by,policy_hash,fee_policy_version)
   VALUES ($1,$1,'APPROVED',$2,$2,repeat('a',64),'original')`,[id,owner]);
  await rows("INSERT INTO public.strata_configured_stake(execution_account_id) VALUES ($1)",[id]);
  await rows(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,
    provider_connection_id,credential_fingerprint,vault_secret_id)
   SELECT $1,owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,vault_secret_id
    FROM private.kalshi_connection_credentials WHERE role='restricted_execution' AND owner_user_id=$2`,[id,owner]);
  await rows("INSERT INTO private.retained_audit(owner_user_id,approved) VALUES ($1,true)",[owner]);
 }
 const pristine=()=>rows(`SELECT to_jsonb(a)-'revision'-'owner_control_epoch'-'execution_enabled'-'kill_switch' AS account,
   to_jsonb(w) AS lease,to_jsonb(p) AS policy,to_jsonb(r) AS approval FROM public.v13_production_account a
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
   JOIN public.v13_live_money_policy p ON p.id=a.policy_id JOIN private.retained_audit r ON r.owner_user_id=a.owner_user_id ORDER BY a.id`);
 const before=await pristine();
 const account=(i:number)=>rows("SELECT * FROM public.v13_production_account WHERE id=$1",["fixture-"+i]).then(a=>a[0]);
 const control=await account(3);
 const log=()=>rows("SELECT * FROM private.strata_owner_maintenance_v1 ORDER BY recorded_at");
 const signer=await generateKeyPair("ES256");
 const keys=createLocalJWKSet({keys:[await exportJWK(signer.publicKey)]});
 const supabaseUrl="https://invalid.example";
 const access=createStrataAccess({verifyToken:token=>verifySupabaseAccessToken(token,{keys,supabaseUrl}),roleOf:async()=>"STANDARD"});
 const sessions=owners.map(()=>randomUUID());
 const token=async(i:number,aal="aal2",exp=1800,sid=sessions[i])=>new SignJWT({aal,session_id:sid,role:"authenticated"})
  .setProtectedHeader({alg:"ES256"}).setIssuer(supabaseUrl+"/auth/v1").setAudience("authenticated").setSubject(owners[i]!)
  .setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+exp).sign(signer.privateKey);
 const tokens=await Promise.all(owners.map((_,i)=>token(i)));
 let w:Window={build:"1".repeat(40),target:"2".repeat(40),action:"PIN"};
 let scheduled=false,reads=0,materialWrong=false,mode="",onRead:()=>Promise<void>=async()=>{};
 const latch=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {resolve,promise};};
 let afterInsert:()=>Promise<void>=async()=>{};
 const service=()=>createMaintenanceService({db:pool,window:()=>({...w}),scheduled:async()=>{
  if(mode==="late"){await afterInsert();}
  return scheduled;
 },reader:{
  material:async(_db,r)=>key(materialWrong?3:owners.findIndex(id=>id===r.owner_id)),
  read:async(_credentials,at)=>{
   reads++;await onRead();
   if(mode==="missing")throw Error("synthetic signed history unavailable");
   return {ok:true as const,observedAtMs:at-(mode==="stale"?5100:0),historicalCoverageComplete:mode!=="partial",
    cashMicros:mode==="cash"?"45000001":"45000000",orders:[],positions:mode==="position"?[{}]:[],fills:mode==="fill"?[{}]:[],settlements:[]};
  }
 }});
 let router=createOwnerMaintenanceRouter(access.requireUser,service());
 const app=express();app.use(express.json());
 app.use("/api/strata/me/maintenance",(req,res,next)=>router(req,res,next));
 const http=app.listen(0,"127.0.0.1");await once(http,"listening");
 t.after(()=>{http.close();});
 async function post(i:number,path:string,body:unknown,auth=tokens[i]){
  const response=await fetch("http://127.0.0.1:"+(http.address() as AddressInfo).port+"/api/strata/me/maintenance/"+path,
   {method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+auth},body:JSON.stringify(body)});
  assert.match(response.headers.get("cache-control")??"",/no-store/);
  const result=await response.json() as Record<string,any>;
  assert.equal(result.tradingAuthorized??false,false);
  return {status:response.status,...result} as Record<string,any>;
 }
 const preview=(i=0)=>post(i,"preview",{action:w.action});
 const decide=(i:number,p:Record<string,any>,auth=tokens[i])=>post(i,"confirm",{challenge:p.challenge,confirmation:p.confirmation},auth);
 const ok=async(i=0)=>{
  const p=await preview(i);
  assert.equal(p.status,200,JSON.stringify(p));assert.equal(p.account,"fixture-"+i);
  assert.equal(p.executionEnabledAfter,false);return p;
 };
 const refused=(r:Record<string,any>)=>assert.ok([400,401,409].includes(r.status),JSON.stringify(r));
 const allowed=(r:Record<string,any>)=>{assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.recorded,true);return r;};

 const windowId=randomUUID();
 const freeze="SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)";
 const phase=(name:string)=>rows(freeze,[windowId,name,"1".repeat(40),"2".repeat(40)]);
 await t.test("default closed, worker cannot establish a technical window",async()=>{
  refused(await preview());await assert.rejects(pool.query(freeze,[windowId,"PIN",w.build,w.target]),/permission denied/);
  await assert.rejects(phase("RELEASE"),/maintenance_window_changed/);
 });
 await t.test("window status is lock-only to the ordinary worker",async()=>{
  await assert.rejects(pool.query("UPDATE private.strata_maintenance_serial_v1 SET singleton=true"),/row-level security/);
  await assert.rejects(pool.query("UPDATE private.strata_maintenance_serial_v1 SET generation=1"),/permission denied/);
  await assert.rejects(pool.query("DELETE FROM private.strata_maintenance_window_v1"),/permission denied/);
 });
 await t.test("expired READY stays blocking until that subject interrupts it, with history retained",async()=>{
  const id=randomUUID();
  await rows(`INSERT INTO private.strata_owner_arm_attempt(request_id,execution_account_id,owner_user_id,control_epoch,
   state,expires_at) VALUES ($1,'fixture-1',$2,11,'READY',now()-interval '1 hour')`,[id,owners[1]]);
  const outcome=async()=>(await readOwnerArmOutcome(owners[1]!,id,pool) as {state:string}).state;
  assert.equal(await outcome(),"EXPIRED");await assert.rejects(phase("PIN"),/maintenance_unresolved/);
  assert.equal((await readOwnerArmOutcome(owners[0]!,id,pool)).ok,false);
  await cancelOwnerArmInTransaction(pool,owners[1]!);
  assert.equal(await outcome(),"INTERRUPTED");
  assert.equal((await account(1)).execution_enabled,true);
  assert.equal((await rows("SELECT state FROM private.strata_owner_arm_attempt"))[0].state,"READY");
  await rows("UPDATE private.kalshi_account_worker_lease SET state='owned' WHERE execution_account_id='fixture-1'");
  await assert.rejects(phase("PIN"),/maintenance_unresolved/);
  await rows("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=true WHERE execution_account_id='fixture-1'");
  await assert.rejects(phase("PIN"),/maintenance_unresolved/);
  await rows("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='fixture-1'");
  const stale=await pool.connect();
  try{
   await stale.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
   await stale.query("SELECT txid_current_snapshot()");
   await phase("PIN");
   await assert.rejects(stale.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='fixture-1'"),
     (e:unknown)=>(e as {code?:unknown}).code==="40001");
  }finally{await stale.query("ROLLBACK");stale.release();}
  await ok(1);
  await assert.rejects(pool.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='fixture-1'"),/owner_maintenance_pinned/);
 });
 await t.test("only authenticated AAL2, same subject, session, action and unaltered challenge",async()=>{
  for(const a of [await token(0,"aal1"),await token(0,"aal2",-20),"invalid"])refused(await post(0,"preview",{action:"PIN"},a));
  refused(await post(0,"preview",{action:"PIN",owner:owners[1]}));
  refused(await post(0,"preview",{action:"RELEASE"}));
  const p=await ok();
  refused(await decide(1,p));
  refused(await decide(0,p,await token(0,"aal2",120,randomUUID())));
  refused(await decide(0,{...p,confirmation:""}));
  refused(await decide(0,{...p,challenge:{...p.challenge,decision:"0".repeat(64)}}));
  refused(await decide(0,{...p,challenge:{...p.challenge,deadline:Date.now()-1}}));
  assert.equal(reads,0);assert.equal((await log()).length,0);
 });
 for(const cause of ["missing","partial","cash","position","fill","stale","wrong signer"]){
  await t.test("signed safety rejects "+cause,async()=>{
   mode=cause;materialWrong=cause==="wrong signer";
   const p=await ok();
   const r=await decide(0,p);assert.equal(r.reason,"maintenance_fresh_signed_flat_required",JSON.stringify(r));
   mode="";materialWrong=false;assert.equal((await log()).length,0);
  });
 }

 // Schedule independent transactions at the actual signed read boundary.
 // None can borrow the earlier preview after the account or control changed.
 const mutate=async(sql:string)=>{await rows(sql);};
 const lease="private.kalshi_account_worker_lease",a="public.v13_production_account";
 const x=" WHERE execution_account_id='fixture-0'",y=" WHERE id='fixture-0'";
 const cset="UPDATE private.kalshi_connection_credentials SET ",keyFilter=" WHERE role='verification' AND owner_user_id=(SELECT owner_user_id FROM "+a+y+")";
 const cases=[
  ["pending shard allocation","INSERT INTO private.kalshi_owner_shard_allocations VALUES ('fixture-0','attempted')","DELETE FROM private.kalshi_owner_shard_allocations"],
  ["lease credential change","UPDATE "+lease+" SET credential_fingerprint=repeat('3',64)"+x,
    "UPDATE "+lease+" SET credential_fingerprint=(SELECT key_fingerprint FROM "+a+y+")"+x],
  ["ambiguous transfer","INSERT INTO private.kalshi_owner_pilot_transfers VALUES ('fixture-0','attempted')","DELETE FROM private.kalshi_owner_pilot_transfers"],
  ["orphan booking","INSERT INTO private.strata_economic_settlement_receipt(request_id,execution_account_id) VALUES(gen_random_uuid(),'fixture-0')","DELETE FROM private.strata_economic_settlement_receipt"],
  ["orphan discharge","INSERT INTO private.strata_economic_exit_discharge VALUES ('fixture-0',gen_random_uuid(),'bad')","DELETE FROM private.strata_economic_exit_discharge"],
  ["killed","UPDATE "+lease+" SET state='killed',account_kill=true"+x,"UPDATE "+lease+" SET state='released',account_kill=false"+x],
  ["balance mismatch","UPDATE "+a+" SET cash_micros=1"+y,"UPDATE "+a+" SET cash_micros=45000000"+y],
  ["reserve","UPDATE "+a+" SET reserved_micros=1"+y,"UPDATE "+a+" SET reserved_micros=0"+y],
  ["fee change","UPDATE "+a+" SET fee_artifact_digest=repeat('d',64)"+y,"UPDATE "+a+" SET fee_artifact_digest=repeat('c',64)"+y],
  ["policy change","UPDATE public.v13_live_money_policy SET policy_hash=repeat('d',64)"+x,
    "UPDATE public.v13_live_money_policy SET policy_hash=repeat('a',64)"+x],
  ["credential revocation",cset+"revoked_at=now()"+keyFilter,cset+"revoked_at=null"+keyFilter],
  ["verified key ABA",cset+"verified_at=now()"+keyFilter,"SELECT 1"],
  ["withdrawal","INSERT INTO private.strata_manual_profit_withdrawals VALUES ('fixture-0','pending')","DELETE FROM private.strata_manual_profit_withdrawals"],
  ["topup","INSERT INTO private.kalshi_owner_topups VALUES ('fixture-0','active')","DELETE FROM private.kalshi_owner_topups"],
  ["held maintenance","INSERT INTO private.strata_auto_withdrawal_maintenance VALUES ('fixture-0','pending')","DELETE FROM private.strata_auto_withdrawal_maintenance"],
  ["basis","INSERT INTO public.v13_production_position VALUES ('fixture-0',0,1)","DELETE FROM public.v13_production_position"],
  ["new fill","INSERT INTO public.v13_production_position VALUES ('fixture-0',700,700000)","DELETE FROM public.v13_production_position"],
  ["unsettled entry","INSERT INTO public.v13_production_intent VALUES ('a','fixture-0','e','ENTRY','UNKNOWN',false,0)","DELETE FROM public.v13_production_intent"],
  ["ambiguous exit","INSERT INTO public.v13_production_intent VALUES ('b','fixture-0','c','EXIT','DISPATCHED',false,0)","DELETE FROM public.v13_production_intent"],
  ["uncertain marker","INSERT INTO private.strata_emergency_exit_reservations VALUES ('fixture-0','UNKNOWN','c')","DELETE FROM private.strata_emergency_exit_reservations"],
  ["control ABA","UPDATE "+lease+" SET state='killed',account_kill=true"+x+"; UPDATE "+lease+" SET state='released',account_kill=false"+x,"SELECT 1"],
 ] as const;
 for(const [name,sql,cleanup] of cases)await t.test("in-flight "+name+" invalidates decision",async()=>{
  const p=await ok();let changed=false;
  onRead=async()=>{await mutate(sql);changed=true;};
  const r=await decide(0,p);
  onRead=async()=>{};await mutate(cleanup);
  assert.ok(changed);refused(r);
  assert.equal((await log()).length,0);assert.equal((await account(0)).execution_enabled,true);
 });
 await t.test("competing STOP wins while reader waits, no network under account locks",async()=>{
  const p=await ok();
  const ready=latch(),resume=latch();
  onRead=async()=>{ready.resolve();await resume.promise;};
  const pending=decide(0,p);await Promise.race([ready.promise,pending.then(()=>assert.fail("reader not reached"))]);
  await cancelOwnerArmInTransaction(pool,owners[0]!);
  resume.resolve();refused(await pending);onRead=async()=>{};
  assert.equal((await account(0)).owner_control_epoch,"12");
  assert.equal((await log()).length,0);
 });
 await t.test("release change, scheduling and process loss fail closed",async()=>{
  const p=await ok(),saved=w;onRead=async()=>{w={...w,target:"3".repeat(40)};};
  refused(await decide(0,p));w=saved;onRead=async()=>{};
  scheduled=true;refused(await preview());refused(await decide(0,p));scheduled=false;
  router=createOwnerMaintenanceRouter(access.requireUser,service());refused(await decide(0,p));
  assert.equal((await log()).length,0);
 });
 await t.test("competing ARM and lease acquisition refused while owner proves flat",async()=>{
  const p=await ok();
  let refusedWrites=0;
  onRead=async()=>{
   for(const sql of ["UPDATE "+lease+" SET state='owned'"+x,"UPDATE "+lease+" SET arm_requested=true"+x,
     "INSERT INTO public.v13_production_intent VALUES ('a','fixture-0','e','ENTRY','PREPARED',false,0)"]){
    await assert.rejects(pool.query(sql),/owner_maintenance_pinned/);refusedWrites++;
   }
   scheduled=true;
  };
  const r=await decide(0,p);onRead=async()=>{};scheduled=false;
  assert.equal(refusedWrites,3);refused(r);assert.equal((await log()).length,0);
 });
 await t.test("session expiry after SQL insert rolls back both sides",async()=>{
  const auth=await token(0,"aal2",2);
  const p=await post(0,"preview",{action:"PIN"},auth);
  const old=await account(0);let step=0;
  mode="late";afterInsert=async()=>{if(++step===3)await new Promise(r=>setTimeout(r,2050));};
  const r=await decide(0,p,auth);mode="";afterInsert=async()=>{};
  assert.equal(step,3);assert.equal(r.reason,"maintenance_decision_expired",JSON.stringify(r));
  assert.deepEqual(await account(0),old);assert.equal((await log()).length,0);
 });
 await t.test("fault after SQL insert rolls back log, epoch and settings",async()=>{
  const p=await ok(),old=await account(0);
  let step=0;mode="late";afterInsert=async()=>{if(++step===3)scheduled=true;};
  const r=await decide(0,p);scheduled=false;mode="";afterInsert=async()=>{};
  assert.equal(r.reason,"maintenance_worker_active",JSON.stringify(r));assert.equal(step,3);
  assert.deepEqual(await account(0),old);assert.equal((await log()).length,0);
 });
 await t.test("single decision under duplicate POST, outcome after restart and cross-owner isolation",async()=>{
  const p=await ok();const first=await Promise.all([decide(0,p),decide(0,p)]);
  assert.ok(first.some(r=>r.recorded===true),JSON.stringify(first));
  assert.equal((await log()).length,1);
  router=createOwnerMaintenanceRouter(access.requireUser,service());
  const id={requestId:p.challenge.requestId};
  allowed(await post(0,"outcome",id));assert.equal((await post(1,"outcome",id)).recorded,false);
  allowed(await decide(0,p));refused(await decide(1,p));
  refused(await decide(0,{...p,challenge:{...p.challenge,decision:"a".repeat(64)}}));
  assert.equal((await account(0)).revision,"8");assert.equal((await account(0)).owner_control_epoch,"13");
  assert.equal((await account(1)).execution_enabled,true);assert.equal((await account(2)).execution_enabled,true);
  assert.equal((await log()).length,1);
 });
 await t.test("legacy writes remain fenced, safety controls remain possible, no audit edits",async()=>{
  for(const sql of ["UPDATE "+a+" SET execution_enabled=true,kill_switch=false"+y,
     "UPDATE "+lease+" SET arm_requested=true"+x,"UPDATE "+lease+" SET state='owned'"+x,
     "INSERT INTO private.strata_owner_arm_attempt(request_id,execution_account_id,state) VALUES(gen_random_uuid(),'fixture-0','PREPARING')",
     "INSERT INTO public.v13_production_intent VALUES ('d','fixture-0','e','ENTRY','DISPATCHED',false,0)"]){
    await assert.rejects(pool.query(sql),/owner_maintenance_pinned/);
  }
  await assert.rejects(pool.query("DELETE FROM private.strata_owner_maintenance_v1"),/permission denied/);
  await assert.rejects(pool.query("UPDATE private.strata_owner_maintenance_v1 SET action='RELEASE'"),/permission denied/);
  await cancelOwnerArmInTransaction(pool,owners[0]!);
  await pool.query("UPDATE "+lease+" SET state='released',arm_requested=false"+x);
  assert.equal((await account(0)).owner_control_epoch,"14");
  assert.equal((await account(0)).execution_enabled,false);
 });
 await t.test("independent owners, competing previews and partial drain",async()=>{
  const pending=async()=>(await rows("SELECT id FROM "+a+" WHERE execution_enabled OR NOT kill_switch ORDER BY id")).map(r=>r.id);
  assert.deepEqual(await pending(),["fixture-1","fixture-2"]);
  const [p,q]=await Promise.all([ok(1),ok(1)]);
  const race=await Promise.all([decide(1,p),decide(1,q)]);
  assert.equal(race.filter(r=>r.recorded).length,1,JSON.stringify(race));assert.deepEqual(await pending(),["fixture-2"]);
  assert.equal((await log()).length,2);
  const v=await ok(2);allowed(await decide(2,v));assert.deepEqual(await pending(),[]);
  assert.equal((await log()).length,3);
  assert.deepEqual(await pristine(),before);assert.deepEqual(await account(3),control);
 });
 await t.test("owner release requires original target, own decision and new evidence, never resumes",async()=>{
  await phase("RELEASE");await assert.rejects(phase("CLOSED"),/maintenance_unresolved/);
  w={...w,action:"RELEASE",build:"3".repeat(40)};
  refused(await preview());w={...w,build:w.target};
  const p=await ok();refused(await decide(1,p));mode="cash";refused(await decide(0,p));mode="";
  const r=allowed(await decide(0,p));assert.equal(r.action,"RELEASE");assert.equal(r.automaticResume,false);
  allowed(await decide(0,p));refused(await preview());
  const a0=await account(0);assert.equal(a0.execution_enabled,false);assert.equal(a0.kill_switch,true);
  assert.equal(a0.revision,"9");
  const logRows=await log();assert.equal(logRows.length,4);assert.equal(logRows[3].prior_pin,logRows[0].request_id);
  assert.ok(logRows.every(r=>r.trading_authorized===false));
  assert.deepEqual(await pristine(),before);assert.deepEqual(await account(3),control);
  assert.equal((await rows("SELECT count(*)::int AS n FROM public.v13_production_intent"))[0].n,0);
  assert.equal((await rows("SELECT state FROM private.strata_owner_arm_attempt"))[0].state,"READY");
 });
 await t.test("close requires all pins, release never enables and late previews stay invalid",async()=>{
  const old=await ok(1);
  await assert.rejects(phase("CLOSED"),/maintenance_unresolved/);
  for(const i of [1,2])allowed(await decide(i,await ok(i)));
  await phase("CLOSED");refused(await decide(1,old));refused(await preview());
  assert.deepEqual(await pristine(),before);
  assert.deepEqual(await account(3),control);
  assert.equal((await rows("SELECT count(*)::int AS n FROM "+a+" WHERE execution_enabled OR NOT kill_switch"))[0].n,0);
  assert.equal((await log()).length,6);
 });
});
