import test from "node:test";
import assert from "node:assert/strict";
import {checkMissingOrderMarkets} from "./checkMissingOrderMarkets";
import {orderHistoryDiagnostic} from "./orderHistoryDiagnostic";
import {personalAccountSnapshot,readOwnedKalshiFeeds} from "./personalExchangeRead";
import {migrationFlatHistoryCheck} from "./ownerApiFeePolicyMigration";
import {sanitizePublic} from "../v13-production/sanitize";
import type {Request} from "../v13-production/types";

const tickerA="KXBTC15M-FIXTURE-A",tickerB="KXBTC15M-FIXTURE-B";
const requests:Request[]=Array.from({length:4},(_,n)=>({market:n?tickerB:tickerA,side:"YES",
 action:n?"SELL":"BUY",contracts:2,limitMicros:500000,timeInForce:"IOC",reduceOnly:n!==0,
 clientOrderId:"synthetic-"+n}));
const rows=requests.map((r,n)=>({account_id:"a",kind:n?"EXIT":"ENTRY",side:r.side,
 request:r,market:r.market,client_order_id:r.clientOrderId,exchange_order_id:"fixture-0000000"+n,
 state:"TERMINAL",terminal:true,filled_hundredths:"0",reserved_micros:"0",cancel_attempted:false}));
const order=(i:number)=>({ticker:requests[i]!.market,order_id:rows[i]!.exchange_order_id,
 client_order_id:requests[i]!.clientOrderId,status:"canceled",fill_count_fp:"0.00",
 remaining_count_fp:"0.00",initial_count_fp:"2.00",subaccount_number:1,exchange_index:2,
 yes_price_dollars:"0.50",side:"yes",action:i?"sell":"buy",reduce_only:i!==0});
const page=(orders:unknown[],cursor="")=>({orders,cursor});
const full=()=>[page([order(0)]),page([order(1),order(2),order(3)])];
type Args=Parameters<typeof checkMissingOrderMarkets>[0];
async function exercise(pages:unknown[],override:Partial<Args>={}){
 const audit=orderHistoryDiagnostic(),urls:string[]=[];
 const read=await readOwnedKalshiFeeds({keyId:"synthetic",privateKey:"unused"},1000,async (_,path,query="")=>{
  if(path.endsWith("/balance"))return {subaccount:1,exchange_index:2,balance_dollars:"25.0000"};
  if(path.endsWith("/orders")){audit.observe(path,query,page([]));return page([]);}
  return {[path.endsWith("/positions")?"market_positions":path.split("/").at(-1)!]:[],cursor:""};
 });
 assert.ok(read.ok);
 const baseline=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:"fixture"},read,requests);
 assert.ok("identity" in baseline);
 const comparison=audit.compare("a",rows,requests,baseline);
 assert.equal(comparison.status,"COMPARED");
 const before=JSON.stringify([read,baseline,requests,rows]);
 const check=await checkMissingOrderMarkets({account:"a",rows,baseline,expected:requests,read,comparison,now:()=>1200,
  get:async (path,q,signal)=>{
   assert.equal(path,"/trade-api/v2/historical/orders");assert.equal(signal.aborted,false);
   urls.push(q);const p=pages[urls.length-1];if(p instanceof Error)throw p;return p;
  },...override});
 assert.equal(JSON.stringify([read,baseline,requests,rows]),before);
 assert.deepEqual(migrationFlatHistoryCheck(baseline,requests),
  {ok:false,reason:"exchange_and_ledger_history_incomplete"});
 assert.equal(check.tradingAuthorized,false);
 assert.ok(!/fixture|synthetic|client_order|KXBTC|error|stack|body/i.test(JSON.stringify(sanitizePublic(check))));
 return {check,urls};
}
test("read-only owner lookup selects only two affected markets and follows the encoded cursor",async()=>{
 const {check,urls}=await exercise([page([order(0)]),page([order(1)],"x+/="),page([order(2),order(3)])]);
 assert.deepEqual(check,{status:"RETURNED",matched:4,missing:4,tradingAuthorized:false,readOnly:true});
 const q="?limit=200&subaccount=1&exchange_index=2&ticker=";
 assert.deepEqual(urls,[q+tickerA,q+tickerB,q+tickerB+"&cursor=x%2B%2F%3D"]);
});
test("partial evidence and no evidence remain distinguishable and blocked",async()=>{
 assert.equal((await exercise([page([]),page([])])).check.status,"NOT_RETURNED");
 assert.equal((await exercise([page([order(0)]),page([])])).check.status,"PARTIAL");
});
for(const [k,v] of Object.entries({exchange_index:0,subaccount_number:0,subaccount:0,order_id:"else",
 client_order_id:"else",ticker:tickerB,side:"no",action:"sell",status:"executed",fill_count_fp:"1.00",
 time_in_force:"good_till_canceled",fill_count:1,remaining_count:1,initial_count:3,yes_price:51,
 no_price:51,price_dollars:"0.51",no_price_dollars:"0.61",remaining_count_fp:"1.00",initial_count_fp:"1.00",yes_price_dollars:"0.49",reduce_only:true})){
 test("conflict blocks "+k,async()=>{
  assert.equal((await exercise([page([{...order(0),[k]:v}]),full()[1]])).check.status,"CONFLICT");
 });
}
test("wrong owner, local nonterminal and reservation fail before transport",async()=>{
 for(const opts of [{account:"b"},{rows:[{...rows[0],terminal:false},...rows.slice(1)]},
  {rows:[{...rows[0],reserved_micros:"1"},...rows.slice(1)]}]){
  const r=await exercise(full(),opts);assert.equal(r.urls.length,0);assert.equal(r.check.status,"UNVERIFIED");
 }
});
test("malformed, duplicate and nonmonotone pages never yield evidence",async()=>{
 for(const p of [[{orders:[]}],[{orders:[],cursor:1}],[page([],"x"),page([],"x")],[new Error("private body")],
  [page([],"1"),page([],"2"),page([],"3"),page([],"4"),page([],"5")]]){
  const r=await exercise(p);
  assert.equal(r.check.status,"UNVERIFIED");assert.ok(r.urls.length<=4);
 }
 assert.equal((await exercise([page([order(0),order(0)]),full()[1]])).check.status,"CONFLICT");
});
test("deadline is within the original 45 s and the lookup has its own 4 s cap",async()=>{
 for(const ticks of [[46000],[45999,45999,46000],[1000,1000,5000],[1300,1200],[999]]){
   let i=0;
   const r=await exercise(full(),{now:()=>ticks[Math.min(i++,ticks.length-1)]!});
   assert.equal(r.check.status,"UNVERIFIED");assert.ok(r.urls.length<=1);
 }
});

import {generateKeyPairSync} from "node:crypto";
import {dedicatedSignerFingerprint} from "./commissioning";
import {inspectOwnerSignedExchangeReleaseProof,OWNER_SIGNED_PROOF_ACCOUNT_SQL} from "./ownerSignedExchangeReleaseProof";

test("explicit owner diagnostic rechecks account, hold and history after the last scoped GET", async t=>{
 const owner="11111111-1111-4111-8111-111111111111";
 const keyId="synthetic-owner-signing-fixture";
 const privateKey=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({type:"pkcs8",format:"pem"}).toString();
 const account={id:"a",owner_id:owner,commissioned:true,policy_state:"APPROVED",diagnostic_held:true,
   key_fingerprint:dedicatedSignerFingerprint(keyId,privateKey),cash_micros:"25000000",reserved_micros:"0",
   hold_revision:{policy:"1"},blocked_reason:null};
 assert.ok(account.key_fingerprint);
 let variant="",markets=0,holds=0,histories=0,other=0;
 const db={async query(sql:string,args:unknown[]=[]){
  assert.match(sql.trim(),/^SELECT/i);
  if(sql===OWNER_SIGNED_PROOF_ACCOUNT_SQL){
   assert.deepEqual(args,[owner]);
   holds++;
   return {rows:[holds===2&&variant==="hold"?{...account,hold_revision:{policy:"2"}}:account]};
  }
  assert.equal(args[0],"a");
  if(sql.includes("FROM public.v13_production_intent i")){
   histories++;
   return {rows:histories===2&&variant==="history"?rows.slice(0,3):rows};
  }
  if(sql.includes("TERMINAL_ZERO_FILL_ARCHIVE_V1")||sql.includes("private.strata_economic_exit_discharge"))return {rows:[]};
  throw Error("unexpected SQL");
 }};
 t.mock.method(globalThis,"fetch",async (url:string,opts:RequestInit)=>{
  const u=new URL(url);
  if(opts.method!=="GET" || opts.redirect!=="manual" || u.origin!=="https://external-api.kalshi.com"){
   other++;throw Error("unexpected transport");
  }
  const path=u.pathname.split("/").at(-1)!;
  if(path==="balance")return Response.json({subaccount:1,exchange_index:2,balance_dollars:variant==="cash"?"24.0000":"25.0000"});
  if(variant==="full" && u.pathname==="/trade-api/v2/historical/orders" && !u.searchParams.has("ticker"))
   return Response.json(page([0,1,2,3].map(order)));
  if(u.searchParams.has("ticker")){
   markets++;
   assert.equal(u.pathname,"/trade-api/v2/historical/orders");
   assert.equal(u.searchParams.get("subaccount"),"1");assert.equal(u.searchParams.get("exchange_index"),"2");
   const i=[tickerA,tickerB].indexOf(u.searchParams.get("ticker")!);
   assert.ok(i>=0);
   return Response.json(variant==="absent"?page([]):full()[i]);
  }
  return Response.json({[path==="positions"?"market_positions":path]:[],cursor:""});
 });
 for(variant of ["owner","absent","hold","history","non-audit","cash","full"]){
  markets=holds=histories=0;
  const res=await inspectOwnerSignedExchangeReleaseProof(owner,{
   db,material:async()=>({keyId,privateKey}),compareOrderHistory:variant!=="non-audit",
   v4:async()=>({ok:false}),feeProbe:async()=>({ok:false}),now:()=>1000
  } as never);
  assert.equal(res.tradingAuthorized,false);assert.equal(res.recordPersisted,false);
  assert.equal(res.ordersSubmitted,false);
  if(variant==="full"){
   assert.ok(res.ok);assert.equal(res.authenticatedExchangeFlat,true);assert.equal(markets,0);
   assert.equal("marketRecheck" in res,false);assert.equal(other,0);continue;
  }
  assert.equal(res.authenticatedExchangeFlat,false);
  assert.equal(other,0);assert.equal(markets,variant==="non-audit"||variant==="cash"?0:2,res.reason);
  if(variant==="hold"||variant==="history"){
   assert.equal(res.reason,variant==="hold"?"account_changed_during_signed_diagnostic":"financial_history_changed_during_signed_diagnostic");
   assert.equal("marketRecheck" in res,false);
  }else{
   assert.ok(res.ok);assert.ok(res.blockedReasons.includes("exchange_and_ledger_history_incomplete"));
   if(variant==="owner"){
    assert.equal(holds,2);assert.equal(histories,2);assert.equal(res.marketRecheck?.status,"RETURNED");
    assert.equal(res.orderComparison?.status,"COMPARED");
    assert.ok(res.blockedReasons.includes("market_lookup_found_missing_orders_but_full_signed_history_still_disagrees"));
   }else if(variant==="absent"){
    assert.equal(res.marketRecheck?.status,"NOT_RETURNED");
    assert.ok(res.blockedReasons.includes("market_lookup_did_not_return_the_missing_orders"));
   }else assert.equal("marketRecheck" in res,false);
  }
 }
});

test("all redundant count, time-in-force and price fields agree",async()=>{
 const o={...order(0),time_in_force:"immediate_or_cancel",initial_count:2,fill_count:0,remaining_count:"0",
   yes_price:50,no_price:50,no_price_dollars:"0.5000",price_dollars:"0.50"};
 assert.equal((await exercise([page([o]),full()[1]])).check.status,"RETURNED");
});
test("slow baseline leaves the remaining time to the primary diagnostic",async()=>{
 const exact=await exercise(full(),{now:()=>37000});
 assert.equal(exact.check.status,"RETURNED");
 for(const clock of [37001, 45900, 46001]){
  const declined=await exercise(full(),{now:()=>clock});
  assert.equal(declined.urls.length,0);
  assert.equal(declined.check.status,"UNVERIFIED");
 }
});
