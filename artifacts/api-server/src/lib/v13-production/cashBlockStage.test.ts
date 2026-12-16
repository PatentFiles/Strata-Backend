import test from "node:test";
import assert from "node:assert/strict";
import { ProductionLedger, type Account } from "./ledger";
import { CLASS_HASH, CLASS_IOC_V2, CLASS_SET } from "../v13ClassIocTerms";
import { digest, type Snapshot, type Request } from "./types";

// Network-free SQL double. The production reconciliation, exception, rollback,
// freeze transaction and observation insertion run without an exchange adapter.
async function check(input:{age?:number;cash?:string;open?:boolean;settle?:boolean;prior?:boolean;
    lead?:number;no?:boolean;tamper?:boolean;wrongHash?:boolean;reserve?:boolean;hold?:boolean;unknown?:boolean;loss?:boolean;bad?:boolean},why:string|null) {
  const now=100_000, market="TEST-15M";
  const snapshot:Snapshot={
    identity:{subaccount:1,exchangeIndex:2,keyFingerprint:"fixture"},observedAtMs:now,
    historyFromMs:0,authenticated:true,complete:true,cashExact:true,
    cashMicros:input.cash??"10000001",orders:[],fills:[],unexplainedCashActivity:false,
    positions:input.open?[{market,side:"YES",quantityHundredths:"100"}]:[],
    settlements:input.settle===false?[]:[{id:"synthetic",market,side:"YES",result:input.loss?"NO":"YES",
      quantityHundredths:"100",payoutMicros:input.loss?"0":"1000000",feeMicros:"0",occurredAtMs:now-(input.age??1200)}]};
  if(input.bad)snapshot.authenticated=false;
  const state={id:"account-a",revision:"1",subaccount:"1",exchange_index:"2",key_fingerprint:"fixture",
    cash_micros:"10000000",initial_cash_micros:"10000000",reserved_micros:"0",
    owner_held_policy:input.hold===false?null:{fixture:true},blocked_reason:input.prior?"other":null};
  const parent={id:"parent",client_order_id:"synthetic",kind:"ENTRY",terminal:true,state:"TERMINAL",
    created_at:new Date(1000),filled_hundredths:"100",reserved_micros:"0",exit_fee_micros:"0"};
  if(input.lead!==undefined) {
    const side=input.no?"NO":"YES";
    const policyHash="a".repeat(64),ownerId="fixture-owner", close=now-input.lead;
    const source={id:"direct",market_ticker:market,account_id:state.id,owner_user_id:ownerId,
      strategy_parameter_set_id:CLASS_SET,strategy_parameter_hash:input.wrongHash?"f".repeat(64):CLASS_HASH,
      entry_offer:.5,evaluation_source:"direct_live_v1",execution_environment:"LIVE_OBSERVATION",
      market_open_ms:close-900_000,market_close_ms:close,evaluated_at:new Date(now-30000).toISOString(),
      direction:input.no?"DOWN":"UP",signal:"SCOUT",qualifying_trigger:true};
    const request:Request={market,side,action:"BUY",reduceOnly:false,contracts:1,limitMicros:520000,
      timeInForce:"IOC",clientOrderId:parent.client_order_id};
    const decision={source,identity:snapshot.identity,executionCeiling:{version:CLASS_IOC_V2,signal:source.signal,
      parameterSetId:CLASS_SET,parameterHash:CLASS_HASH,observedOffer:.5,
      scoutMicros:520000,confirmMicros:530000,executionCeilingMicros:520000,
      ownerId,accountId:state.id,policyId:"policy",policyHash}};
    const capability=digest({id:parent.id,request,decision,policyHash,fee:"test-fee"});
    Object.assign(parent,{market,side,account_id:state.id,direct_source_id:"direct",request,decision,
      dispatch_at:new Date(now-29000),policy_hash:policyHash,fee_fingerprint:"test-fee",
      capability_digest:input.tamper?"changed":capability,exchange_order_id:"order"});
    Object.assign(state,{cash_precision_verified:true,commissioned:true,owner_user_id:ownerId,policy_id:"policy",
      reconciled_at:new Date(now-2500),evidence_digest:"prior",owner_held_policy:{policyHash}});
    if(input.reserve){state.reserved_micros="1";parent.reserved_micros="1";}
    snapshot.positions[0]!.side=side;
    snapshot.orders=[{orderId:"order",request,terminal:true,filledHundredths:"100"}];
    snapshot.fills=[{id:"fill",orderId:"order",clientOrderId:parent.client_order_id,market,side,
      action:"BUY",quantityHundredths:"100",priceMicros:500000,grossMicros:"500000",
      feeMicros:"17500",occurredAtMs:now-28000}];
  }
  const trace:string[]=[],receipts:any[]=[],updates:unknown[][]=[];
  const tx={query:async(sql:string,args:unknown[]=[])=>{
    if(sql.startsWith("BEGIN; SELECT * FROM v13_production_account")){
      trace.push("BEGIN");return [{command:"BEGIN",rows:[]},{command:"SELECT",rows:[{...state}]}];
    }
    if(sql==="ROLLBACK"||sql==="COMMIT")trace.push(sql);
    if(sql.includes("FROM v13_production_intent WHERE account_id="))return {rows:[parent,...(input.unknown?
      [{...parent,kind:"EXIT",id:"older",client_order_id:"historical",state:"DISPATCHED",terminal:false}]:[])]};
    if(sql.startsWith("SELECT event_id,digest FROM v13_production_event"))return {
      rows:snapshot.fills.map(f=>({event_id:"fill:"+f.id,digest:digest(f)}))};
    if(sql.startsWith("SELECT * FROM v13_production_position"))return {rows:[{id:"parent",quantity_hundredths:"100",basis_micros:"500000"}]};
    if(sql.includes("SELECT DISTINCT unnest"))return {rows:[{id:"parent",quantity_hundredths:input.open?"100":"0"}]};
    if(sql.startsWith("SELECT market,side,quantity_hundredths"))return {rows:input.open?[{market,side:input.no?"NO":"YES",quantity_hundredths:"100"}]:[]};
    if(sql.startsWith("INSERT INTO v13_production_observation")){
      const payload=JSON.parse(String(args[3]));
      assert.equal(digest(payload),args[4]);trace.push(String(args[2]));receipts.push(payload);
    }
    if(sql.startsWith("UPDATE v13_production_account"))updates.push(args);
    return {rows:[]};
  },release(){}};
  class TestLedger extends ProductionLedger{override async verifyOwnerHeldPolicy(_a:Account){}}
  const ledger=new TestLedger({connect:async()=>tx} as never,state.id);
  const reason=input.bad?"production_history_incomplete_stale_or_cash_unproven":
      why===null?"production_settlement_cash_visibility_pending":"production_external_cash_mismatch";
  await assert.rejects(ledger.reconcile(snapshot,"1",now),{message:reason});
  assert.deepEqual(trace,why===null?["BEGIN","ROLLBACK"]:["BEGIN","ROLLBACK","BEGIN","BLOCK","COMMIT"]);
  assert.deepEqual(receipts,why===null?[]:input.bad?[{reason}]:[{reason,cashMismatchStage:why}]);
  assert.deepEqual(updates,why===null?[]:[[state.id,state.cash_micros,state.reserved_micros,reason]]);
}
test("cash BLOCK stays sticky with only a redacted category following rollback",async()=>{
  await check({},"cash_above_open");
  await check({cash:"9999999"},"cash_below_open");
  await check({prior:true},"existing_freeze");
  await check({hold:false},"not_owner_hold");
  await check({open:true,settle:false},"open_position");
  await check({settle:false},"no_new_settlement");
  await check({cash:"10000000",unknown:true},"intent_finality_missing");
  await check({loss:true},"not_a_credit");
  await check({bad:true},"unchanged");
});
test("settlement timing keeps the existing strict 8s limit and no receipt on pending",async()=>{
  await check({cash:"10000000",age:7999},null);
  await check({cash:"10000000",age:8000},"settlement_window_elapsed");
  await check({cash:"10000000",age:-1},"future_settlement");
});
test("a signed credit alone can defer, never commit or grant entry",async()=>{
  for (const no of [false,true]) {
    const skew={no,open:true,settle:false,lead:2000,cash:"11000000"};
    await check(skew,null);
    await check({...skew,lead:0},null);
    await check({...skew,lead:7999},null);
    for (const change of [{lead:-1},{lead:8000},{tamper:true},{unknown:true},{wrongHash:true},{reserve:true},
         {cash:"10999999"},{cash:"11000001"}]) await check({...skew,...change},"open_position");
    await check({...skew,prior:true},"existing_freeze");
    await check({...skew,bad:true},"unchanged");
  }
});
