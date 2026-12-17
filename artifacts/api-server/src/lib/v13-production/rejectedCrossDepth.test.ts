import assert from "node:assert/strict";
import test from "node:test";
import {V13_CHAMPION_PARAMETER_SET} from "@workspace/v13-strategy";
import {WARREN_BOT} from "../strategies/warrenBotIdentity";
import {SequencedKalshiBook} from "../strataResearchMarketStreams";
import type {ReadonlyResearchBook} from "../forwardTestOrderbookDepth";
import {normalizeLinkedLiveDecision,writeLiveDecisionBatch,type LiveDecisionInput} from "./liveDecisionAnalytics";
import {setResearchDepthView} from "./rejectedCrossDepth";

const ticker="KXBTC15M-30JAN010915-15", now=1_800_000_000_000;
const observation:LiveDecisionInput={market:ticker,accountId:"synthetic",ownerId:"11111111-1111-4111-8111-111111111111",
  releaseSha:"e".repeat(40),botId:V13_CHAMPION_PARAMETER_SET.id,observedAtMs:now,direction:"UP",
  stage:"OBSERVATION",outcome:"PASS",reasonCode:"price_independent_entry_filter_not_met",
  facts:{freshCross:true,continuous:true,needsEntryPrice:false}};
const rest:ReadonlyResearchBook={ticker,requestStartedAtMs:now-99,receivedAtMs:now-20,bodyCompletedAtMs:now-1,
  source:"KALSHI_PUBLIC_REST",timestampAuthority:"LOCAL_RECEIPT_ONLY",rawResponseDigest:"d".repeat(64),
  yesBids:[{priceTicks:4400,contractsHundredths:1199}],
  noBids:[{priceTicks:4350,contractsHundredths:3100},{priceTicks:4700,contractsHundredths:2750}]};
const row=(patch:Partial<LiveDecisionInput>={})=>normalizeLinkedLiveDecision({...observation,...patch})!;
const depth=(patch:Partial<LiveDecisionInput>={})=>row(patch).facts.rejectedCrossDepthV1 as Record<string,unknown>;
const priced={observedBook:rest,reasonCode:"strategy_pass"};
function snapshot(){
 const stream=new SequencedKalshiBook(ticker);
 const frame={type:"orderbook_snapshot",sid:4,seq:17,sending_ts_ms:now-300,
   msg:{market_ticker:ticker,market_id:"market-123",clock:50,yes_dollars_fp:[["0.4500","3.02"]],no_dollars_fp:[["0.5200","2.07"]]}};
 assert.ok(stream.ingest(frame,now-200));
 return {stream,frame};
}

test("prefilter uses only already-received sequenced depth, exact sides and original clocks",t=>{
 const {stream}=snapshot();
 setResearchDepthView(()=>stream);t.after(()=>setResearchDepthView());
 assert.deepEqual(depth(),{side:"YES",origin:"SHADOW_SEQUENCED_WS",executionVerified:false,status:"COMPLETE",
   sequence:17,subscription:4,sourceAtMs:now-300,receivedAtMs:now-200,completedAtMs:now-200,
   ageMs:300,availableLevels:1,askTicksAndHundredths:[[4800,207]]});
 assert.deepEqual(depth({direction:"DOWN"}).askTicksAndHundredths,[[5500,302]]);
 assert.equal(depth({observedAtMs:now+2300}).status,"COMPLETE");
 assert.equal(depth({observedAtMs:now+2301}).reason,"stale_or_future");
 assert.equal(depth({observedAtMs:now-201}).reason,"stale_or_future");
 assert.equal(depth({market:ticker+"1"}).reason,"ticker_mismatch");
});

test("missing, gapped and throwing observer cannot invent liquidity or lose a decision",t=>{
 t.after(()=>setResearchDepthView());
 assert.equal(depth().reason,"observer_disabled");
 const {stream,frame}=snapshot();
 assert.equal(stream.ingest({...frame,type:"orderbook_delta",seq:19},now),false);
 setResearchDepthView(()=>stream);
 assert.equal(depth().reason,"snapshot_unproven");
 setResearchDepthView(()=>null);
 assert.equal(depth().reason,"observer_unavailable");
 setResearchDepthView(()=>{throw Error("not telemetry");});
 assert.equal(depth().reason,"capture_failed");
 assert.equal(depth().askTicksAndHundredths,undefined);
 assert.equal(row().reason_code,observation.reasonCode);
});

test("original quote wins for rejected and consumed crosses, no re-read, rounding or mutation",t=>{
 let reads=0;
 setResearchDepthView(()=>{reads++;return null;});t.after(()=>setResearchDepthView());
 const original=JSON.stringify(rest);
 assert.deepEqual(depth(priced).askTicksAndHundredths,[[5300,2750],[5650,3100]]);
 assert.equal(depth(priced).ageMs,99);
 assert.deepEqual(depth({...priced,outcome:"BLOCKED",reasonCode:"crossing_already_consumed",direction:"DOWN"})
   .askTicksAndHundredths,[[5600,1199]]);
 assert.equal(JSON.stringify(rest),original);
 assert.equal(reads,0);
});

test("bad provenance, inconsistent clocks, crossed or incomplete book fail closed",()=>{
 for(const patch of [{ticker:ticker+"1"},{bodyCompletedAtMs:now+1},{requestStartedAtMs:now-5001},
   {rawResponseDigest:undefined},{yesBids:[]},{noBids:[...rest.noBids,...rest.noBids]},
   {yesBids:[{priceTicks:5600,contractsHundredths:1}]},{yesBids:[{priceTicks:4400,contractsHundredths:-1}]}]){
   const d=depth({...priced,observedBook:{...rest,...patch}});
   assert.equal(d.status,"UNAVAILABLE");assert.equal(d.askTicksAndHundredths,undefined);
 }
 assert.equal(depth({...priced,observedBook:{...rest,requestStartedAtMs:now-5000}}).status,"COMPLETE");
});

test("Warren, qualified, pending, discontinuous, unrelated and injected facts are excluded",()=>{
 const ignored:Partial<LiveDecisionInput>[]=[{botId:WARREN_BOT},{botId:undefined},{outcome:"QUALIFIED"},
   {stage:"PREPARE"},{reasonCode:"native_terminal_zero_pending"},{facts:{freshCross:true,continuous:false}},
   {facts:{freshCross:false,continuous:true,rejectedCrossDepthV1:"spoof"}}];
 for(const patch of ignored)assert.equal(depth(patch),undefined);
});

test("bounded selected side survives actual telemetry SQL serialization under the JSONB facts ceiling",async()=>{
 const large=Array.from({length:1000},(_,i)=>({priceTicks:i+1,contractsHundredths:1_000_000_000}));
 const normalized=row({...priced,observedBook:{...rest,noBids:large}});
 let writes=0;
 const count=await writeLiveDecisionBatch({query:async(_sql:string,params:string[])=>{
   const [record]=JSON.parse(params[0]);
   const evidence=record.facts.rejectedCrossDepthV1;
   assert.equal(evidence.status,"TRUNCATED");
   assert.equal(evidence.askTicksAndHundredths.length,32);
   assert.deepEqual(evidence.askTicksAndHundredths[0],[9000,1_000_000_000]);
   assert.equal(evidence.availableLevels,1000);
   assert.equal(record.id,normalized.id);
   assert.doesNotMatch(params[0],/rawResponseDigest|yesBids|noBids/);
   assert.ok(Buffer.byteLength(JSON.stringify(record.facts,null,2))<16384);
   writes++;
   return {rows:[{id:record.id}]};
 }} as unknown as Parameters<typeof writeLiveDecisionBatch>[0],[normalized]);
 assert.equal(count,1);assert.equal(writes,1);
});
