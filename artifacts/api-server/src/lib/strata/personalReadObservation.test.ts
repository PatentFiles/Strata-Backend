import test from "node:test";
import assert from "node:assert/strict";
import { KalshiApiError } from "../kalshiAccountClient";
import type { Request } from "../v13-production/types";
import { emptySnapshot, readOwnedKalshiFeeds, type OwnedKalshiRead } from "./personalExchangeRead";
import { historyMappingDiagnostic } from "./personalHistoryMappingDiagnostic";
import { retryChampionAcknowledgedSnapshot } from "./championAcknowledgedSnapshotRetry";
import { noteOwnedNetworkFailure } from "./personalReadObservation";

async function capture(run:(rows:any[])=>Promise<void>) {
  const rows:any[]=[], warn=console.warn, info=console.info;
  const push=(s:string)=>rows.push(JSON.parse(s));
  try {
    console.info=console.warn=push;
    await run(rows);
    assert.doesNotMatch(JSON.stringify(rows),/fixture|leak|https?:|trade-api|privateKey|accountId|clientOrderId|payload/i);
  } finally { console.warn=warn;console.info=info; }
}
const urls=["portfolio/balance","portfolio/fills","historical/fills","portfolio/orders","historical/orders","portfolio/positions","portfolio/settlements"];
const groups=["balance","fills","historical_fills","orders","historical_orders","positions","settlements"];
const t=1797624103969;
const synthetic={keyId:"",privateKey:""};
for (const [i,key] of groups.entries()) test("read family "+key+" stays a refusal with no extra requests",()=>capture(async rows=>{
  let calls=0;
  const failure=new KalshiApiError("NETWORK_ERROR");
  failure.message="https://leak.invalid/fixture";
  const out=await readOwnedKalshiFeeds(synthetic,t,async(_c,path)=>{
    assert.equal(path,"/trade-api/v2/"+urls[calls]);
    if(calls++===i) throw failure;
    return {balance_dollars:"25.0000",fills:[],orders:[],market_positions:[],settlements:[]};
  });
  assert.deepEqual(out,{ok:false,reason:"kalshi_read_network_unavailable"});
  assert.equal(calls,i+1);
  assert.deepEqual(rows,[{event:"strata_owned_read_observation",version:1,component:"personal_exchange_read",
    operation:key,category:"network_error",cancellation:"unknown",cause:"unknown"}]);
}));
test("HTTP and unknown paths are not network observations",()=>capture(async rows=>{
  const out=await readOwnedKalshiFeeds(synthetic,t,async()=>{throw new KalshiApiError("HTTP_ERROR",429);});
  assert.deepEqual(out,{ok:false,reason:"kalshi_read_rate_limited"});
  noteOwnedNetworkFailure("kalshi_read_network_unavailable","/trade-api/v2/portfolio/orders?leak");
  assert.equal(rows.length,0);
}));
test("aborted flag cannot identify the transport cause",()=>capture(async rows=>{
  const c=new AbortController();c.abort();
  noteOwnedNetworkFailure("kalshi_read_network_unavailable","/trade-api/v2/portfolio/orders",c.signal);
  assert.equal(rows[0].cancellation,"observed");assert.equal(rows[0].cause,"unknown");
}));
const request:Request={market:"KXBTC15M-FIXTURE",side:"NO",action:"BUY",contracts:1,
  limitMicros:470000,timeInForce:"IOC",reduceOnly:false,clientOrderId:"fixture-client"};
const pair={subaccount_number:1,exchange_index:2};
const order={...pair,order_id:"fixture-order",client_order_id:request.clientOrderId,ticker:request.market,
  status:"executed",side:"ask",price:"0.5300",initial_count_fp:"1.00",fill_count_fp:"1.00"};
const fill={...pair,trade_id:"fixture-fill",order_id:order.order_id,ticker:request.market,
  count_fp:"1.00",no_price_dollars:"0.470000",fee_cost:"0.017500",created_time:new Date(t-2000).toISOString()};
function fixture() {
  const initial:OwnedKalshiRead={ok:true,historicalCoverageComplete:true,cashMicros:"10000000",observedAtMs:t,
    orders:[],fills:[{...fill}],positions:[],settlements:[]};
  return {initial,requests:[request],identity:{subaccount:1,exchangeIndex:2,keyFingerprint:"fixture-key"}};
}
function refuse(x:ReturnType<typeof fixture>) {
  const r=emptySnapshot(x.identity,x.initial,x.requests);
  assert.deepEqual(r,{ok:false,reason:"personal_exchange_history_unreconciled"});
  assert.equal(historyMappingDiagnostic(r)?.stage,"fill_order");
}
async function later(x:ReturnType<typeof fixture>,loseScope=false) {
  let reads=0,checks=0;
  const result=await retryChampionAcknowledgedSnapshot({...x,now:()=>t,externalSignal:new AbortController().signal,
    authorize:async()=>++checks===2&&loseScope?null:{request,orderId:order.order_id},
    read:async()=>{reads++;return {...x.initial,orders:[{...order}]};},
    map:emptySnapshot,isFillOrderError:r=>historyMappingDiagnostic(r)?.stage==="fill_order"});
  assert.equal(reads,1);assert.equal(checks,2);assert.equal(result.ok,!loseScope);
  assert.doesNotMatch(JSON.stringify(result),/mappingRef|mappingDetail/);
}
test("missing reference and unmatched row stay distinct and refused",()=>capture(async rows=>{
  const x=fixture();x.initial.fills=[{...fill,order_id:""}];refuse(x);
  assert.equal(rows[0].mappingDetail,"missing_order_reference");assert.equal(rows[0].mappingRef,undefined);
  refuse(fixture());assert.equal(rows[1].mappingDetail,"no_matching_order_row");
}));
test("concurrent identical fixture values use distinct one-use local references",()=>capture(async rows=>{
  const a=fixture(),b=fixture();refuse(a);refuse(b);
  assert.match(rows[0].mappingRef,/^[a-f0-9-]{36}$/);
  assert.notEqual(rows[0].mappingRef,rows[1].mappingRef);
  await Promise.all([later(b),later(a)]);
  assert.deepEqual(rows.slice(2).map(r=>r.mappingRef).sort(),rows.slice(0,2).map(r=>r.mappingRef).sort());
  assert.ok(rows.slice(2).every(r=>r.category==="snapshot_revalidated"));
  await later(a);assert.equal(rows.length,4);
}));
test("scope loss, clones, repeated refusals cannot generate a positive link",()=>capture(async rows=>{
  for(const mode of ["scope","read","requests","identity","repeated"]){
    const a=fixture();refuse(a);
    if(mode==="read")a.initial={...a.initial};
    if(mode==="requests")a.requests=[...a.requests];
    if(mode==="identity")a.identity={...a.identity};
    if(mode==="repeated")refuse(a);
    await later(a,mode==="scope");
  }
  assert.equal(rows.filter(r=>r.category==="snapshot_revalidated").length,0);
}));
test("throwing sink never changes network refusal, mapping or retry result",async()=>{
  const warn=console.warn,info=console.info;
  try {
    console.warn=console.info=()=>{throw Error("fixture-unavailable");};
    const out=await readOwnedKalshiFeeds(synthetic,t,async()=>{throw new KalshiApiError("NETWORK_ERROR");});
    assert.deepEqual(out,{ok:false,reason:"kalshi_read_network_unavailable"});
    const x=fixture();refuse(x);await later(x);
  } finally {console.warn=warn;console.info=info;}
});
