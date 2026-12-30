import test from "node:test";
import assert from "node:assert/strict";
import {personalAccountSnapshot,type OwnedKalshiRead} from "./personalExchangeRead";
import {historyMappingDiagnostic} from "./personalHistoryMappingDiagnostic";
import type {Request} from "../v13-production/types";

const market="KXBTC15M-26DEC291530-30";
const identity={subaccount:1,exchangeIndex:2,keyFingerprint:"fixture"};
function fixture(mode:"YES"|"NO"|"MIXED"="YES"){
 const requests:Request[]=[],orders:Record<string,unknown>[]=[],fills:Record<string,unknown>[]=[];
 const legs=[
  {action:"BUY",count:68,limit:610000,price:600000,fee:"1.142400",at:"2026-12-29T20:16:16.902Z"},
  {action:"SELL",count:68,limit:790000,price:800000,fee:"0.761600",at:"2026-12-29T20:19:57.575Z"},
  {action:"BUY",count:53,limit:800000,price:800000,fee:"0.593600",at:"2026-12-29T20:22:33.362Z"},
  {action:"SELL",count:53,limit:630000,price:630000,fee:"0.864900",at:"2026-12-29T20:26:05.630Z"},
 ] as const;
 for(const [i,l] of legs.entries()){
  const side=mode==="MIXED"?(i<2?"YES":"NO"):mode;
  const base={market,side,timeInForce:"IOC" as const,clientOrderId:"fixture-client-"+i,limitMicros:l.limit};
  const req:Request=l.action==="BUY"?{...base,action:"BUY",reduceOnly:false,contracts:l.count}:
    {...base,action:"SELL",reduceOnly:true,quantityVersion:"EXIT_HUNDREDTHS_V1",quantityHundredths:String(l.count*100)};
  requests.push(req);
  orders.push({order_id:"fixture-order-"+i,client_order_id:req.clientOrderId,ticker:market,status:"executed",
   book_side:(l.action==="BUY")===(side==="YES")?"bid":"ask",reduce_only:req.reduceOnly,
   yes_price_dollars:((side==="YES"?l.limit:1e6-l.limit)/1e6).toFixed(4),
   initial_count_fp:l.count.toFixed(2),fill_count_fp:l.count.toFixed(2)});
  fills.push({order_id:"fixture-order-"+i,trade_id:"fixture-fill-"+i,ticker:market,count_fp:l.count.toFixed(2),
   yes_price_dollars:((side==="YES"?l.price:1e6-l.price)/1e6).toFixed(4),
   no_price_dollars:((side==="NO"?l.price:1e6-l.price)/1e6).toFixed(4),fee_cost:l.fee,created_time:l.at});
 }
 const read:OwnedKalshiRead={ok:true,historicalCoverageComplete:true,observedAtMs:Date.parse("2026-12-29T20:31:00Z"),
  cashMicros:"60500100",orders,fills,positions:[{ticker:market,position_fp:"0.00"}],
  settlements:[{ticker:market,yes_count_fp:"121.00",no_count_fp:"121.00",market_result:"yes",
   revenue:0,revenue_dollars:"0.0000",fee_cost:"3.362500",settled_time:"2026-12-29T20:30:01.872355Z"}]};
 return {read,requests};
}
for(const side of ["YES","NO","MIXED"] as const)test("multiple closed "+side+" entries preserve every fill and cash without a second settlement credit",()=>{
 const {read,requests}=fixture(side),original=structuredClone(read);
 const mapped=personalAccountSnapshot(identity,read,requests);
 assert.ok("identity" in mapped);
 assert.equal(mapped.cashMicros,"60500100");assert.deepEqual(mapped.settlements,[]);
 assert.deepEqual(mapped.positions,[]);assert.equal(mapped.orders.length,4);assert.equal(mapped.fills.length,4);
 const cash=mapped.fills.reduce((sum,f)=>sum+(f.action==="BUY"?-BigInt(f.grossMicros):BigInt(f.grossMicros))-BigInt(f.feeMicros),0n);
 assert.equal(cash,1227500n,"two round trips have one exact combined net cash effect");
 assert.deepEqual(read,original,"normalization does not edit signed input");
 assert.deepEqual(personalAccountSnapshot(identity,read,requests),mapped,"replay is deterministic");
});
test("multi-entry proof refuses missing or contradictory economic evidence",()=>{
 const mutations:Array<[string,(r:OwnedKalshiRead,rs:Request[])=>void]>=[
  ["missing fill",r=>{r.fills.pop();}],
  ["wrong per-order count",r=>{Object.assign(r.fills[3] as object,{count_fp:"52.00"});}],
  ["extra cash",r=>{Object.assign(r.settlements[0] as object,{revenue:1});}],
  ["contradictory zero revenue",r=>{Object.assign(r.settlements[0] as object,{revenue_dollars:"0.0001"});}],
  ["one micro fee mismatch",r=>{Object.assign(r.settlements[0] as object,{fee_cost:"3.362501"});}],
  ["sale before bought",r=>{Object.assign(r.fills[3] as object,{created_time:"2026-12-29T20:20:00Z"});}],
  ["ambiguous same-ms purchase and sale",r=>{Object.assign(r.fills[3] as object,{created_time:"2026-12-29T20:22:33.362Z"});}],
  ["late fill",r=>{Object.assign(r.fills[3] as object,{created_time:"2026-12-29T20:31:00Z"});}],
  ["residual position",r=>{Object.assign(r.positions[0] as object,{position_fp:"0.01"});}],
  ["live order",r=>{Object.assign(r.orders[3] as object,{status:"resting"});}],
  ["unrecognized order",r=>{Object.assign(r.orders[3] as object,{client_order_id:"foreign"});}],
  ["non reduce-only",r=>{Object.assign(r.orders[3] as object,{reduce_only:false});}],
  ["duplicate summary",r=>{r.settlements.push(structuredClone(r.settlements[0]));}],
  ["incomplete history",r=>{r.historicalCoverageComplete=false;}],
 ];
 for(const [name,mutate] of mutations){
  const {read,requests}=fixture();mutate(read,requests);
  const result=personalAccountSnapshot(identity,read,requests);
  assert.equal("identity" in result,false,name);assert.ok(historyMappingDiagnostic(result),name);
 }
});


test("opposite-side sales cannot borrow inventory from the other side",()=>{
 const {read,requests}=fixture("MIXED");
 requests[2]={...requests[2],side:"YES"};
 Object.assign(read.orders[2] as object,{book_side:"bid",yes_price_dollars:"0.8000"});
 Object.assign(read.fills[2] as object,{yes_price_dollars:"0.8000",no_price_dollars:"0.2000"});
 const mapped=personalAccountSnapshot(identity,read,requests);
 assert.equal("identity" in mapped,false);
 assert.ok(historyMappingDiagnostic(mapped));
});
