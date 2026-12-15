// Imported only by --managed-scheduler in the loopback PG17 harness.
// The production scheduler receives no fixture port, signer or identity.
import type {TestContext} from "node:test";
import assert from "node:assert/strict";
import {constants,createHash,createHmac,generateKeyPairSync,pbkdf2Sync,randomBytes,randomUUID,sign,verify} from "node:crypto";
import {setDefaultResultOrder} from "node:dns";
import {join,dirname} from "node:path";
import fs from "node:fs/promises";
import {setTimeout as sleep} from "node:timers/promises";
import type {Pool} from "pg";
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
 await op.query("ALTER ROLE strata_maintenance_observer LOGIN PASSWORD '"+disposableVerifier(password)+"'");
 await op.query("INSERT INTO private.strata_drain_plan_v1 (window_id,bridge_sha,target_sha,bridge_tree,target_tree) VALUES ($1,$2,$3,$4,$5)",tuple);
 await op.query("SELECT private.strata_maintenance_phase_v1($1,'PIN',$2,$3)",tuple.slice(0,3));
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
 const newFile=async(extra:Record<string,unknown>={},wrongKey=false)=>{
  const payload={version:"STRATA_DRAIN_INVENTORY_V1",id:randomUUID(),observedAtMs:Date.now(),...pair,
   project,environment,service,deployment,replica,boot:sharedDrainBoot,windowId,generation:"1",
   activeReplicas:[replica],processes:1,previousReplicasDrained:true,deploymentFrozen:true,...extra};
  const signature=sign(null,Buffer.from(canonical(payload)),wrongKey?untrusted.privateKey:signer.privateKey).toString("base64");
  await fs.writeFile(path+".next",JSON.stringify({payload,signature}),{mode:0o600});
  await fs.rename(path+".next",path);
  return payload;
 };
 const observations=async()=>Number((await op.query("SELECT count(*) n FROM private.strata_drain_observation_v1")).rows[0].n);
 const scheduler=startSharedDrainScheduler();assert.ok(scheduler);
 t.after(()=>scheduler.close());
 assert.equal((await eventsAfter(0)).status,"awaiting_signed_inventory");
 assert.throws(()=>startSharedDrainScheduler(),/drain_start_refused/);
 assert.equal((await eventsAfter(1)).status,"inventory_unavailable_or_refused");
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
