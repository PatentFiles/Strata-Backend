import assert from "node:assert/strict";
import test from "node:test";
import {Pool} from "pg";
import {DirectEntrySource} from "./directEntrySource";

test("native final custody keeps the exact locked lease and credential when heartbeat ages out", async () => {
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(process.env.NODE_ENV,"test");
 assert.equal(url.hostname,"127.0.0.1");
 assert.match(url.pathname,/^\/held_custody_disposable$/);
 assert.equal(process.env.RAILWAY_SERVICE_ID,undefined);
 const owner="11111111-1111-4111-8111-111111111111", parent="parent-1",
  id="22222222-2222-4222-8222-222222222222", account="test-custody", fp="b".repeat(64), sha="a".repeat(40);
 const db=new Pool({connectionString:url.toString()});
 try{
  await db.query(`CREATE SCHEMA private;
   CREATE TABLE public.v13_production_account (id text,owner_user_id uuid,kalshi_connection_id text,key_fingerprint text,kill_switch bool,execution_enabled bool);
   CREATE TABLE public.v13_production_intent (id text,account_id text,kind text,terminal bool);
   CREATE TABLE public.v13_production_position (id text,account_id text,market text,side text,quantity_hundredths bigint);
   CREATE TABLE private.kalshi_account_worker_lease (execution_account_id text,owner_user_id uuid,provider_connection_id text,vault_secret_id text,credential_fingerprint text,holder_id text,fencing_token bigint,state text,account_kill bool,heartbeat_at timestamptz);
   CREATE TABLE private.kalshi_connection_credentials (owner_user_id uuid,financial_account_id text,provider_connection_id text,vault_secret_id text,key_fingerprint text,role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text);
   CREATE TABLE public.v13_production_observation (id text,account_id text,kind text,payload jsonb,digest text);`);
  await db.query("INSERT INTO public.v13_production_account VALUES($1,$2,'f',$3,false,true)",[account,owner,fp]);
  await db.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'pc','test-signer-ref',$3,'holder',7,'owned',false,clock_timestamp()-interval '6 seconds')",[account,owner,fp]);
  await db.query("INSERT INTO private.kalshi_connection_credentials VALUES($1,'f','pc','test-signer-ref',$2,'restricted_execution',NULL,clock_timestamp(),'credential_verified')",[owner,fp]);
  await db.query("INSERT INTO public.v13_production_intent VALUES($1,$2,'ENTRY',true)",[parent,account]);
  await db.query("INSERT INTO public.v13_production_position VALUES($1,$2,'KXBTC15M-26DEC010115-15','NO',300)",[parent,account]);
  process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  const source=DirectEntrySource.marketObservation({accountId:account,ownerId:owner,worker:{holderId:"holder",fencingToken:"7",credentialFingerprint:fp,releaseSha:sha}});
  const held=()=>source.readHeldExact(db,id,parent,Date.now());
  await assert.rejects(held,/direct_live_worker_lease_changed/);
  const query=await db.connect();
  try{
   await query.query("BEGIN");
   await query.query("SELECT 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 FOR SHARE",[account]);
   // Missing receipt remains a refusal, not routing authority or an order.
   assert.equal(await source.verifyHeldForFinalFence(query,id,parent,Date.now(),{}),false);
  }finally{await query.query("ROLLBACK");query.release();}
  for(const mutate of [
    "UPDATE private.kalshi_account_worker_lease SET fencing_token=8",
    "UPDATE private.kalshi_account_worker_lease SET account_kill=true",
    "UPDATE private.kalshi_connection_credentials SET revoked_at=clock_timestamp()",
  ]){
   const tx=await db.connect();
   try{await tx.query("BEGIN");await tx.query(mutate);
    await assert.rejects(()=>source.verifyHeldForFinalFence(tx,id,parent,Date.now(),{}),/direct_live_worker_lease_changed/);
   }finally{await tx.query("ROLLBACK");tx.release();}
  }
 }finally{delete process.env.RAILWAY_GIT_COMMIT_SHA;await db.end();}
});
