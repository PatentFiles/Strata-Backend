import assert from "node:assert/strict";
import test,{type TestContext} from "node:test";
import {randomUUID} from "node:crypto";
import {V13_CHAMPION_PARAMETER_SET} from "@workspace/v13-strategy";
import {WARREN_BOT} from "../strategies/warrenBotIdentity";
import {FinalPublicMetadataPhases} from "../strata/finalPublicMetadataPhases";
import {SequencedKalshiBook} from "../strataResearchMarketStreams";
import type {ReadonlyResearchBook} from "../forwardTestOrderbookDepth";
import {normalizeLinkedLiveDecision,writeLiveDecisionBatch,type LiveDecisionInput} from "./liveDecisionAnalytics";
import {setPairedBookView,pairedFrame} from "./pairedBookCapture";
import {setResearchDepthView} from "./rejectedCrossDepth";
import {reviewPairedTail} from "./pairedBookReview";

function missing(r:ReturnType<typeof reviewPairedTail>){
 assert.equal(r.status,"UNAVAILABLE");return r.reason;
}
const T=1_800_000_000_000, ticker="KXBTC15M-30JAN010915-15";
const env="STRATA_PASSIVE_PAIRED_BOOKS";
function fixture(t:TestContext,down=false){
 const previous=process.env[env];
 t.after(()=>{if(previous===undefined)delete process.env[env];else process.env[env]=previous;setPairedBookView();});
 let now=T; t.mock.method(Date,"now",()=>now);
 process.env[env]="true";
 const sourceId=randomUUID();
 const scope={accountId:"synthetic",ownerId:randomUUID(),releaseSha:"e".repeat(40),policyHash:"b".repeat(64),holderId:"no-grant",fence:"0"};
 const source={evaluationId:sourceId,evaluatedAtMs:T,marketTicker:ticker,marketAgeMs:50,btcProviderAgeMs:40,btcReceiveAgeMs:20};
 const book:ReadonlyResearchBook={ticker,source:"KALSHI_PUBLIC_REST",timestampAuthority:"LOCAL_RECEIPT_ONLY",
  rawResponseDigest:"a".repeat(64),requestStartedAtMs:T-80,receivedAtMs:T-10,bodyCompletedAtMs:T,
  yesBids:[{priceTicks:4000,contractsHundredths:200},{priceTicks:4800,contractsHundredths:137}],
  noBids:[{priceTicks:5100,contractsHundredths:440}]};
 const base={...scope,sourceId,botId:V13_CHAMPION_PARAMETER_SET.id};
 const obs=(patch:Partial<LiveDecisionInput>={})=>normalizeLinkedLiveDecision({...base,stage:"OBSERVATION",outcome:"QUALIFIED",
  reasonCode:"qualifying_live_trigger",market:ticker,direction:down?"DOWN":"UP",observedAtMs:T,observedBook:book,...patch})!;
 const done=(patch:Partial<LiveDecisionInput>={})=>normalizeLinkedLiveDecision({...base,stage:"DISPATCH",outcome:"QUALIFIED",
  reasonCode:"direct_entry_observed_dispatch_returned",observedAtMs:now,...patch})!;
 const pair=(r:ReturnType<typeof obs>)=>r.facts.pairedBooksV1 as any;
 const final={observedAtMs:T+10,bestBidDollars:down?"0.5100":"0.4800",bestAskDollars:down?"0.5200":"0.4900",
  bids:[{priceDollars:down?"0.5100":"0.4800",availableContracts:down?"4.40":"1.37"}],
  asks:[{priceDollars:down?"0.5200":"0.4900",availableContracts:down?"1.37":"4.40"}],
  fee:{cashRisk:{side:down?"NO":"YES",marketTicker:ticker},untrusted:"RAW_MUST_NOT_APPEAR"}};
 function read(override:Partial<typeof scope>={},value=final, src=source){
  now=Math.max(now,T+31);
  const phases=new FinalPublicMetadataPhases({} as never,()=>({...scope,...override}),()=>false);
  return phases.finalMarket({source:src,intentId:randomUUID(),invocation:Symbol()},async()=>value);
 }
 const stream=new SequencedKalshiBook(ticker);
 const msg={market_ticker:ticker,market_id:"market-123",clock:20,yes_dollars_fp:[["0.4800","1.37"]],no_dollars_fp:[["0.5100","4.40"]]};
 const snap={type:"orderbook_snapshot",sid:7,seq:1,sending_ts_ms:T-25,msg};
 function start(frame=snap){
  assert.ok(stream.ingest(frame,T-20));setPairedBookView(()=>stream);
 }
 function delta(seq:number,clock:number,price="0.4800",amount="0.01",side="yes"){
  const sent=T+seq*10;
  const f={type:"orderbook_delta",sid:7,seq,sending_ts_ms:sent,msg:{market_ticker:ticker,market_id:msg.market_id,
   clock,side,price_dollars:price,delta_fp:amount,untrusted:"RAW_MUST_NOT_APPEAR"}};
  now=sent+5;const accepted=stream.ingest(f,now);pairedFrame(stream,f,now,accepted);
 }
 return {book,obs,done,scope,source,pair,final,read,start,delta,snap,stream,set:(m:number)=>{now=m;}};
}
test("off by default, Warren excluded, no authority and no fallback quote",async t=>{
 const f=fixture(t);delete process.env[env];
 assert.equal(f.pair(f.obs()),undefined);assert.equal(await f.read(),f.final);
 process.env[env]="true";assert.equal(f.pair(f.obs({botId:WARREN_BOT})),undefined);
 assert.equal(f.pair(f.obs({observedBook:undefined})).signal.reason,"no_signal_book");
 const v=f.pair(f.done());assert.equal(v.final.reason,"no_final_read");assert.equal(v.tape.reason,"no_matching_stream");
 assert.equal(v.executionAuthority,"NONE");assert.equal(v.executionVerified,false);
});
for(const down of [false,true])test("real analytics and final phase, both directions, fractional depth "+(down?"NO":"YES"),async t=>{
 const f=fixture(t,down);
 const a=f.obs();const out=f.pair(a);
 assert.deepEqual(out.signal.yesBids,[[4800,137],[4000,200]]);
 assert.equal(out.signal.noAsk,5200);assert.equal(out.signal.yesAsk,4900);
 f.book.yesBids.length=0;assert.equal(out.signal.yesBids.length,2);
 assert.equal(await f.read(),f.final);f.final.bids.length=0;
 const b=f.done();const v=f.pair(b);
 assert.equal(v.signal,undefined);assert.equal(v.final.start,T+10);assert.equal(v.final.returned,T+31);
 assert.deepEqual(v.final.yesBids,[[4800,137]]);assert.deepEqual(v.final.noBids,[[5100,440]]);
 assert.equal(v.final.yesAsk,4900);assert.equal(v.final.noAsk,5200);
 assert.ok(!JSON.stringify(v).includes("RAW_MUST_NOT_APPEAR"));
 assert.equal(f.pair(f.done()).reason,"no_matching_source");
 let calls=0;
 await writeLiveDecisionBatch({query:((sql:string,args:string[])=>{
  calls++;assert.match(sql,/private.strata_live_decision_log_v1/);
  const records=JSON.parse(args[0]!);assert.deepEqual(records[1].facts.pairedBooksV1,v);
  assert.equal(records[0].direct_source_id,records[1].direct_source_id);return {rows:records};
 }) as never},[a,b]);assert.equal(calls,1);
});
test("rejected and pending observations keep their own timestamp and book",t=>{
 const f=fixture(t);
 assert.equal(f.pair(f.obs({sourceId:null,reasonCode:"strategy_pass",outcome:"PASS"})).signal.status,"OBSERVED");
 assert.equal(f.pair(f.obs({outcome:"PASS",reasonCode:"native_terminal_zero_pending"})).signal.status,"OBSERVED");
});
test("wrong owner/account/release and dispatch with no source never inherit a final",async t=>{
 const f=fixture(t);f.obs();
 for(const scope of [{ownerId:randomUUID()},{accountId:"second"},{releaseSha:"f".repeat(40)}]){
  await f.read(scope);assert.equal(f.pair(f.done(scope)).reason,"no_matching_source");
 }
 assert.equal(f.pair(f.done()).final.reason,"no_final_read");
});
test("conflicting final identity, duplicate read, wrong side and stale window are gaps",async t=>{
 const a=fixture(t);a.obs();await a.read({},a.final,{...a.source,evaluatedAtMs:T-1});assert.equal(a.pair(a.done()).final.reason,"final_identity");
 const b=fixture(t);b.obs();await b.read();await b.read();assert.equal(b.pair(b.done()).final.reason,"multiple_final_reads");
 const c=fixture(t);c.obs();c.final.fee.cashRisk.side="NO";await c.read();assert.equal(c.pair(c.done()).final.reason,"final_scope");
 const d=fixture(t);d.obs();d.set(T+15001);assert.equal(d.pair(d.done()).reason,"no_matching_source");
});
test("an exception in logging cannot replace a real read or its original error",async t=>{
 const f=fixture(t);f.obs();
 const phases=new FinalPublicMetadataPhases({} as never,()=>{throw Error("scope unavailable");},()=>false);
 const ctx={source:f.source,intentId:"fixture",invocation:Symbol()};
 const original=Error("original");await assert.rejects(phases.finalMarket(ctx,async()=>{throw original;}),e=>e===original);
 assert.equal(await phases.finalMarket(ctx,async()=>f.final),f.final);
 assert.equal(f.pair(f.done()).final.reason,"no_final_read");
});
test("malformed and stale books never supply prices",async t=>{
 const f=fixture(t);
 for(const bad of [{receivedAtMs:T+1},{requestStartedAtMs:T-5001},{ticker:ticker+"X"},{noBids:[]},
  {yesBids:[...f.book.yesBids,...f.book.yesBids]},{yesBids:[{priceTicks:4900,contractsHundredths:3}]}]){
  const v=f.pair(f.obs({sourceId:null,observedBook:{...f.book,...bad}})).signal;
  assert.equal(v.status,"UNAVAILABLE");assert.equal(v.noAsk,undefined);
 }
 f.obs();f.final.asks[0]!.availableContracts="0.001";await f.read();
 assert.equal(f.pair(f.done()).final.reason,"invalid_final");
});
test("two clocks bracket the measured time, same action is never a transient quote",async t=>{
 const f=fixture(t);f.start();f.obs();await f.read();
 f.delta(2,21,"0.4850","3.30");f.delta(3,21,"0.4850","-3.30");f.delta(4,22,"0.5100","2.11","no");
 f.delta(5,23,"0.4800","-1.37");f.delta(6,24,"0.4400","2.20");
 const v=f.pair(f.done());const tape=v.tape;
 assert.equal(tape.status,"SEQUENCED_TAIL");assert.doesNotMatch(JSON.stringify(v),/RAW_MUST_NOT_APPEAR/);
 const read=(at:number)=>reviewPairedTail(tape,T+at,"EXCHANGE_EVENT_MS","ms");
 assert.equal(missing(read(26)),"same_action_in_progress");assert.equal(missing(read(30)),"timestamp_tie");
 assert.equal(missing(read(65)),"not_bracketed");assert.equal(missing(read(-100)),"not_bracketed");
 const a=read(36);assert.equal(a.status,"BRACKETED_OBSERVATION");
 assert.deepEqual(a.yesBids,[[4800,137]]);assert.deepEqual(a.noBids,[[5100,440]]);
 assert.equal(a.noAsk,5200);assert.equal(a.yesAsk,4900);assert.equal(a.executionVerified,false);
 const b=reviewPairedTail(tape,T+47,"LOCAL_ADMISSION_MS","ms");
 assert.equal(b.status,"BRACKETED_OBSERVATION");assert.deepEqual(b.noBids,[[5100,651]]);
 assert.equal(missing(reviewPairedTail(tape,T+47,"LOCAL_ADMISSION_MS","s")),"time_precision");
 tape.changes[0][0]+=1;assert.equal(missing(read(36)),"invalid_tape");
});
test("gap, snapshot replacement, observer failure and clock rollback never borrow another book",t=>{
 const f=fixture(t);f.start();f.obs();f.delta(3,21);
 assert.equal(f.pair(f.done()).tape.reason,"sequence_or_clock");
 const g=fixture(t);g.start();g.obs();pairedFrame(g.stream,g.snap,T+10,true);
 assert.equal(g.pair(g.done()).tape.reason,"sequence_or_clock");
 const h=fixture(t);setPairedBookView(()=>{throw Error("observer unavailable");});h.obs();
 assert.equal(h.pair(h.done()).tape.reason,"bad_anchor");
 const k=fixture(t);k.start();k.obs();k.delta(2,22);k.delta(3,21);assert.equal(k.pair(k.done()).tape.status,"UNAVAILABLE");
});
test("bounded tail, no earlier coverage inferred, only known top levels after removal",t=>{
 const f=fixture(t);
 f.snap.msg.yes_dollars_fp=Array.from({length:60},(_,i)=>[((4800-i*10)/10000).toFixed(4),"1.37"]);
 f.start();f.obs();
 for(let i=2;i<=80;i++)f.delta(i,100+i);
 f.delta(81,181,"0.4800","-2.16");f.delta(82,182,"0.4700","0.03");
 const d=f.done();const v=f.pair(d);
 assert.equal(v.tape.changes.length,64);
 assert.ok(Buffer.byteLength(JSON.stringify(d.facts))<15500);
 assert.equal(missing(reviewPairedTail(v.tape,T+80,"EXCHANGE_EVENT_MS","ms")),"not_bracketed");
 const r=reviewPairedTail(v.tape,T+805,"EXCHANGE_EVENT_MS","ms");
 assert.equal(r.status,"BRACKETED_OBSERVATION");assert.equal(r.truncated,true);
 assert.equal(r.yesLevels,60);assert.equal(r.yesBids.length,16);assert.deepEqual(r.yesBids[0],[4800,216]);
});

test("stale read, disconnected view and duplicate observation fail closed",async t=>{
 const a=fixture(t);a.start();a.obs();a.set(T+5011);await a.read();
 const v=a.pair(a.done());assert.equal(v.final.reason,"final_clock");assert.equal(v.tape.reason,"end_unverified");
 const b=fixture(t);b.start();b.obs();b.obs();await b.read();
 assert.equal(b.pair(b.done()).final.reason,"multiple_final_reads");
 const c=fixture(t);c.start();c.obs();setPairedBookView();assert.equal(c.pair(c.done()).tape.reason,"observer_reset");
});
test("dispatch refusal never implies a fill and a missing stream supplies no invented depth",async t=>{
 const f=fixture(t);f.obs();await f.read();
 const d=f.done({outcome:"ERROR",reasonCode:"production_final_fee_or_quote_changed"});
 assert.equal(d.outcome,"ERROR");assert.equal(f.pair(d).executionVerified,false);
 assert.equal(f.pair(d).tape.status,"UNAVAILABLE");
});
test("large complete input keeps explicit ladder counts and bounded levels",t=>{
 const f=fixture(t);
 f.book.yesBids=Array.from({length:1000},(_,i)=>({priceTicks:1000+i,contractsHundredths:1000000000}));
 const r=f.pair(f.obs()).signal;assert.equal(r.yesLevels,1000);assert.equal(r.yesBids.length,32);
 assert.equal(r.truncated,true);assert.equal(r.noAsk,8001);
});

test("prefilter requires the same fresh, anchored frame on both reads",t=>{
 const f=fixture(t);
 t.after(()=>setResearchDepthView());
 const input={observedBook:undefined,sourceId:null,outcome:"PASS" as const,
  reasonCode:"price_independent_entry_filter_not_met",facts:{freshCross:true,continuous:true}};
 const read=()=>f.pair(f.obs(input)).signal;
 assert.equal(read().reason,"observer_disabled");
 f.start();setResearchDepthView(()=>f.stream);
 const frame=read();
 assert.equal(frame.origin,"REJECTED_WS_FRAME");assert.equal(frame.actionComplete,false);
 assert.equal(frame.yesAsk,4900);assert.equal(frame.noAsk,5200);
 assert.deepEqual(frame.yesBids,[[4800,137]]);assert.deepEqual(frame.noBids,[[5100,440]]);
 assert.equal(frame.seq,1);assert.equal(frame.sid,7);
 assert.equal(f.pair(f.obs({...input,facts:{continuous:false,freshCross:true}})),undefined);
 setPairedBookView(()=>null);assert.equal(read().reason,"observer_unavailable");
 const stale=new SequencedKalshiBook(ticker);
 assert.ok(stale.ingest({...f.snap,seq:2},T-20));
 setPairedBookView(()=>stale);assert.equal(read().reason,"unmatched_frame");
 setPairedBookView(()=>new SequencedKalshiBook("KXBTC15M-30JAN010930-30"));
 assert.equal(read().reason,"ticker_mismatch");
 setPairedBookView(()=>f.stream);f.set(T+2500);
 assert.equal(f.pair(f.obs({...input,observedAtMs:T+2500})).signal.reason,"unmatched_frame");
});
test("missing or malformed real signal never takes depth from a parallel shadow frame",t=>{
 const f=fixture(t);f.start();setResearchDepthView(()=>f.stream);t.after(()=>setResearchDepthView());
 assert.equal(f.pair(f.obs({observedBook:undefined})).signal.reason,"no_signal_book");
 assert.equal(f.pair(f.obs({sourceId:null,observedBook:{...f.book,rawResponseDigest:"x"}})).signal.reason,"signal_identity");
});
