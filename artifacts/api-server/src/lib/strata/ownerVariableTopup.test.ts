import assert from "node:assert/strict";
import test from "node:test";
import {ownerTopupFundingLeg,exactSignedCash,exactOwnedBotTransferReceipt,OWNER_TOPUP_CONFIRM,executeOwnerTopup,prepareOwnerTopup,ownerTopupStatus,reconcileOwnerTopup} from "./ownerVariableTopup";
import {postScopedOwnerVariableTopup} from "../kalshiAccountClient";
import {generateKeyPairSync} from "node:crypto";
test("exact provider USD microdollars, reject wrong identity and fractional monetary precision",()=>{
 assert.equal(exactSignedCash({subaccount:0,exchange_index:2,balance_dollars:"100.123456"},0,2),100123456n);
 assert.equal(exactSignedCash({subaccount:1,exchange_index:2,balance:2500},1,2),25000000n);
 assert.equal(exactSignedCash({subaccount:0,exchange_index:2,balance_dollars:"100.00"},1,2),null);
 assert.equal(exactSignedCash({balance_dollars:"100.0000001"},0,2),null);
 assert.equal(exactSignedCash({balance:-5},0,2),null);
});
const unsafeDb={query:async()=>{throw Error("never read");},connect:async()=>{throw Error("never connect");}};
test("malformed and unauthorized amounts cause zero Kalshi operations",async()=>{
 for(const amount of [-1,0,99,2500001,100.5,NaN]){
  const r=await prepareOwnerTopup(unsafeDb as never,"owner",amount);
  assert.equal(r.ok,false);assert.equal(r.transferAttempted,false);
 }
 const v=await executeOwnerTopup(unsafeDb as never,"owner",{
   attemptId:"00000000-0000-4000-8000-000000000000",confirmation:"wrong",
 });
 assert.equal(v.reason,"topup_explicit_owner_consent_required");
 assert.equal(v.transferAttempted,false);
});
test("live exchange POST is disabled by default regardless of submitted consent",async()=>{
 const v=await executeOwnerTopup(unsafeDb as never,"owner",{
   attemptId:"00000000-0000-4000-8000-000000000000",confirmation:OWNER_TOPUP_CONFIRM,
 });
 assert.equal(v.reason,"variable_topup_post_not_activated");
 assert.equal(v.transferAttempted,false);
});

test("official Kalshi history matches unique provider-issued transfer_id even without client_transfer_id",()=>{
 const attempted=1_798_000_000;
 const receipt={transfer_id:"kalshi-transfer-123",from_subaccount:0,
   to_subaccount:1,exchange_index:2,amount_cents:10_000,created_ts:attempted};
 assert.equal(exactOwnedBotTransferReceipt(receipt,"kalshi-transfer-123",
   "00000000-0000-4000-8000-000000000001",10_000,attempted),true);
 for(const patch of [
   {transfer_id:"different-provider-id"},
   {from_subaccount:2},{to_subaccount:2},{exchange_index:0},
   {amount_cents:5_000},{created_ts:attempted-121},
   {created_ts:attempted+301},
   {client_transfer_id:"different-owner-request-id"},
 ])assert.equal(exactOwnedBotTransferReceipt({...receipt,...patch},
   "kalshi-transfer-123","00000000-0000-4000-8000-000000000001",
   10_000,attempted),false);
 assert.equal(exactOwnedBotTransferReceipt(receipt,undefined,
   "00000000-0000-4000-8000-000000000001",10_000,attempted),false);
});
test("bot and shard POST bodies use Kalshi's documented intra-account schema and return server ID",async()=>{
 const priorEnv=process.env.KALSHI_API_ENVIRONMENT;
 const priorFlag=process.env.STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED;
 const {privateKey}=generateKeyPairSync("ed25519");
 const creds={keyId:"test-key-id",privateKey:privateKey.export({format:"pem",type:"pkcs8"}).toString()};
 const id="3c90c3cc-0d44-4b50-8888-8dd25736052a";
 const captures:Array<{url:string;body:Record<string,unknown>}>=[];
 const mockFetch=(async(url:string,init:RequestInit)=>{
   captures.push({url,body:JSON.parse(String(init.body)) as Record<string,unknown>});
   return new Response(JSON.stringify({transfer_id:"kalshi-transfer-123"}),{
     status:200,headers:{"content-type":"application/json"},
   });
 }) as typeof fetch;
 try{
   process.env.KALSHI_API_ENVIRONMENT="production";
   process.env.STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED="true";
   const bot=await postScopedOwnerVariableTopup(creds,id,10_000,"bot",mockFetch);
   const shard=await postScopedOwnerVariableTopup(creds,id,10_000,"shard",mockFetch);
   assert.equal(bot.status,200);assert.equal(shard.status,200);
   assert.equal((bot.body as {transfer_id:string}).transfer_id,"kalshi-transfer-123");
   assert.equal(captures.length,2);
   assert.ok(captures.every(c=>c.url.endsWith("/portfolio/intra_exchange_instance_transfer")));
   assert.deepEqual(captures[0]!.body,{
     source:"event_contract",destination:"event_contract",
     amount:1_000_000,source_exchange_shard:2,destination_exchange_shard:2,
     source_subaccount:0,destination_subaccount:1,
   });
   assert.equal(captures[1]!.body.client_transfer_id,id);
   assert.equal(captures[1]!.body.source_exchange_shard,0);
   assert.equal(captures[1]!.body.destination_exchange_shard,2);
 }finally{
   if(priorEnv===undefined)delete process.env.KALSHI_API_ENVIRONMENT;
   else process.env.KALSHI_API_ENVIRONMENT=priorEnv;
   if(priorFlag===undefined)delete process.env.STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED;
   else process.env.STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED=priorFlag;
 }
});

test("funding status without a prepared plan is an idle read, not a declined transfer",async()=>{
 const db={query:async()=>({rows:[]})};
 const state=await ownerTopupStatus(db as never,"00000000-0000-4000-8000-000000000001");
 assert.deepEqual(state,{ok:true,reason:"topup_not_prepared",planId:null,
  attemptId:null,state:"unavailable",kind:null,amountCents:null,transferAttempted:false});
});
test("funding status database failure cannot masquerade as no prepared plan",async()=>{
 const db={query:async()=>{throw Error("database offline")}};
 const state=await ownerTopupStatus(db as never,"00000000-0000-4000-8000-000000000001");
 assert.equal(state.ok,false);
 assert.equal(state.reason,"topup_status_read_failed");
 assert.equal(state.transferAttempted,false);
});
test("locked funding prepare and reconciliation exclude only canonical discharges and never posts",async()=>{
 const env={STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED:"true",
  STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED:"true",KALSHI_API_ENVIRONMENT:"production",
  STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:"true"};
 const prior=Object.entries(env).map(([name])=>[name,process.env[name]] as const);
 const owner="00000000-0000-4000-8000-000000000001";
 const keyId="offline-funding-prepare-fixture";
 const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
 const pem=privateKey.export({format:"pem",type:"pkcs8"}).toString();
 const {dedicatedSignerFingerprint}=await import("./commissioning");
 const row={id:"offline-account",commissioned:true,execution_enabled:false,kill_switch:true,
  cash_precision_verified:true,blocked_reason:null as string|null,reserved_micros:"0",cash_micros:"25100000",
  intents:0,positions:0,workers:0,credential_id:owner,
  decrypted_secret:JSON.stringify({api_key_id:keyId,private_key:pem}),
  key_fingerprint:dedicatedSignerFingerprint(keyId,pem)};
 const canonical="AND NOT private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id)";
 const now=1796480000000;
 const get=async(_creds:unknown,path:string,query:string)=>{
  if(path.endsWith("/balance")){
   const q=new URLSearchParams(query),sub=Number(q.get("subaccount")),idx=Number(q.get("exchange_index"));
   return {subaccount:sub,exchange_index:idx,balance_dollars:sub===1?"25.10":idx===0?"75.01":"0.00",
    updated_ts:Math.floor(now/1000)};
  }
  for(const kind of ["orders","fills","positions","settlements"]){
   if(path.endsWith("/"+kind))return {[kind==="positions"?"market_positions":kind]:[],cursor:""};
  }
  throw Error("unexpected offline read");
 };
 try{
  Object.assign(process.env,env);
  for(const {discharged,enabled,allowed} of [
   {discharged:true,enabled:true,allowed:true},
   {discharged:false,enabled:true,allowed:false},
   {discharged:true,enabled:false,allowed:false},
  ]){
   process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=String(enabled);
   const statements:string[]=[];
   let released=false;
   let locked="";
   let posts=0;
   const db={
    query:async(sql:string)=>({rows:sql.includes("to_regclass")?[{ready:true}]:[row]}),
    connect:async()=>({
     query:async(sql:string)=>{
      statements.push(sql);
      if(sql.includes("FOR UPDATE")){
       locked=sql;
       return {rows:[{...row,intents:sql.includes(canonical)&&discharged?0:1}]};
      }
      return {rows:[{id:owner}]};
     },
     release:()=>{released=true;},
    }),
   };
   const result=await prepareOwnerTopup(db as never,owner,7500,{get,now:()=>now,
    post:async()=>{posts++;throw Error("prepare must never call transfer transport");}});
   assert.equal(result.ok,allowed,JSON.stringify(result));
   assert.equal(result.transferAttempted,false);
   assert.equal(posts,0);
   assert.equal(locked.includes(canonical),enabled);
   assert.equal(released,true);
   assert.equal(statements[0],"BEGIN ISOLATION LEVEL SERIALIZABLE");
   assert.equal(statements.at(-1),allowed?"COMMIT":"ROLLBACK");
   assert.equal(statements.some(s=>s.includes("INSERT INTO private.kalshi_owner_topups")),allowed);
   if(!allowed)assert.equal(result.reason,"topup_preparation_raced_with_account_state");
   for(const terminal of ["complete","failed"] as const){
    const account={...row,blocked_reason:"owner_topup_maintenance"};
    const plan={id:owner,attempt_id:owner,plan_state:"active",state:"uncertain",kind:"shard",
     execution_account_id:row.id,authority_credential_id:row.credential_id,
     authority_fingerprint:row.key_fingerprint,exchange_transfer_id:"offline-transfer-id",
     attempted_seconds:Math.floor(now/1000),amount_cents:7500,leg_amount_cents:7500,leg:1,
     shard_zero_before_micros:"75010000",primary_two_before_micros:"0",bot_two_before_micros:"25100000"};
    const reconcileDb={...db,query:async(sql:string)=>({rows:sql.includes("JOIN LATERAL")?[plan]:[account]})};
    const read=async(credentials:unknown,path:string,query:string)=>{
     if(path.endsWith(plan.exchange_transfer_id))return {transfer:{
      transfer_id:plan.exchange_transfer_id,client_transfer_id:plan.attempt_id,
      source:"event_contract",destination:"event_contract",source_exchange_shard:0,
      destination_exchange_shard:2,amount:"75.00",status:terminal,
     }};
     const value=await get(credentials,path,query);
     if(path.endsWith("/balance")&&terminal==="complete"&&"subaccount" in value&&value.subaccount===0)
      return {...value,balance_dollars:value.exchange_index===0?"0.01":"75.00"};
     return value;
    };
    const connect=reconcileDb.connect;
    reconcileDb.connect=async()=>{
     const tx=await connect();
     return {...tx,query:async(sql:string)=>{
      const response=await tx.query(sql);
      if(sql.includes("FOR UPDATE"))Object.assign(response.rows[0]!,{blocked_reason:account.blocked_reason});
      return response;
     }};
    };
    statements.length=0;locked="";released=false;
    const checked=await reconcileOwnerTopup(reconcileDb as never,owner,{get:read,now:()=>now,
     post:async()=>{posts++;throw Error("reconcile must never call transfer transport");}});
    assert.equal(checked.ok,allowed,JSON.stringify(checked));
    assert.equal(checked.reason,terminal==="complete"
     ? allowed?"shard_verified_next_bot_leg_requires_new_consent":"topup_reconciliation_commit_unverified"
     : allowed?"topup_provider_failed_signed_no_funds_moved":"topup_failed_receipt_recovery_unavailable");
    assert.equal(posts,0);
    assert.equal(locked.includes(canonical),enabled);
    assert.equal(released,true);
    assert.equal(statements[0],"BEGIN ISOLATION LEVEL SERIALIZABLE");
    assert.equal(statements.at(-1),allowed?"COMMIT":"ROLLBACK");
    assert.equal(statements.some(sql=>sql.includes("UPDATE private.kalshi_owner_topup_legs")),allowed);
   }
  }
 }finally{
  for(const [name,value] of prior){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
 }
});


test('funding combines primary shard cash and uses only the exact whole-cent deficit',()=>{
 assert.deepEqual(ownerTopupFundingLeg(70000,{zero:500000000n,primary:200000000n}),{kind:'shard',amount:50000});
 assert.deepEqual(ownerTopupFundingLeg(10000,{zero:10000n,primary:99990000n}),{kind:'shard',amount:1});
 assert.deepEqual(ownerTopupFundingLeg(10000,{zero:10000n,primary:99999999n}),{kind:'shard',amount:1});
 assert.deepEqual(ownerTopupFundingLeg(10000,{zero:0n,primary:100000000n}),{kind:'bot',amount:10000});
 assert.equal(ownerTopupFundingLeg(70001,{zero:500000000n,primary:200000000n}),null);
 assert.equal(ownerTopupFundingLeg(10000,{zero:9999n,primary:99990000n}),null);
 for(const n of [-1,0,99,100.5,2500001,NaN])assert.equal(ownerTopupFundingLeg(n,{zero:999999999999n,primary:0n}),null);
});
