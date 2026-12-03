import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {constants,generateKeyPairSync,verify} from "node:crypto";
import {setTimeout as pause} from "node:timers/promises";
import {pool,type Pool,type PoolClient} from "@workspace/db";
import {getScopedKalshiJson} from "../kalshiAccountClient";
import {dedicatedSignerFingerprint} from "./commissioning";
import {boundedProtectiveMemberBudgetQuery,ProtectivePreparationInterrupted,protectivePreparationDeadline} from "./protectivePreparationDeadline";
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const NativePool=pool.constructor as new(config:{connectionString:string;max:number;application_name:string;connectionTimeoutMillis:number})=>Pool;
const quotaPool=new NativePool({connectionString:url!,max:1,application_name:"protective_book_quota_fixture",connectionTimeoutMillis:10_000});
const account="isolated-fee-book-account",owner="11111111-1111-4111-8111-111111111111",
 financial="22222222-2222-4222-8222-222222222222",connection="33333333-3333-4333-8333-333333333333";
const keys=generateKeyPairSync("rsa",{modulusLength:2048});
const material={keyId:"isolated-book-token",privateKey:keys.privateKey.export({type:"pkcs8",format:"pem"}).toString()};
const fingerprint=dedicatedSignerFingerprint(material.keyId,material.privateKey);
const path="/trade-api/v2/markets/KXBTC15M-TEST-42/orderbook",host="https://external-api.kalshi.com";
let calls=0;
const fake:typeof fetch=async(input,init)=>{
 calls++;
 assert.equal(String(input),host+path+"?depth=100");
 assert.equal(init?.method,"GET");
 const h=new Headers(init?.headers),timestamp=h.get("KALSHI-ACCESS-TIMESTAMP");
 assert.equal(h.get("KALSHI-ACCESS-KEY"),material.keyId);
 assert.ok(verify("sha256",Buffer.from(timestamp+"GET"+path),{key:keys.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get("KALSHI-ACCESS-SIGNATURE")!,"base64")));
 return new Response('{"orderbook_fp":{"yes_dollars":[["0.45","10"]],"no_dollars":[]}}');
};
function signedBook(control?:AbortSignal,testPool=quotaPool){
 const deadline=protectivePreparationDeadline(control);
 return getScopedKalshiJson(material,path,"?depth=100",fake,host,owner,deadline.signal,undefined,boundedProtectiveMemberBudgetQuery(deadline,testPool));
}
const readTokens=async()=>Number((await pool.query("SELECT tokens FROM private.strata_member_read_budget")).rows[0]?.tokens);
test.before(async()=>{
 await pool.query(`CREATE SCHEMA IF NOT EXISTS private;
 DROP TABLE IF EXISTS public.v13_production_account,public.financial_accounts,private.provider_connections,private.kalshi_connection_credentials CASCADE;
 CREATE TABLE public.v13_production_account(id text,owner_user_id uuid,kalshi_connection_id uuid,subaccount integer,exchange_index integer,key_fingerprint text);
 CREATE TABLE public.financial_accounts(id uuid,user_id uuid,provider text);
 CREATE TABLE private.provider_connections(id uuid,financial_account_id uuid);
 CREATE TABLE private.kalshi_connection_credentials(id text,financial_account_id uuid,owner_user_id uuid,provider_connection_id uuid,key_fingerprint text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,role text);`);
 await pool.query("INSERT INTO public.v13_production_account VALUES($1,$2,$3,1,2,$4)",[account,owner,financial,fingerprint]);
 await pool.query("INSERT INTO public.financial_accounts VALUES($1,$2,'kalshi')",[financial,owner]);
 await pool.query("INSERT INTO private.provider_connections VALUES($1,$2)",[connection,financial]);
 await pool.query("INSERT INTO private.kalshi_connection_credentials VALUES('scope',$1,$2,$3,$4,NULL,now(),'credential_verified','restricted_execution')",[financial,owner,connection,fingerprint]);
 await pool.query(readFileSync("../../docs/member-read-budget/schema.sql","utf8"));
 await pool.query("INSERT INTO private.strata_member_read_budget(tokens,measured_at) VALUES(50,clock_timestamp()+interval '1 hour')");
 Object.assign(process.env,{STRATA_MEMBER_READ_BUDGET:"experimental_v1",STRATA_PUBLIC_SELF_SERVICE_ENABLED:"true"});
});
async function waitForBindingLock(){
 for(let i=0;i<60;i++){
  const {rows}=await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
   WHERE application_name='protective_book_quota_fixture' AND wait_event_type='Lock'
    AND query LIKE '%WITH binding AS MATERIALIZED%'`);
  if(rows[0].n===1)return;
  await pause(15);
 }
 assert.fail("signed book quota must wait inside the native top-level binding SQL");
}
test("signed orderbook quota cancels outside the token function's internal lock timeout",async()=>{
 const blocker=await pool.connect();
 try{
  await blocker.query("BEGIN");
  await blocker.query("LOCK TABLE private.kalshi_connection_credentials IN ACCESS EXCLUSIVE MODE");
  const start=performance.now();
  const deadlineFailure=assert.rejects(signedBook());
  await waitForBindingLock();await deadlineFailure;
  assert.ok(performance.now()-start<5000);
  assert.equal(quotaPool.totalCount,0,"timed out checkout isn't returned live");
  const controller=new AbortController();
  const stopped=assert.rejects(signedBook(controller.signal),{message:"protective_pre_intent_kill"});
  await waitForBindingLock();const cut=performance.now();
  controller.abort(new ProtectivePreparationInterrupted("kill"));
  await stopped;
  assert.ok(performance.now()-cut<1000);assert.equal(calls,0);
 }finally{await blocker.query("ROLLBACK");blocker.release();}
 assert.equal(await readTokens(),50,"neither canceled outer binding consumed or refunded a token");
 await signedBook();assert.equal(calls,1);assert.equal(await readTokens(),40,"a new voluntary attempt charges exactly once before the signed fetch");
});
test("an applied quota COMMIT with ambiguous ACK never grants a retry or GET",async()=>{
 const original=quotaPool.connect.bind(quotaPool);
 let attempts=0;
 quotaPool.connect=(async (...args:unknown[])=>{
  const client=await (original as (...v:unknown[])=>Promise<PoolClient>)(...args);
  if(!client)return client;
  const orig=client.query.bind(client) as (...v:unknown[])=>Promise<unknown>;
  client.query=(async (sql:unknown,...v:unknown[])=>{
   const result=await orig(sql,...v);
   if(sql==="COMMIT"){attempts++;throw Error("synthetic_quota_commit_ack_lost");}
   return result;
  }) as typeof client.query;
  return client;
 }) as typeof quotaPool.connect;
 try{await assert.rejects(signedBook(),{message:"synthetic_quota_commit_ack_lost"});}
 finally{quotaPool.connect=original;}
 assert.equal(attempts,1);assert.equal(calls,1,"no HTTP reached on ambiguous success and no replay");
 assert.equal(await readTokens(),30,"acknowledged prior and committed ambiguous debit each charged once, with no refund");
});
test.after(async()=>{await quotaPool.end();await pool.end();});
