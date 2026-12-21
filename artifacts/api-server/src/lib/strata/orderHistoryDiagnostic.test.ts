import test from "node:test";
import assert from "node:assert/strict";
import {orderHistoryDiagnostic} from "./orderHistoryDiagnostic";
import {personalAccountSnapshot,readOwnedKalshiFeeds} from "./personalExchangeRead";
import {migrationFlatHistoryCheck} from "./ownerApiFeePolicyMigration";
import {sanitizePublic} from "../v13-production/sanitize";
import type {Request} from "../v13-production/types";

const accountId="synthetic-account", ticker="KXBTC15M-TEST";
const requests:Request[]=Array.from({length:4},(_,i)=>({
  market:ticker,side:"YES",action:i?"SELL":"BUY",contracts:2,limitMicros:500000,
  timeInForce:"IOC",reduceOnly:i!==0,clientOrderId:"test-client-"+i
}));
const intents=requests.map((request,i)=>({request,market:ticker,side:request.side,account_id:accountId,kind:i?"EXIT":"ENTRY",
  client_order_id:request.clientOrderId,exchange_order_id:"test-venue-0000000"+i,
  terminal:true,state:"TERMINAL",filled_hundredths:"0",reserved_micros:"0",cancel_attempted:false}));
const order=(i:number)=>({order_id:intents[i].exchange_order_id,client_order_id:requests[i].clientOrderId,
  ticker,status:"canceled",fill_count_fp:"0.00",remaining_count_fp:"0.00",initial_count_fp:"2.00",
  subaccount_number:1,exchange_index:2,yes_price_dollars:"0.50",side:"yes",
  action:i?"sell":"buy",reduce_only:i!==0});
const page=(orders:unknown[]=[],cursor:unknown="")=>({orders,cursor});
async function exercise(pages:unknown[],live=page(),local=intents){
  const probe=orderHistoryDiagnostic(),urls:string[]=[];
  const read=await readOwnedKalshiFeeds({keyId:"test",privateKey:"unused"},1000,async (_c,path,q="")=>{
    let body:unknown;
    if(path.endsWith("/balance"))return {subaccount:1,exchange_index:2,balance_dollars:"25.0000"};
    if(path.endsWith("/historical/orders")) {urls.push(q);body=pages[urls.length-1];}
    else if(path.endsWith("/orders")) body=live;
    else return {[path.endsWith("/positions")?"market_positions":path.split("/").at(-1)!]:[],cursor:""};
    probe.observe(path,q,body);
    return body;
  });
  if(!read.ok||!read.historicalCoverageComplete)return {urls,status:"BLOCKED"};
  const snap=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:"test"},read,requests);
  if(!("identity" in snap))return {urls,status:"BLOCKED"};
  const detail=sanitizePublic(probe.compare(accountId,local,requests,snap));
  return {urls,status:detail.status,detail,flat:migrationFlatHistoryCheck(snap,requests)};
}
test("exact historical identities on encoded second page plus live overlap, no extra GET",async()=>{
  const r=await exercise([page([order(1)],"a+/="),page([order(2),order(3)])],page([order(0),order(1)]));
  assert.deepEqual(r.urls,["?limit=200&subaccount=1&exchange_index=2",
    "?limit=200&subaccount=1&exchange_index=2&cursor=a%2B%2F%3D"]);
  assert.deepEqual(r.flat,{ok:true});
  assert.deepEqual(r.detail,{status:"COMPARED",expected:4,observed:4,current:2,historical:3,overlap:1,
    absentOther:0,readOnly:true,tradingAuthorized:false,zeros:[
      {kind:"ENTRY",orderTail:"00000000",result:"CURRENT_ZERO"},
      {kind:"EXIT",orderTail:"00000001",result:"BOTH_ZERO"},
      {kind:"EXIT",orderTail:"00000002",result:"HISTORICAL_ZERO"},
      {kind:"EXIT",orderTail:"00000003",result:"HISTORICAL_ZERO"}]});
  assert.doesNotMatch(JSON.stringify(r.detail),/test-venue|test-client|synthetic-account|KXBTC/);
});
test("four missing rows remain absent and do not repair the normal refusal",async()=>{
  const r=await exercise([page()]);
  assert.deepEqual(r.flat,{ok:false,reason:"exchange_and_ledger_history_incomplete"});
  assert.ok(r.detail?.status==="COMPARED");
  assert.deepEqual(r.detail.zeros.map(z=>z.result),Array(4).fill("ABSENT"));
  assert.equal(r.detail.tradingAuthorized,false);
});
for(const [label,change] of Object.entries({
  subaccount:{subaccount_number:2},exchange:{exchange_index:3},unscoped:{exchange_index:undefined},
  orderId:{order_id:"test-venue-ffffffff"},client:{client_order_id:"test-client-2"},
  ticker:{ticker:"different"},side:{side:"no"},limit:{yes_price_dollars:"0.49"},
  remaining:{remaining_count_fp:"1.00"},initial:{initial_count_fp:"1.00"},
  resting:{status:"resting"},settled:{status:"executed"},partial:{fill_count_fp:"1.00"},
  reduceOnly:{reduce_only:false}
}))test("no verified zero for "+label,async()=>{
  assert.notEqual((await exercise([page([{...order(1),...change}])])).status,"COMPARED");
});
test("another owner, nonterminal local evidence and ambiguous client all withhold detail",async()=>{
  for(const changes of [{account_id:"other"},{state:"UNKNOWN"},{terminal:false},
    {reserved_micros:"1"},{client_order_id:"test-client-3"}]){
    assert.equal((await exercise([page()],page(),[{...intents[0],...changes},...intents.slice(1)])).status,"UNVERIFIED");
  }
});
test("conflicting archive overlap is blocked, never scored as missing",async()=>{
  assert.equal((await exercise([page([{...order(0),status:"resting"}])],page([order(0)]))).status,"BLOCKED");
});
test("no partial pagination, false end cursor or repeated cursor can establish an absence",async()=>{
  const cap=await exercise(Array.from({length:20},(_,i)=>page([],String(i))));
  assert.equal(cap.status,"BLOCKED");assert.equal(cap.urls.length,20);
  for(const pages of [[page([],"x"),page([],"x")],[page([],23)],[{orders:[]}],[page([],null)],[page([]," ")]]){
    assert.notEqual((await exercise(pages)).status,"COMPARED");
  }
});
