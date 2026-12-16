import {pool,type Pool,type PoolClient} from "@workspace/db";
import {readSignedEnvelope} from "./sharedInventoryInbox";
import {sharedDrainOnly,sharedDrainBoot} from "./sharedMaintenanceMode";
import {createHash,createPublicKey,randomInt,verify,type KeyObject} from "node:crypto";
import {open} from "node:fs/promises";
import {constants} from "node:fs";
import {performance} from "node:perf_hooks";
import {BUILD_PROVENANCE} from "../buildProvenance";
import {canonical,digest} from "../v13-production/types";
import {maintenanceWindow} from "./ownerMaintenance";
import {check,loadScope,MaintenanceRefusal} from "./ownerMaintenanceScope";
import {inspectOwnerSignedExchangeReleaseProof,type MaintenanceFlatEvidence} from "./ownerSignedExchangeReleaseProof";
import type {readOwnedKalshiFeeds} from "./personalExchangeRead";
import type {DisposableOptions} from "./sharedMaintenanceCollector.fixture";

// Private server operation only. No HTTP parameters, owner selectors, venue
// payloads, credential arguments, SQL text, manual observations or time inputs.
type Deployment={
 bridge:string; bridgeTree:string; target:string; targetTree:string;
 project:string; environment:string; service:string; deployment:string; replica:string; boot?:string;
};
type Scope={windowId:string; generation:string};
type Inventory={key:KeyObject; document:string};
type Dependencies={
 identity:()=>Deployment;
 inventory:(binding:Deployment & Scope,client:PoolClient)=>Promise<Inventory>;
 keepSession?:(close:()=>void)=>void;
 scheduled:(owner:string,account:string)=>boolean;
 read?:typeof readOwnedKalshiFeeds;
 beforeInsert?:()=>Promise<void>;
};
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sha=/^[0-9a-f]{40}$/;
const hash=/^[0-9a-f]{64}$/;
function assertDisconnected(){
 check(process.env.LIVE_EXECUTION_ENABLED==="false"&&process.env.V13_PRODUCTION_EXECUTION_ENABLED==="false"&&
   process.env.FORWARD_TEST_PRODUCTION_WORKER_ENABLED==="false","drain_execution_not_disabled");
}
function deployment():Deployment{
 assertDisconnected();
 const w=maintenanceWindow(),b=BUILD_PROVENANCE,e=process.env;
 check(w.action==="PIN"&&b?.provenance==="git-at-build"&&b.dirty===false&&b.revision===w.build&&
   typeof b.tree==="string"&&e.RAILWAY_GIT_REPO_OWNER?.toLowerCase()==="patentfiles"&&
   e.RAILWAY_GIT_REPO_NAME?.toLowerCase()==="strata-backend"&&e.RAILWAY_GIT_BRANCH==="main",
   "drain_bridge_unverified");
 check(sharedDrainOnly&&sharedDrainBoot&&e.STRATA_SHARED_DRAIN_ENABLED==="true","drain_boot_unverified");
 return {boot:sharedDrainBoot,bridge:w.build,bridgeTree:b.tree,target:w.target,targetTree:e.STRATA_SHARED_TARGET_TREE??"",
   project:e.RAILWAY_PROJECT_ID??"",environment:e.RAILWAY_ENVIRONMENT_ID??"",
   service:e.RAILWAY_SERVICE_ID??"",deployment:e.RAILWAY_DEPLOYMENT_ID??"",replica:e.RAILWAY_REPLICA_ID??""};
}

// IsScheduled is process-local. A separate trusted deployment inventory
// signer must have verified one active process, no overlap or queued rollout,
// no remaining previous replicas and a deployment freeze. A process count,
// build pin, DB session count or owner attestation alone is insufficient.
// Only the pinned public SPKI is available here. Sign canonical(payload) as
// UTF-8 with Ed25519. The one-use observation UUID doubles as the replay key.
export function verifiedDrainBoot(){
 const b=deployment();
 check(sha.test(b.targetTree)&&sha.test(b.target)&&b.bridge!==b.target&&
   [b.project,b.environment,b.service,b.deployment,b.replica].every(x=>uuid.test(x)),"drain_identity_unavailable");
 const key=inventoryKey();
 return digest({b,transport:useInbox(),spki:key.export({format:"der",type:"spki"}).toString("base64")});
}
function inventoryKey(){
 try{
  const encoded=process.env.STRATA_SHARED_INVENTORY_PUBLIC_KEY??"";
  const key=createPublicKey({key:Buffer.from(encoded,"base64"),format:"der",type:"spki"});
  check(key.asymmetricKeyType==="ed25519"&&key.export({format:"der",type:"spki"}).toString("base64")===encoded,
   "drain_inventory_key_invalid");
  return key;
 }catch{throw new MaintenanceRefusal("drain_inventory_key_invalid");}
}
function useInbox(){
 const mode=process.env.STRATA_SHARED_INVENTORY_TRANSPORT;
 check(mode===undefined||mode==="postgres","drain_transport_invalid");
 return mode==="postgres";
}
export async function readInventory(conn:Pool|PoolClient):Promise<Inventory>{
 try{
  const key=inventoryKey();
  if(useInbox()){
   const b=deployment();
   check(b.boot,"drain_boot_unverified");
   return {key,document:await readSignedEnvelope(conn,{...b,boot:b.boot})};
  }
  const handle=await open("/run/strata/shared-drain-inventory.json",constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const st=await handle.stat();
   check(st.isFile()&&st.nlink===1&&(st.mode&0o022)===0&&st.size>0&&st.size<=4096,"drain_inventory_unavailable");
   const buf=Buffer.alloc(4097);
   const {bytesRead}=await handle.read(buf,0,buf.length,0);
   check(bytesRead===st.size,"drain_inventory_unavailable");
   return {key,document:buf.subarray(0,bytesRead).toString("utf8")};
  }finally{await handle.close();}
 }catch{throw new MaintenanceRefusal("drain_inventory_unavailable");}
}
function verifyInventory(input:Inventory,binding:Deployment & Scope){
 try{
  const {payload,signature}=JSON.parse(input.document);
  const id=payload.id, at=payload.observedAtMs;
  const expected={version:"STRATA_DRAIN_INVENTORY_V1",id,observedAtMs:at,...binding,
    activeReplicas:[binding.replica],processes:1,previousReplicasDrained:true,deploymentFrozen:true};
  check(typeof id==="string"&&uuid.test(id)&&Number.isSafeInteger(at)&&at>0&&
    input.key.asymmetricKeyType==="ed25519"&&canonical(payload)===canonical(expected)&&
    typeof signature==="string"&&verify(null,Buffer.from(canonical(expected)),input.key,Buffer.from(signature,"base64")),
    "drain_inventory_refused");
  return {id:id as string,at:at as number,seal:digest({payload,signature})};
 }catch{throw new MaintenanceRefusal("drain_inventory_refused");}
}
// Verify an independent database pin before any signer lookup and again
// under the observation locks. Both connections must use verified TLS.
async function trust(observer:PoolClient,worker:PoolClient,b:Deployment & Scope,key:KeyObject){
 const secure="SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl";
 check((await worker.query(secure)).rowCount===1&&(await observer.query(secure)).rowCount===1,"drain_tls_unavailable");
 const spki=createHash("sha256").update(key.export({format:"der",type:"spki"})).digest("hex");
 const result=await observer.query(`SELECT 1 FROM private.strata_drain_trust_v1
   WHERE (window_id,bridge_sha,target_sha,bridge_tree,target_tree,project_id,environment_id,service_id,spki_sha256)
     =($1,$2,$3,$4,$5,$6,$7,$8,$9)
   AND NOT has_any_column_privilege(session_user,'private.strata_drain_trust_v1','INSERT,UPDATE')
   AND NOT has_table_privilege(session_user,'private.strata_drain_trust_v1','DELETE,TRUNCATE')
   -- An observer need not (and in a restricted deployment cannot) resolve
   -- public table names. Resolve fixed OIDs without granting schema access.
   AND (SELECT count(*)=2 AND bool_and(
       NOT has_any_column_privilege(session_user,c.oid,'SELECT,UPDATE,INSERT,REFERENCES')
       AND NOT has_table_privilege(session_user,c.oid,'DELETE,TRUNCATE,TRIGGER'))
     FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
     WHERE (n.nspname,c.relname) IN (('public','v13_production_account'),('private','kalshi_connection_credentials')))
   AND NOT has_function_privilege(session_user,'private.strata_disable_shared_v1(uuid,text,text,bigint,uuid)','EXECUTE')
   AND NOT has_function_privilege(session_user,'private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','EXECUTE')`,
  [b.windowId,b.bridge,b.target,b.bridgeTree,b.targetTree,b.project,b.environment,b.service,spki]);
 check(result.rowCount===1,"drain_trust_unverified");
}

async function census(worker:PoolClient,release:Deployment){
 const window=await worker.query<Scope>(`SELECT w.window_id::text AS "windowId", s.generation::text AS generation
   FROM (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) w
   CROSS JOIN private.strata_maintenance_serial_v1 s
   WHERE s.singleton AND w.phase='PIN' AND w.bridge_sha=$1 AND w.target_sha=$2`,
   [release.bridge,release.target]);
 const scope=window.rows[0];
 check(window.rows.length===1&&scope&&uuid.test(scope.windowId)&&/^[1-9][0-9]*$/.test(scope.generation),
   "drain_window_invalid");
 const accounts=(await worker.query<{id:string;owner:string|null}>(`SELECT id,owner_user_id::text AS owner
   FROM public.v13_production_account ORDER BY id`)).rows;
 const owned=accounts.filter((a):a is {id:string;owner:string}=>a.owner!==null);
 check(owned.length>0&&owned.every(a=>a.id&&uuid.test(a.owner))&&
   new Set(owned.map(a=>a.owner)).size===owned.length,"drain_ambiguous_census");
 return {scope,accounts,owned};
}
async function databaseSeal(observer:PoolClient){
 const {rows}=await observer.query(`SELECT private.strata_drain_scope_v1() AS seal
   FROM pg_catalog.pg_roles r WHERE r.rolname=session_user AND current_user=session_user
    AND session_user='strata_maintenance_observer' AND current_setting('role')='none'
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND NOT (r.rolsuper OR r.rolinherit OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members WHERE member=r.oid)`);
 check(rows.length===1&&typeof rows[0]?.seal==="string"&&hash.test(rows[0].seal),"drain_observer_scope_unavailable");
 return rows[0].seal as string;
}

// A server name or an equal account count cannot prove both connections
// terminate on this database. The challenge is private to this transaction,
// never persisted, and released before using the scoped read-only signer.
async function sameDatabase(observer:PoolClient,worker:PoolClient){
 const hi=randomInt(1,2147483647),lo=randomInt(1,2147483647);
 const lock=await observer.query(`SELECT pg_catalog.pg_backend_pid() AS pid,
   pg_catalog.pg_try_advisory_xact_lock($1::int,$2::int) AS acquired`,[hi,lo]);
 check(lock.rows[0]?.acquired===true,"drain_database_unverified");
 const seen=await worker.query(`SELECT 1 FROM pg_catalog.pg_locks l
   WHERE pid=$1 AND locktype='advisory' AND mode='ExclusiveLock' AND granted
     AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
     AND classid=$2::oid AND objid=$3::oid AND objsubid=2
     AND current_user=session_user AND current_setting('role')='none' AND current_setting('row_security')='on'
     AND current_setting('session_replication_role')='origin' AND pg_has_role(session_user,'strata_api_runtime','USAGE')
     AND EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=session_user AND rolcanlogin)
     AND NOT EXISTS(SELECT FROM pg_catalog.pg_roles r
       WHERE (pg_has_role(session_user,r.oid,'SET') OR pg_has_role(session_user,r.oid,'USAGE'))
        AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolbypassrls OR r.rolreplication
          OR r.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer',
            'strata_generation_writer','strata_maintenance_observer','postgres','service_role','anon','authenticated')
          OR has_function_privilege(r.oid,'private.strata_maintenance_phase_v1(uuid,text,text,text)','EXECUTE')
          OR has_function_privilege(r.oid,'private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)','EXECUTE')
          OR has_any_column_privilege(r.oid,'private.strata_drain_observation_v1','INSERT,UPDATE')))`,
   [lock.rows[0].pid,hi,lo]);
 check(seen.rowCount===1,"drain_database_unverified");
}

// Keep one verified worker session for the census, all key lookups and
// the final re-read. A pool rotation must never change the observed tenant.
function serializedReads(client:PoolClient):PoolClient{
 // The evidence readers use only promise-returning text queries. Keep their
 // network observations concurrent without overlapping pg commands or
 // returning an in-flight client to the pool on a rejected observation.
 let tail=Promise.resolve();
 const query=(text:string,values?:unknown[])=>{
  if(typeof text!=="string"||(values!==undefined&&!Array.isArray(values)))throw new MaintenanceRefusal("drain_query_unsupported");
  const pending=tail.then(()=>client.query(text,values));
  tail=pending.then(()=>{},()=>{});
  return pending;
 };
 return new Proxy(client,{get(target,property){
   if(property==="query")return query;
   return Reflect.get(target,property);
 }});
}
async function collect(observer:Pool,runtime:Pool,deps:Dependencies){
 const worker=await runtime.connect();
 try{
  await worker.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
  await worker.query("SET LOCAL transaction_timeout='10s'; SET LOCAL statement_timeout='4s'");
  return await collectBound(observer,serializedReads(worker),deps);
 }finally{
  // Discard this single-use session, including on cancellation. No open
  // read transaction or unfinished exchange read can re-enter the pool.
  worker.release(true);
 }
}
async function together<T>(operations:Promise<T>[]):Promise<T[]>{
 const results=await Promise.allSettled(operations);
 return results.map(r=>{if(r.status==="rejected")throw r.reason;return r.value;});
}
async function collectBound(observer:Pool,worker:PoolClient,deps:Dependencies){
 const release=deps.identity();
 check([release.bridge,release.target,release.bridgeTree,release.targetTree].every(v=>sha.test(v))&&
   release.bridge!==release.target&&[release.project,release.environment,release.service,release.deployment,release.replica]
    .every(v=>uuid.test(v)),"drain_identity_unavailable");
 const client=await observer.connect().catch(()=>{throw new MaintenanceRefusal("drain_role_connection_unavailable");});
 let transaction=false,committing=false,discard=false,retained=false;
 let lost=false;
 const disconnect=()=>{lost=true;};
 client.on("error",disconnect);
 let pendingId="";
 try{
  await client.query("BEGIN READ ONLY");
  transaction=true;
  await client.query("SET LOCAL statement_timeout='4s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
  await sameDatabase(client,worker);
  const first=await census(worker,release);
  const binding={...release,...first.scope};
  const w={build:release.bridge,target:release.target,action:"PIN" as const};
  const stopped=()=>check(first.owned.every(a=>deps.scheduled(a.owner,a.id)===false),"drain_worker_scheduled");
  stopped();
  const scopeDigest=await databaseSeal(client);
  check((await client.query("COMMIT")).command==="COMMIT","drain_database_unverified");
  transaction=false;
  const raw=await deps.inventory(binding,client);
  const inventory=verifyInventory(raw,binding);
  if(release.boot)await trust(client,worker,binding,raw.key);
  pendingId=inventory.id;
  const start=performance.now(),wall=Date.now();
  function guard(){
   const now=Date.now();
   check(!lost&&inventory.at<=wall&&now>=wall&&now-inventory.at<=5000&&performance.now()-start+wall-inventory.at<=5000,
     "drain_evidence_expired");
   check(digest(deps.identity())===digest(release),"drain_identity_changed");
   stopped();
  }
  guard();
  // No table locks around network reads. The internal maintenance capture
  // requires full historical coverage, a verified dedicated key and <=5s.
  const observations=await together(first.owned.map(async a=>{
   const snapshot=await loadScope(worker,a.owner,w);
   const row=snapshot.row;
   check(row.id===a.id&&row.window_id===binding.windowId,"drain_account_changed");
   guard();
   let evidence:MaintenanceFlatEvidence|undefined;
   const proof=await inspectOwnerSignedExchangeReleaseProof(a.owner,{
    db:worker,read:deps.read,captureMaintenanceFlat:e=>{evidence=Object.freeze({...e});}
   });
   const e=evidence;
   check(proof.ok&&proof.authenticatedExchangeFlat&&proof.exchangeCashMatchesLedger&&e&&
     e.ownerId===a.owner&&e.accountId===a.id&&e.cashMicros===row.cash_micros&&
     e.fingerprint===row.key_fingerprint&&e.historyDigest===snapshot.historyDigest&&hash.test(e.snapshotDigest)&&
     Number.isSafeInteger(e.observedAtMs)&&e.observedAtMs>=wall&&e.observedAtMs<=Date.now(),
     "drain_signed_flat_required");
   guard();
   return {scope:snapshot.scope,evidence:e};
  }));
  const accountCount=first.accounts.length;
  const observedDigest=digest({binding,scopeDigest,inventory,accountCount,observations});
  if(deps.beforeInsert)await deps.beforeInsert();
  guard();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  transaction=true;
  await client.query("SET LOCAL lock_timeout='1200ms'; SET LOCAL statement_timeout='4s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
  // The BEFORE INSERT guard locks every mutable source, validates scope and
  // keeps those locks until commit. Recheck through the inherited worker
  // reader while held. The observer has no application-table read rights.
  await sameDatabase(client,worker);
  if(release.boot&&useInbox()){
   check(deps.keepSession,"drain_scheduler_required");
   // A session advisory lock cannot pass to another pool user, even on failure.
   discard=true;
   await client.query("SELECT private.strata_hold_boot_v2($1,$2)",[inventory.id,raw.document]);
  }
  const inserted=await client.query(`INSERT INTO private.strata_drain_observation_v1
   (id,window_id,bridge_sha,target_sha,bridge_tree,target_tree,generation,account_count,
    oldest_observation,observed_digest,scope_digest) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
   [inventory.id,binding.windowId,release.bridge,release.target,release.bridgeTree,release.targetTree,
    binding.generation,accountCount,new Date(inventory.at),observedDigest,scopeDigest]);
  check(inserted.rowCount===1&&await databaseSeal(client)===scopeDigest,"drain_observation_changed");
  check(digest(await census(worker,release))===digest(first),"drain_census_changed");
  await together(observations.map(async o=>{
    const fresh=await loadScope(worker,o.evidence.ownerId,w);
    check(fresh.scope===o.scope,"drain_scope_changed");
  }));
  const final=await deps.inventory(binding,client);
  check(verifyInventory(final,binding).seal===inventory.seal,"drain_inventory_changed");
  if(release.boot)await trust(client,worker,binding,final.key);
  guard();
  committing=true;
  check((await client.query("COMMIT")).command==="COMMIT","drain_observation_refused");
  if(release.boot&&useInbox()){
   guard();
   check(deps.keepSession,"drain_scheduler_required");
   retained=true;
   const close=()=>{
    if(!retained)return;
    retained=false;
    clearTimeout(timer);
    client.off("error",disconnect);
    client.release(true);
   };
   const left=5000-Math.max(Date.now()-inventory.at,performance.now()-start+wall-inventory.at);
   const timer=setTimeout(close,Math.max(0,Math.floor(left)));
   timer.unref();
   deps.keepSession(close);
  }
  return {observationId:inventory.id,generation:binding.generation,accountCount,
    observedDigest,oldestObservationMs:inventory.at,executionAuthority:"NONE" as const};
 }catch(error){
  if(committing){
   discard=true;
   throw Object.assign(new MaintenanceRefusal("drain_commit_unknown_read_back_observation"),{observationId:pendingId});
  }
  if(transaction)try{await client.query("ROLLBACK");}catch{discard=true;}
  if(error instanceof MaintenanceRefusal)throw error;
  throw new MaintenanceRefusal("drain_observation_refused");
 }finally{if(!retained){client.off("error",disconnect);client.release(discard||lost);}}
}

// Filter invalid documents before reading any account. The real generation
// and window come only from PostgreSQL in collectBound.
export function checkBootInventory(input:Inventory){
 const {payload}=JSON.parse(input.document);
 check(uuid.test(payload?.windowId)&&typeof payload.generation==="string"&&/^[1-9][0-9]*$/.test(payload.generation),
   "drain_inventory_refused");
 const signature=verifyInventory(input,{...deployment(),windowId:payload.windowId,generation:payload.generation});
 const age=Date.now()-signature.at;
 check(age>=0&&age<=5000,"drain_evidence_expired");
 return signature.id;
}

// Only the boot scheduler may trigger a read. Its signed snapshot is checked
// again at its source before the first venue read and at the locked final check.
export async function collectSharedDrain(observer:Pool,document?:string,live?:()=>boolean,keepSession?:(close:()=>void)=>void){
 const build=deployment();
 check(document&&live?.()===true,"drain_scheduler_required");
 const {personalTradingSession}=await import("./sharedPersonalTradingControls");
 try{
  const identity=()=>{
   check(live?.()===true&&digest(deployment())===digest(build),"drain_scheduler_closed");
   return build;
  };
  return await collect(observer,pool,{identity,keepSession,inventory:async(_binding,client)=>{
     const active=await readInventory(client);
     check(active.document===document,"drain_inventory_changed");
     return active;
   },scheduled:(owner,id)=>personalTradingSession.isScheduled(owner,id)});
 }catch(e){
  if(e instanceof MaintenanceRefusal)throw e;
  throw new MaintenanceRefusal("drain_collector_unavailable");
 }
}

// Guarded before importing synthetic code. Both sessions must point to the
// exact disposable server. No real application pool or signer is used.
export async function collectDisposableDrain(observer:Pool,worker:Pool,options:DisposableOptions){
 assertDisconnected();
 const e=process.env;
 const port=/^postgresql:\/\/v13_test@127\.0\.0\.1:(\d+)\/v13_disposable_\d+$/.exec(e.V13_DISPOSABLE_DATABASE_URL??"")?.[1];
 check(port&&e.NODE_ENV==="test"&&e.STRATA_OFFLINE_ORDERS_DISABLED==="true"&&e.STRATA_RESTRICTED_RUNTIME_AUTH==="true"&&
   !e.RAILWAY_SERVICE_ID&&!e.RAILWAY_ENVIRONMENT_ID&&!e.RAILWAY_PROJECT_ID&&!e.RAILWAY_DEPLOYMENT_ID,
   "drain_fixture_denied");
 for(const [db,role] of [[observer,"strata_maintenance_observer"],[worker,"maintenance_fixture"]] as const){
  const verified=await db.query(`SELECT 1 WHERE inet_server_port()=$1::int AND host(inet_server_addr())='127.0.0.1'
   AND host(inet_client_addr())='127.0.0.1' AND current_database()='postgres' AND current_user=session_user
   AND session_user=$2::name AND current_setting('server_version_num')::int/10000=17`,[port,role]);
  check(verified.rowCount===1,"drain_fixture_denied");
 }
 const {disposable}=await import("./sharedMaintenanceCollector.fixture");
 return collect(observer,worker,disposable(options));
}
