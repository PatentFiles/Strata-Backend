import test from "node:test";
import assert from "node:assert/strict";
import {openDecisionBrtiConnection,waitForDecisionBrti} from "../brtiDecisionPublisher";
import {parseKalshiFastBrtiTick} from "../cfBenchmarksFastReference";
import {digest,type Snapshot,type Request} from "./types";
import {reconciliationObservation} from "./reconciliationObservation";
import type {DirectEvaluation} from "./directEntrySource";
import {NativeTerminalZero,nativeKey} from "./nativeTerminalZero";
import {liveAnalyticsFailure,normalizeLinkedLiveDecision,normalizeLiveDecision,type LiveDecisionInput} from "./liveDecisionAnalytics";
import {ProductionWorker} from "./worker";

const sourceId="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",ownerId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const releaseSha="9".repeat(40),market="KXBTC15M-FIXTURE-00",accountId="fixture";
const botId="v13-champion-2-c52-confirm53";
const sample={accountId,ownerId,releaseSha,market,botId,sourceId};
test("only the exact native code set survives, including a non-persisted pending observation",()=>{
 const code="native_recross_dispatch_custody";
 assert.equal(liveAnalyticsFailure(Error(code)),code);
 assert.equal(liveAnalyticsFailure(Error("native_recross_read_binding_changed")),"native_recross_read_binding_changed");
 for(const x of [code+" token",code+"\n",code+"_secret","native_recross_signed_evidence_expired","native_recross_other"]){
  assert.equal(liveAnalyticsFailure(Error(x)),"live_evaluation_or_execution_failed");
 }
 const pending={...sample,stage:"OBSERVATION" as const,observedAtMs:1234,outcome:"PASS" as const,
  signal:"SCOUT",direction:"UP",reasonCode:"native_terminal_zero_pending"};
 normalizeLinkedLiveDecision(pending);
 const refused={...pending,market:null,direction:null,signal:null,stage:"PREPARE" as const,observedAtMs:1334,
  outcome:"BLOCKED" as const,reasonCode:"live_money_best_ask_above_signal_ceiling"};
 const row=normalizeLinkedLiveDecision(refused);
 assert.equal(row?.market_ticker,market);assert.equal(row?.direction,"UP");
 assert.equal(row?.signal,"SCOUT");assert.equal(row?.facts.sourceObservationAtMs,1234);
 assert.equal(normalizeLinkedLiveDecision({...refused,accountId:"other"})?.market_ticker,null);
});

test("native locked check at 4999/5000/5001 ms, invalid identity, and late claim through the worker",async t=>{
 const start=1_800_000_000_000;
 t.mock.timers.enable({apis:["Date"],now:start});
 const env={RAILWAY_GIT_COMMIT_SHA:releaseSha,STRATA_LIVE_BRTI_SHA:releaseSha,STRATA_LIVE_BRTI_ENABLED:"true",
  STRATA_NATIVE_ZERO_RECROSS_ENABLED:"true",STRATA_NATIVE_ZERO_RECROSS_SHA:releaseSha,
  STRATA_CF_BRTI_SHADOW_ENABLED:"true",STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"true",NODE_ENV:"production"};
 const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
 Object.assign(process.env,env);
 const brti=openDecisionBrtiConnection();
 try{
  brti.observe({type:"subscribed",id:3,msg:{sid:9,channel:"cfbenchmarks_value_5hz"}},start);
  brti.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,msg:{index_ids:["BRTI"]}},start);
  function tick(seq:number,dt:number,value:string){
   t.mock.timers.tick(dt);
   const at=Date.now(),frame={type:"cfbenchmarks_value_5hz",seq,sid:9,msg:{source_ts_ms:at,received_at:at,
    index_id:"BRTI",value_usd:value,data:JSON.stringify({type:"value",id:"BRTI",time:at,value})}};
   brti.observe(frame,at,parseKalshiFastBrtiTick(frame,at));
  }
  tick(1,500,"59999");
  const prev=waitForDecisionBrti(Date.now());tick(2,1010,"59998");
  const previous=await prev;
  const next=waitForDecisionBrti(Date.now());tick(3,2200,"60011");
  const current=await next;
  const id="11111111-1111-4111-8111-111111111111",policy="f".repeat(64);
  const identity={subaccount:1,exchangeIndex:2,keyFingerprint:"a".repeat(64)};
  const worker_pin={releaseSha,holderId:"holder",fencingToken:"1",credentialFingerprint:identity.keyFingerprint};
  const request:Request={market,side:"YES",action:"BUY",contracts:27,limitMicros:520000,
   timeInForce:"IOC",reduceOnly:false,clientOrderId:"v13p-"+id};
  const order={request,filledHundredths:"0",orderId:"fixture-ack",terminal:true};
  const snap=(dt:number):Snapshot=>({identity,authenticated:true,complete:true,cashExact:true,
   orders:[order],positions:[],fills:[],settlements:[],unexplainedCashActivity:false,
   observedAtMs:start+dt,historyFromMs:start-10000,cashMicros:"30000000"});
  const receipt=(s:Snapshot)=>{
   const payload=reconciliationObservation(s);
   return {observed_at:new Date(s.observedAtMs+200).toISOString(),kind:"RECONCILIATION",digest:digest(payload),payload};
  };
  const scope={owner_user_id:ownerId,account_id:accountId,worker_pin,market_ticker:market,
    target:60000,market_close_ms:start+300000};
  const original={...scope,id:"original",brti:{sourceTimestampMs:start-4000}};
  const decision={source:original};
  const venue={id,kind:"ENTRY",state:"TERMINAL",terminal:true,cancel_attempted:false,filled_hundredths:"0",
    reserved_micros:"0",exchange_order_id:order.orderId,client_order_id:request.clientOrderId,request,
    evaluation_id:null,direct_source_id:original.id,market,account_id:accountId,side:"YES",policy_hash:policy,
    created_at:new Date(start-3000),dispatch_at:new Date(start-2000),decision,fee_fingerprint:"fee",
    capability_digest:digest({id,request,decision,policyHash:policy,fee:"fee"})};
  const older=snap(0),newer=snap(2506),gate=new NativeTerminalZero(releaseSha,policy,()=>true);
  gate.observe({observationId:"q"} as never,older,start+200);
  gate.observe({observationId:"r"} as never,newer,start+2706);
  const s={...scope,id:sourceId,execution_environment:"LIVE_OBSERVATION",brti:current,original_oldest_ms:start+3600,
    crossing_key:nativeKey(market),fresh_cross:true,qualifying_trigger:true} as DirectEvaluation;
  const origin=gate.identify(s,previous);assert.ok(origin);s.native_zero=origin;
  const account={id:accountId,owner_user_id:ownerId,owner_held_policy:{},commissioned:true,kill_switch:false,
    execution_enabled:true,blocked_reason:null,subaccount:1,exchange_index:2,key_fingerprint:identity.keyFingerprint,
    reserved_micros:"14580000",cash_micros:newer.cashMicros,evidence_digest:digest(newer),
    reconciled_at:new Date(newer.observedAtMs)};
  const tx={query:async()=>({rowCount:1,rows:[{original:venue,other:0,exposure:false,
    earlier:receipt(older),latest:receipt(newer),evidence_bytes:JSON.stringify({source:original})}]})};
  const check=()=>gate.assertLocked(tx as never,account as never,s,policy,Date.now(),
    {id:"claim",reserved:account.reserved_micros,state:"PREPARED"});
  t.mock.timers.tick(1289);await check();t.mock.timers.tick(1);await check();
  t.mock.timers.tick(1);await assert.rejects(check(),/native_recross_signed_order_changed/);
  t.mock.timers.tick(210);assert.equal(Date.now(),start+5211);
  let submitted=0;
  const executor={ledger:{accountId,pool:{query:async()=>({rows:[]})}},reconcile:async()=>undefined,
   independentSourceBound:true,accountOwnerUserId:ownerId,observedBotId:botId,
   exchange:{mode:"LIVE",submit:()=>{submitted++;assert.fail("orders prohibited");}},
   captureIndependentEntry:async()=>sourceId,prepareEntry:async()=>"claim",dispatch:check};
  class OfflineWorker extends ProductionWorker{
   emitted:LiveDecisionInput[]=[];
   protected override enqueueOwnedDecision(row:LiveDecisionInput){this.emitted.push(row);}
  }
  const worker=new OfflineWorker(executor as never,2500,()=>{},()=>true,undefined,undefined,null,true);
  await assert.rejects(worker.tick(),/native_recross_signed_order_changed/);
  const event=worker.emitted[0]!;
  assert.equal(event.reasonCode,"native_recross_signed_evidence_expired");
  const row=normalizeLiveDecision(event);
  assert.equal(row?.facts.recrossMismatch,"age");
  assert.equal(row?.facts.recrossCheck,"claim");assert.equal(row?.facts.recrossSample,"earlier");
  assert.equal(row?.facts.recrossEarlierAgeMs,5211);assert.equal(row?.facts.recrossCurrentAgeMs,2705);
  assert.equal(row?.facts.recrossFinalAgeMs,null);
  assert(!JSON.stringify(row).includes(order.orderId));
  for(const swap of [{accountId:"another"},{ownerId:sourceId},{sourceId:ownerId},{releaseSha:"c".repeat(40)},
    {botId:undefined},{stage:"PREPARE" as const},{outcome:"ERROR" as const},{recrossFailure:structuredClone(event.recrossFailure)},
    {recrossFailure:undefined,facts:{recrossEarlierAgeMs:123,recrossSample:"private"}}]){
    assert.equal(normalizeLiveDecision({...event,...swap})?.facts.recrossEarlierAgeMs,undefined);
  }
  // Failure of order/identity proof must take precedence over timing.
  venue.created_at=new Date(start-11000);
  await assert.rejects(worker.tick(),/native_recross_signed_order_changed/);
  assert.equal(worker.emitted[1]?.reasonCode,"native_recross_signed_order_changed");
  assert.equal(normalizeLiveDecision(worker.emitted[1]!)?.facts.recrossMismatch,"history_coverage");
  account.exchange_index=3;
  await assert.rejects(worker.tick(),/native_recross_owner_or_reconciliation_changed/);
  assert.equal(worker.emitted[2]?.reasonCode,"native_recross_owner_or_reconciliation_changed");
  assert.equal(submitted,0);
 }finally{
  brti.close();t.mock.timers.reset();
  for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;
 }
});
