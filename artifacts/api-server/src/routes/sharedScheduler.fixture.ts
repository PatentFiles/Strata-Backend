// Imported only by --managed-scheduler in the loopback PG17 harness.
// The production scheduler receives no fixture port, signer or identity.
import type {TestContext} from "node:test";
import assert from "node:assert/strict";
import {constants,createHash,createHmac,generateKeyPairSync,pbkdf2Sync,randomBytes,randomUUID,sign,verify} from "node:crypto";
import {setDefaultResultOrder} from "node:dns";
import {join,dirname} from "node:path";
import fs from "node:fs/promises";
import {setTimeout as sleep} from "node:timers/promises";
import {Client,type Pool} from "pg";
import {pool,poolConfig} from "@workspace/db";
import {canonical} from "../lib/v13-production/types";
import {sharedDrainOnly,sharedDrainBoot} from "../lib/strata/sharedMaintenanceMode";
import {startSharedDrainScheduler} from "../lib/strata/sharedMaintenanceScheduler";
import {personalTradingSession,personalTradingControls} from "../lib/strata/sharedPersonalTradingControls";
import {prepareOwnerArm,startPreparedOwner} from "../lib/strata/ownerArmPreparation";

const fingerprint=(data:Buffer)=>createHash("sha256").update(data).digest();
function disposableVerifier(password:string){
 const salt=randomBytes(16),salted=pbkdf2Sync(password,salt,4096,32,"sha256");
 const hmac=(s:string)=>createHmac("sha256",salted).update(s).digest();
 return "SCRAM-SHA-256$4096:"+salt.toString("base64")+"$"+fingerprint(hmac("Client Key")).toString("base64")+
   ":"+hmac("Server Key").toString("base64");
}
type Deployment={bridge:string;target:string;bridgeTree:string;targetTree:string};
export async function verifyScheduler(t:TestContext,op:Pool,worker:Pool,db:URL,pair:Deployment,
 install:(s:string)=>Promise<void>,publicKey:string){
 const env=process.env;
 assert.equal(env.NODE_ENV,"test");assert.ok(sharedDrainOnly&&sharedDrainBoot);
 assert.equal(env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 assert.equal(env.STRATA_SCHEDULER_DISPOSABLE_ONLY,"true");
 assert.equal(env.DATABASE_URL,db.href);assert.equal(db.hostname,"127.0.0.1");
 const root=env.STRATA_DISPOSABLE_SCHEDULER_DIR!;
 assert.equal(root,dirname(process.argv[1]!));assert.ok(root.includes("v13-disposable-"));
 assert.equal((await op.query(`SELECT 1 WHERE current_database()='postgres' AND session_user='postgres'
  AND inet_server_port()=$1 AND host(inet_server_addr())='127.0.0.1'
  AND host(inet_client_addr())='127.0.0.1' AND current_setting('server_version_num')::int/10000=17`,[db.port])).rowCount,1);
 assert.equal(pool.totalCount,0);
 const initial={...env};
 t.after(async()=>{await pool.end();for(const k in env)if(!(k in initial))delete env[k];Object.assign(env,initial);});
 const password=randomBytes(24).toString("hex"),windowId=randomUUID();
 const signer=generateKeyPairSync("ed25519"),untrusted=generateKeyPairSync("ed25519");
 const spki=signer.publicKey.export({format:"der",type:"spki"});
 const project=randomUUID(),environment=randomUUID(),service=randomUUID(),deployment=randomUUID(),replica=randomUUID();
 const tuple=[windowId,pair.bridge,pair.target,pair.bridgeTree,pair.targetTree];
 await install("shared-drain-trust");
 const handoff=env.STRATA_DISPOSABLE_HANDOFF;
 const previous=randomUUID(),oldSha="0".repeat(40),previousTarget="4".repeat(40);
 const phase="SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)";
 if(handoff){
  await op.query(phase,[previous,"PIN",oldSha,previousTarget]);
  await install("shared-inventory-inbox");
  await install("shared-observer-guard");
  await install("shared-pin-continuation");
  env.STRATA_SHARED_INVENTORY_TRANSPORT="postgres";
 }

 await op.query("ALTER ROLE strata_maintenance_observer LOGIN PASSWORD '"+disposableVerifier(password)+"'");
 await op.query("INSERT INTO private.strata_drain_plan_v1 (window_id,bridge_sha,target_sha,bridge_tree,target_tree) VALUES ($1,$2,$3,$4,$5)",tuple);
 if(!handoff)await op.query("SELECT private.strata_maintenance_phase_v1($1,'PIN',$2,$3)",tuple.slice(0,3));
 const pin="INSERT INTO private.strata_drain_trust_v1 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)";
 const args=[...tuple,project,environment,service,fingerprint(spki).toString("hex")];
 await assert.rejects(worker.query(pin,args),/permission denied/);
 setDefaultResultOrder("ipv4first");
 const dbUrl="postgresql://maintenance_fixture@localhost:"+db.port+"/postgres?sslmode=verify-full";
 const observer="postgresql://strata_maintenance_observer:"+password+"@localhost:"+db.port+"/postgres?sslmode=verify-full";
 Object.assign(env,{NODE_ENV:"production",DATABASE_URL:dbUrl,RAILWAY_PROJECT_ID:project,
   RAILWAY_ENVIRONMENT_ID:environment,RAILWAY_SERVICE_ID:service,RAILWAY_DEPLOYMENT_ID:deployment,
   RAILWAY_REPLICA_ID:replica,RAILWAY_GIT_REPO_OWNER:"PatentFiles",RAILWAY_GIT_REPO_NAME:"Strata-Backend",
   RAILWAY_GIT_BRANCH:"main",RAILWAY_GIT_COMMIT_SHA:pair.bridge,
   STRATA_OWNER_MAINTENANCE_SHA:pair.bridge,STRATA_OWNER_MAINTENANCE_TARGET_SHA:pair.target,
   STRATA_OWNER_MAINTENANCE_PHASE:"PIN",STRATA_SHARED_TARGET_TREE:pair.targetTree,
   STRATA_PUBLIC_SELF_SERVICE_ENABLED:"true",STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA:pair.bridge,
   STRATA_SHARED_INVENTORY_PUBLIC_KEY:spki.toString("base64")});
 Object.assign(pool.options,poolConfig(dbUrl));
 assert.equal((await pool.query("SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl AND session_user='maintenance_fixture'")).rowCount,1);
 await t.test("cold boot requires its exact artifact, restricted auth, TLS, observer and orders disabled",()=>{
  for(const [name,value] of [["RAILWAY_GIT_COMMIT_SHA",pair.target],["RAILWAY_GIT_BRANCH","unreviewed"],
   ["STRATA_RESTRICTED_RUNTIME_AUTH","false"],["STRATA_SHARED_TARGET_TREE",""],["STRATA_SHARED_INVENTORY_PUBLIC_KEY",""],
   ["LIVE_EXECUTION_ENABLED",""],["V13_PRODUCTION_EXECUTION_ENABLED",""],["FORWARD_TEST_PRODUCTION_WORKER_ENABLED",""]] as const){
    const old=env[name];env[name]=value;assert.throws(()=>startSharedDrainScheduler(),/drain_|maintenance_/);env[name]=old;
  }
  assert.throws(()=>startSharedDrainScheduler(),/observer_config_refused/);
  for(const bad of [observer.replace("strata_maintenance_observer","postgres"),observer.replace("verify-full","disable"),
       observer+"&options=forbidden",observer.replace("localhost","127.0.0.1")]){
   env.STRATA_SHARED_OBSERVER_DATABASE_URL=bad;assert.throws(()=>startSharedDrainScheduler(),/observer_config_refused/);
  }
  env.STRATA_SHARED_OBSERVER_DATABASE_URL=observer;
 });
 const owner=randomUUID(),controls=personalTradingControls;
 await t.test("cold admission latch covers the real session, owner and legacy controls without quiescing",async()=>{
  for(const action of ["ARM","START"] as const){
   assert.equal((await personalTradingSession.start({userId:owner,accountId:"fixture-0",action})).reason,"shared_drain_only");
   assert.equal((await controls.control(owner,action)).reason,"shared_drain_only");
  }
  assert.equal((await prepareOwnerArm(owner,{},controls)).reason,"shared_drain_only");
  assert.equal((await startPreparedOwner(owner,{},controls)).reason,"shared_drain_only");
  assert.equal((await personalTradingSession.stop({userId:owner,accountId:"fixture-0"})).workerStopped,true);
 });
 // Relocate only the root-owned input filename. Read and stat use real file handles.
 const path=join(root,"inventory.json"),open=fs.open.bind(fs);
 t.mock.method(fs,"open",(p:Parameters<typeof fs.open>[0],...rest:unknown[])=>
  Reflect.apply(open,fs,[p==="/run/strata/shared-drain-inventory.json"?path:p,...rest]));
 const events:{status:string;stage?:string;boot:string;observationId?:string;executionAuthority:string}[]=[];
 const info=console.info.bind(console);
 t.mock.method(console,"info",(label:string,data:string,...rest:unknown[])=>{
  if(label==="STRATA_SHARED_DRAIN"){
   const event=JSON.parse(data);events.push(event);
   if(event.status==="observation_refused")info("SCHEDULER_REFUSAL_STAGE",event.stage);
  }else info(label,data,...rest);
 });
 let unsigned=0,other=0,missing=false;
 const gets=new Map<string,Set<string>>();
 const paths=new Set(["portfolio/balance","portfolio/fills","historical/fills","portfolio/orders","historical/orders",
   "portfolio/positions","portfolio/settlements"].map(p=>"/trade-api/v2/"+p));
 // Fetch never forwards. All balance-slot reservation, history reads and PSS
 // signing above this boundary run unchanged on the restricted fixture pool.
 const fake:typeof fetch=async(input,init)=>{
  const url=new URL(String(input)),h=new Headers(init?.headers);
  const at=h.get("KALSHI-ACCESS-TIMESTAMP"),id=h.get("KALSHI-ACCESS-KEY")??"";
  if(init?.method!=="GET"||init.redirect!=="manual"||url.origin!=="https://external-api.kalshi.com"||
    !paths.has(url.pathname)||url.searchParams.get("subaccount")!=="1"||url.searchParams.get("exchange_index")!=="2"||
    !/^disposable-[0-3]$/.test(id)){other++;throw Error("unexpected_transport");}
  if(!at||Math.abs(Date.now()-Number(at))>5000||!verify("sha256",Buffer.from(at+"GET"+url.pathname),
     {key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
     Buffer.from(h.get("KALSHI-ACCESS-SIGNATURE")??"","base64"))){unsigned++;throw Error("invalid_get");}
  const seen=gets.get(id)??new Set<string>();
  if(seen.has(url.pathname)){other++;throw Error("duplicate_get");}
  seen.add(url.pathname);gets.set(id,seen);
  const part=url.pathname.split("/").at(-1)!;
  const key=part==="positions"?"market_positions":part;
  const response=part==="balance"?{balance_dollars:"45.000000",subaccount:1,exchange_index:2}:{[key]:[],cursor:""};
  return Response.json(missing&&id==="disposable-3"&&part==="settlements"?{}:response);
 };
 t.mock.method(globalThis,"fetch",fake);
 const eventsAfter=async(n:number)=>{
  const until=Date.now()+7500;
  while(events.length<=n&&Date.now()<until)await sleep(20);
  const event=events[n];assert.ok(event,"scheduler event missing");
  assert.equal(event.boot,sharedDrainBoot);assert.equal(event.executionAuthority,"NONE");
  return event;
 };
 let lastEnvelope="";let upload:((data:string)=>Promise<unknown>)|undefined;
 const newFile=async(extra:Record<string,unknown>={},wrongKey=false)=>{
  const payload={version:"STRATA_DRAIN_INVENTORY_V1",id:randomUUID(),observedAtMs:Date.now(),...pair,
   project,environment,service,deployment,replica,boot:sharedDrainBoot,windowId,generation:handoff?"2":"1",
   activeReplicas:[replica],processes:1,previousReplicasDrained:true,deploymentFrozen:true,...extra};
  const signature=sign(null,Buffer.from(canonical(payload)),wrongKey?untrusted.privateKey:signer.privateKey).toString("base64");
  if(upload){lastEnvelope=JSON.stringify({payload,signature});await upload(lastEnvelope);return payload;}
  await fs.writeFile(path+".next",JSON.stringify({payload,signature}),{mode:0o600});
  await fs.rename(path+".next",path);
  return payload;
 };
 const observations=async()=>Number((await op.query("SELECT count(*) n FROM private.strata_drain_observation_v1")).rows[0].n);
 const scheduler=startSharedDrainScheduler();assert.ok(scheduler);
 let closed=false;const stopScheduler=async()=>{if(!closed){closed=true;await scheduler.close();}};
 t.after(stopScheduler);
 assert.equal((await eventsAfter(0)).status,"awaiting_signed_inventory");
 assert.throws(()=>startSharedDrainScheduler(),/drain_start_refused/);
 assert.equal((await eventsAfter(1)).status,"inventory_unavailable_or_refused");
 if(handoff){
  const {Pool:PgPool}=await import("pg");
  const uploadPass=randomBytes(32).toString("hex");
  assert.equal((await op.query("SELECT rolcanlogin FROM pg_roles WHERE rolname='strata_inventory_uploader'")).rows[0].rolcanlogin,false);
  await op.query("ALTER ROLE strata_inventory_uploader LOGIN PASSWORD '"+disposableVerifier(uploadPass)+"'");
  const send=new PgPool(poolConfig("postgresql://strata_inventory_uploader:"+uploadPass+"@localhost:"+db.port+"/postgres?sslmode=verify-full"));
  t.after(()=>send.end());
  if(handoff==="success"){
   // A retired slot is fixture history only, never an active technical binding.
   // The production constraints and installer's operator gate are unchanged.
   const {execFileSync}=await import("node:child_process");
   const id=randomUUID();
   const plan=execFileSync(process.execPath,["scripts/direct-review-plan.mjs","binding",oldSha,
     fingerprint(Buffer.from("local expired synthetic custody")).toString("hex"),id,
     new Date(Date.now()+3600000).toISOString()],{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
   const fixture=JSON.parse(/\$binding\$(.*?)\$binding\$/.exec(plan)![1]!);
   const seeded=await op.query(`INSERT INTO private.strata_direct_review_custody_v1(
    id,service_binding,account_id,owner_user_id,financial_account_id,provider_connection_id,
    execution_fingerprint,verification_fingerprint,configured_at,valid_until,revoked_at)
    SELECT $1::uuid,$2::jsonb,a.id,a.owner_user_id,a.kalshi_connection_id,w.provider_connection_id,
      a.key_fingerprint,v.key_fingerprint,now()-interval '2 hours',now()-interval '1 hour',now()-interval '1 hour'
    FROM public.v13_production_account a JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
      JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id AND v.role='verification'
    WHERE a.id='fixture-0'`,[id,fixture]);
   assert.equal(seeded.rowCount,1);
   await assert.rejects(install("champion-v2-install"),/drained_baseline_required/);
  }
  const move="SELECT private.strata_continue_pin_v1($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS g";
  const next=[previous,oldSha,previousTarget,1,windowId,pair.target,pair.bridgeTree,pair.targetTree,args[8],pair.bridge];
  const submit="INSERT INTO private.strata_inventory_inbox_v1(document) VALUES ($1)";
  const insert=(data:string)=>send.query(submit,[data]);upload=insert;
  const disable="SELECT private.strata_disable_shared_v1($1,$2,$3,$4,$5) AS generation";
  const total=async()=> (await op.query(`SELECT
    (SELECT count(*)::int FROM private.strata_disable_receipt_v1) receipts,
    (SELECT count(*)::int FROM public.v13_production_account WHERE NOT execution_enabled AND kill_switch) off,
    (SELECT count(*)::int FROM private.strata_owner_maintenance_v1) owners,
    (SELECT count(*)::int FROM private.strata_owner_arm_attempt) arms,
    (SELECT count(*)::int FROM public.v13_production_intent) intents,
    (SELECT count(*)::int FROM private.strata_direct_rounding_authority) approvals,
    (SELECT generation::int FROM private.strata_maintenance_serial_v1) generation,
    (SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) phase`)).rows[0];
  const held={receipts:0,off:0,owners:0,arms:0,intents:0,approvals:0,generation:2,phase:"PIN"};
  const claim="UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='fixture-0'";
  const release=[windowId,"RELEASE",pair.bridge,pair.target];
  await t.test("unused window can only continue under exact immutable trust; rollback and queued claims remain frozen",async()=>{
   await assert.rejects(op.query(move,[...next.slice(0,9),previousTarget]),/continuation_/);
   await assert.rejects(worker.query(move,next),/permission denied/);
   await assert.rejects(op.query(move,next),/continuation_/);
   await op.query(pin,args);
   await assert.rejects(op.query(move,[...next.slice(0,8),"f".repeat(64),pair.bridge]),/continuation_/);
   await assert.rejects(op.query(move,[...next.slice(0,3),2,...next.slice(4)]),/continuation_|shared_/);
   await assert.rejects(op.query(move,[...next.slice(0,7),"c".repeat(40),args[8],pair.bridge]),/continuation_/);
   await assert.rejects(worker.query(claim),/owner_maintenance_pinned/);
   const c=await op.connect();
   try{
    if(handoff==="success"){
     for(const drift of [
      "ALTER TABLE private.strata_disable_receipt_v1 DISABLE TRIGGER commit_boot",
      "ALTER TABLE private.strata_drain_observation_v1 DISABLE TRIGGER require_boot",
      "ALTER TABLE private.strata_disable_receipt_v1 DISABLE TRIGGER require_boot",
      "DROP TRIGGER maintenance_enable ON public.v13_production_account; CREATE TRIGGER maintenance_enable BEFORE UPDATE OF execution_enabled, kill_switch ON public.v13_production_account FOR EACH ROW WHEN (false) EXECUTE FUNCTION private.strata_pin_fence_v1()"
     ]){
      await c.query("BEGIN");await c.query(drift);
      await assert.rejects(c.query(move,next),/continuation_prior_or_plan_changed/);
      await c.query("ROLLBACK");
     }
    }
    await c.query("BEGIN");await c.query(move,next);await c.query("ROLLBACK");
    assert.deepEqual(await total(),{...held,generation:1});
    await c.query("BEGIN");assert.equal(String((await c.query(move,next)).rows[0].g),"2");
    const blocked=assert.rejects(worker.query(claim),/owner_maintenance_pinned/);
    await sleep(25);
    await c.query("COMMIT");await blocked;
   }finally{c.release(true);}
   assert.deepEqual(await total(),held);
   await assert.rejects(op.query(move,next),/continuation_|shared_/);
   await assert.rejects(op.query(phase,release),/continuation_/);
   await assert.rejects(op.query(phase,[previous,"RELEASE",oldSha,previousTarget]),/maintenance_window_changed/);
   await assert.rejects(worker.query(claim),/owner_maintenance_pinned/);
   assert.deepEqual((await op.query("SELECT phase FROM private.strata_maintenance_window_v1 ORDER BY n")).rows,[{phase:"PIN"},{phase:"PIN"}]);
  });
  if(handoff==="relay"||handoff==="relay-uncertain"){
   const {testRelay}=await import(join(process.cwd(),"scripts","inventory-relay.fixture.mjs"));
   const n=events.length;
   const payload=await testRelay(t,{
    scope:{...pair,project,environment,service,deployment,replica,boot:sharedDrainBoot,windowId,generation:"2"},
    signer,canonical,pool:send,operator:op,port:db.port,
    count:async()=>Number((await op.query("SELECT count(*) n FROM private.strata_inventory_inbox_v1")).rows[0].n)
   });
   await t.test("relay through signed scheduler and separate operator under original deadline",async()=>{
    const result=await eventsAfter(n);
    assert.equal(result.status,"observation_committed",result.stage);
    assert.equal(result.observationId,payload.id);
    const observed=Date.now()-payload.observedAtMs;
    assert.equal(gets.size,4);for(const seen of gets.values())assert.deepEqual(seen,paths);
    assert.equal(other,0);assert.equal(unsigned,0);assert.equal(await observations(),1);
    assert.deepEqual(await total(),held);
    const data=[windowId,pair.bridge,pair.target,2,payload.id];
    assert.equal(String((await op.query(disable,data)).rows[0].generation),"3");
    const elapsed=Date.now()-payload.observedAtMs;
    assert.ok(elapsed<5000);
    await assert.rejects(op.query(disable,data),/shared_/);
    await assert.rejects(worker.query(claim),/owner_maintenance_pinned|shared_disable_claim/);
    assert.deepEqual(await total(),{...held,off:4,receipts:1,generation:3});
    info("RELAY_PROOF",JSON.stringify({handoff,syntheticProvider:true,providerDelayMs:1200,observed,elapsed,...await total(),
     verifiedSyntheticGets:28,externalRequests:0,executionAuthority:"NONE"}));
   });
   return;
  }
  await t.test("upload-only login, verified TLS, exact generation and immutable messages; forged signature reaches no account",async()=>{
   assert.equal((await send.query("SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()")).rows[0].ssl,true);
   for(const q of ["SELECT * FROM private.strata_drain_observation_v1","SELECT * FROM private.strata_inventory_inbox_v1",
    "SELECT * FROM public.v13_production_account","SELECT private.strata_drain_scope_v1()"])
    await assert.rejects(send.query(q),/permission denied/);
   await assert.rejects(send.query(disable,[windowId,pair.bridge,pair.target,2,randomUUID()]),/permission denied/);
   await assert.rejects(worker.query(submit,["{}"]),/permission denied/);
   for(const change of [{generation:"1"},{deploymentFrozen:false},{targetTree:pair.bridgeTree},{processes:2},
    {windowId:previous},{observedAtMs:Date.now()-6000}])await assert.rejects(newFile(change),/inventory_upload_refused/);
   const n=events.length;await newFile({},true);await sleep(370);
   assert.equal((await eventsAfter(n)).status,"inventory_unavailable_or_refused");assert.equal(gets.size,0);assert.equal(await observations(),0);
   await assert.rejects(insert(lastEnvelope),/duplicate key/);
  });
  await t.test("TLS delivery with independent operator: "+handoff,async()=>{
   const n=events.length,payload=await newFile(),data=[windowId,pair.bridge,pair.target,2,payload.id];
   const result=await eventsAfter(n);
   assert.equal(result.status,"observation_committed",result.stage);
   assert.equal(result.observationId,payload.id);
   const observed=Date.now()-payload.observedAtMs;
   assert.equal(gets.size,4);for(const seen of gets.values())assert.deepEqual(seen,paths);
   assert.equal(other,0);assert.equal(unsigned,0);
   assert.equal(await observations(),1);
   await assert.rejects(op.query(disable,[...data.slice(0,3),1,payload.id]),/shared_/);
   if(handoff==="success"){
    assert.equal(String((await op.query(disable,data)).rows[0].generation),"3");
    await assert.rejects(op.query(disable,data),/shared_/);
    const disabled={...held,off:4,receipts:1,generation:3};
    assert.deepEqual(await total(),disabled);
    await assert.rejects(worker.query(claim),/owner_maintenance_pinned|shared_disable_claim/);
    await install("champion-v2-install");
    const {readFileSync}=await import("node:fs");
    const pre=await worker.query(readFileSync("../../docs/qualification/champion-v2-worker-preflight.sql","utf8"));
    const rows=(Array.isArray(pre)?pre:[pre]).flatMap(r=>r.rows);
    assert.equal(rows.length,1);assert.deepEqual(Object.values(rows[0]),[true,true,true]);
    assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_class_review_v2")).rows[0].n,0);
    info("CHAMPION_MIGRATION_PROOF",JSON.stringify({synthetic:true,checks:rows[0],decisions:0}));
    const c=await op.connect();
    try{
     await c.query("BEGIN");await c.query("ALTER TABLE private.strata_disable_receipt_v1 DISABLE TRIGGER commit_boot");
     await assert.rejects(c.query(phase,release),/continuation_guard_changed/);await c.query("ROLLBACK");
     await c.query("BEGIN");await c.query("ALTER TABLE private.strata_boot_hold_v2 DISABLE TRIGGER retain; DELETE FROM private.strata_boot_hold_v2; ALTER TABLE private.strata_boot_hold_v2 ENABLE TRIGGER retain");
     await assert.rejects(c.query(phase,release),/continuation_disable_required/);await c.query("ROLLBACK");
    }finally{c.release(true);}
    await checkSuccessorSession(db,pair,windowId,"before-close");
    await op.query(phase,release);await op.query(phase,[windowId,"CLOSED",pair.bridge,pair.target]);
    assert.deepEqual(await total(),{...disabled,generation:5,phase:"CLOSED"});
    await assert.rejects(worker.query(claim),/shared_disable_claim/);
   }else{
    if(handoff==="commit"){
     const c=await op.connect();
     try{
      await c.query("BEGIN");await c.query(disable,data);await stopScheduler();
      await sleep(80);await assert.rejects(c.query("COMMIT"),/drain_boot_gone_or_expired/);
     }finally{c.release(true);}
    }else{
     if(handoff==="expiry")await sleep(5050);
     else {await stopScheduler();await sleep(80);}
     await assert.rejects(op.query(disable,data),handoff==="expiry"?/shared_disable_observation_changed/:/drain_boot_gone_or_expired/);
    }
    assert.deepEqual(await total(),held);
    await assert.rejects(worker.query(claim),/owner_maintenance_pinned/);
   }
   const elapsed=Date.now()-payload.observedAtMs;
   if(handoff!=="expiry")assert.ok(elapsed<5000);
   info("HANDOFF_PROOF",JSON.stringify({handoff,observed,elapsed,...await total(),verifiedSyntheticGets:28,externalRequests:0}));
  });
  return;
 }
 await t.test("unsigned authority, mismatched scope, boot replay, expired and foreign inventory cannot trigger a GET",async()=>{
  const mismatches=[{bridge:pair.target},{bridgeTree:pair.targetTree},{targetTree:pair.bridgeTree},{project:randomUUID()},
   {environment:randomUUID()},{service:randomUUID()},{deployment:randomUUID()},{replica:randomUUID()},
   {boot:randomUUID()},{activeReplicas:[replica,randomUUID()]},{processes:2},{previousReplicasDrained:false},
   {deploymentFrozen:false},{observedAtMs:Date.now()-5100},{observedAtMs:Date.now()+60000}];
  for(const [i,change] of [{},...mismatches].entries()){
   const n=events.length;await newFile(change,i===0);
   assert.equal((await eventsAfter(n)).status,"inventory_unavailable_or_refused");
  }
  // No signature at all, despite otherwise valid boot configuration.
  const n=events.length;
  await fs.writeFile(path+".next",'{"payload":{}}',{mode:0o600});await fs.rename(path+".next",path);
  assert.equal((await eventsAfter(n)).status,"inventory_unavailable_or_refused");
  assert.equal(gets.size,0);assert.equal(await observations(),0);
 });
 const denied=async(extra:Record<string,unknown>={},stage="drain_trust_unverified")=>{
  const n=events.length,payload=await newFile(extra);
  const e=await eventsAfter(n);assert.equal(e.status,"observation_refused");assert.equal(e.observationId,payload.id);assert.equal(e.stage,stage);
  assert.equal(await observations(),0);
 };
 await t.test("independent DB key pin, generation, window and actual observer privilege required before reads",async()=>{
  await denied();
  await assert.rejects(op.query(pin,[...tuple.slice(0,4),pair.bridgeTree,...args.slice(5)]),/foreign key/);
  await op.query(pin,args);
  await assert.rejects(op.query("UPDATE private.strata_drain_trust_v1 SET service_id=service_id"),/immutable/);
  await denied({generation:"2"},"drain_inventory_refused");await denied({windowId:randomUUID()},"drain_inventory_refused");
  await op.query("GRANT SELECT ON public.v13_production_account TO strata_maintenance_observer");
  try{await denied();}finally{await op.query("REVOKE SELECT ON public.v13_production_account FROM strata_maintenance_observer");}
  assert.equal(gets.size,0);
 });
 await t.test("an incomplete signed account fails the whole observation",async()=>{
  missing=true;await denied({},"drain_signed_flat_required");assert.equal(gets.size,4);
  gets.clear();missing=false;
 });
 await t.test("actual scheduler timer commits once for four complete signed accounts without disabling or trading",async()=>{
  const n=events.length,payload=await newFile();
  const e=await eventsAfter(n);
  assert.equal(e.status,"observation_committed");assert.equal(e.observationId,payload.id);
  assert.equal(gets.size,4);for(const seen of gets.values())assert.deepEqual(seen,paths);
  assert.equal(other,0);assert.equal(unsigned,0);
  const row=(await op.query(`SELECT account_count AS n,generation::text g,
     (extract(epoch FROM (clock_timestamp()-oldest_observation))*1000)::int age
     FROM private.strata_drain_observation_v1 WHERE id=$1 AND window_id=$2`,[payload.id,windowId])).rows[0];
  assert.equal(row.n,4);assert.equal(row.g,"1");assert.ok(row.age>=0&&row.age<=5000);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_kalshi_balance_read_slots")).rows[0].n,4);
  await newFile();await sleep(360);assert.equal(events.length,n+1);assert.equal(await observations(),1);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_disable_receipt_v1")).rows[0].n,0);
  assert.equal((await op.query("SELECT count(*)::int n FROM private.strata_owner_arm_attempt")).rows[0].n,0);
  info("SIGNED_SCHEDULER_RECEIPT",JSON.stringify({accounts:4,verifiedSyntheticGets:28,inventoryAgeAtReadbackMs:row.age,
   generation:1,observations:1,disableReceipts:0,externalRequests:0,executionAuthority:"NONE"}));
 });
}

/** Reuse the real read-only verifier against the scratch TLS server.
 * Provider, build and host selection checks run independently of this fixture. */
export async function checkSuccessorSession(db:URL, pair:Deployment, window:string, mode:"before-close"|"enrolled"){
 const env=process.env;
 assert.equal(env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
 assert.equal(env.STRATA_DISPOSABLE_HANDOFF,"success");
 assert.equal(db.hostname,"127.0.0.1");
 const {inspectSession}=await import(join(process.cwd(),"src","successorWorkerPreflight.mjs"));
 const pin={mode,release:pair.target,tree:pair.targetTree,bridge:pair.bridge,window,
  generation:mode==="before-close"?"3":"5"};
 const inspect=async(user:string,overrides:Partial<typeof pin>={})=>{
  const c=new Client({user,host:"localhost",port:Number(db.port),database:"postgres",
   ssl:{ca:env.STRATA_DATABASE_CA_CERT,rejectUnauthorized:true,servername:"localhost"},
   connectionTimeoutMillis:1800});
  try{
   await c.connect();
   return await inspectSession(c,{...pin,...overrides});
  }finally{await c.end();}
 };
 const login="strata_successor_"+pair.target;
 const proof=await inspect(login);
 assert.equal(proof.executionAuthority,"NONE");
 assert.equal(proof.enrollmentVerified,mode==="enrolled");
 assert.equal(proof.verified.length,mode==="enrolled"?5:4);
 await assert.rejects(inspect("maintenance_fixture"),/session/);
 await assert.rejects(inspect(login,{window:randomUUID()}),/window/);
 await assert.rejects(inspect(login,{generation:"1"}),/window/);
 await assert.rejects(inspect(login,{bridge:"9".repeat(40)}),/window/);
 if(mode==="before-close")await assert.rejects(inspect(login,{mode:"enrolled"}),/window/);
 else await assert.rejects(inspect(login,{tree:"f".repeat(40)}),/shared-worker-preflight/);
 console.info("SUCCESSOR_PREFLIGHT_TEST",JSON.stringify({mode,generation:pin.generation,
  probes:proof.verified.length,orders:false,executionAuthority:proof.executionAuthority}));
}
