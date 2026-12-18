import test from 'node:test';import assert from 'node:assert/strict';
import {SequencedBooks,type BookEnvelope} from './book';import {replayLifecycle,buildSyntheticJournal} from './journal';
import {independentRuntimeStatus} from './runtimeStatus';import {WARREN_VALUE_SPEC_HASH,digest} from './spec';
import {plan,event,AT,TICKER,ACCOUNT,POLICY,ID,clone} from './fixtures.test-support';
const frame=(seq:number,changes:Record<string,unknown>={},type:'orderbook_snapshot'|'orderbook_delta'='orderbook_snapshot'):BookEnvelope=>({connection:'one',receivedAtMs:AT+seq,updateIntervalMs:0,
 frame:{type,sid:7,seq,sending_ts_ms:AT,msg:{market_ticker:TICKER,clock:type==='orderbook_snapshot'?3:4,yes_dollars_fp:[['0.4900','10.00']],no_dollars_fp:[['0.5000','10.00']],...changes}}});
test('real-time book retains all same-clock deltas and consumes control sequence without clock dedup',()=>{
 const books=new SequencedBooks();assert.equal(books.apply(frame(1)).ok,true);
 assert.equal(books.apply(frame(2,{side:'yes',price_dollars:'0.4900',delta_fp:'-1.00'},'orderbook_delta')).ok,true);
 assert.equal(books.apply({connection:'one',receivedAtMs:AT+3,updateIntervalMs:0,frame:{type:'ok',sid:7,seq:3,msg:{}}}).ok,true);
 assert.equal(books.apply(frame(4,{side:'yes',price_dollars:'0.4900',delta_fp:'-1.00'},'orderbook_delta')).ok,true);
 const state=books.current(TICKER,AT+5,100);assert.ok(state);assert.equal(state.clock,4);assert.equal(state.sequence,4);assert.equal(state.yesBids[0]!.quantityHundredths,800);
});
test('sequence gap, duplicate and reconnect cannot carry old depth; explicit new snapshot repairs',()=>{
 for(const change of [frame(4,{side:'yes',price_dollars:'0.4900',delta_fp:'1.00'},'orderbook_delta'),frame(1,{side:'yes',price_dollars:'0.4900',delta_fp:'1.00'},'orderbook_delta'),{...frame(2,{side:'yes',price_dollars:'0.4900',delta_fp:'1.00'},'orderbook_delta'),connection:'two'}]){
  const b=new SequencedBooks();b.apply(frame(1));assert.equal(b.apply(change).ok,false);assert.equal(b.current(TICKER,AT+10,100),null);
  const snapshot=frame(5);snapshot.connection=change.connection;assert.equal(b.apply(snapshot).ok,true);assert.ok(b.current(TICKER,AT+10,100));
 }
});
test('book rejects negative residual, stale timestamp, duplicate levels, unknown side and crossed depth',()=>{
 const invalid=[frame(2,{side:'yes',price_dollars:'0.4900',delta_fp:'-11.00'},'orderbook_delta'),frame(2,{side:'bid',price_dollars:'0.4900',delta_fp:'1.00'},'orderbook_delta'),
  frame(2,{yes_dollars_fp:[['0.4900','10.00'],['0.4900','1.00']]}),{...frame(2),receivedAtMs:AT+2000}];
 for(const f of invalid){const b=new SequencedBooks();b.apply(frame(1));assert.equal(b.apply(f).ok,false);assert.equal(b.current(TICKER,AT+3,100),null);}
 const b=new SequencedBooks();b.apply(frame(1,{yes_dollars_fp:[['0.6000','2.00']]}));assert.equal(b.current(TICKER,AT+2,100),null);
});
test('missing book sides, quantity zero and expired observations never become implied offers',()=>{
 const b=new SequencedBooks();b.apply(frame(1,{yes_dollars_fp:[]}));assert.equal(b.current(TICKER,AT+2,100),null);b.apply(frame(2));assert.equal(b.current(TICKER,AT+2000,100),null);
});
test('restart replays original hashed events and exposes only hypothetical effects',()=>{
 const j=buildSyntheticJournal({accountBinding:ACCOUNT,policyHash:POLICY,fence:'7'},[
  event('PLAN',AT+5,{plan:plan()},1),event('SEND_STARTED',AT+10,{clientOrderId:'wv3-'+ID},2),event('SEND_UNKNOWN',AT+20,{} as never,3)]);
 const r=replayLifecycle(j);assert.equal(r.state.phase,'UNKNOWN');assert.equal(r.previewSubmissions,1);assert.equal(r.ordersSubmitted,0);assert.equal(r.providerAuthenticityVerified,false);
 assert.deepEqual(replayLifecycle(clone(j)),r);
 for(const mutate of [(x:typeof j)=>{x.entries.splice(1,1);},(x:typeof j)=>{x.entries[0]!.event.atMs++;},(x:typeof j)=>{x.seal='f'.repeat(64);},(x:typeof j)=>{x.fence='8';}]){
  const corrupted=clone(j);mutate(corrupted);assert.throws(()=>replayLifecycle(corrupted));
 }
});
test('status never confuses economic/lifecycle implementation with a qualified live transport',()=>{
 const s=independentRuntimeStatus(null);assert.equal(s.liveActivationReady,false);assert.equal(s.selectedForLiveTrading,false);assert.equal(s.executionAuthority,'NONE');assert.equal(s.specHash,WARREN_VALUE_SPEC_HASH);
 assert.ok(s.blockers.includes('native_v3_financial_and_transport_binding_required'));assert.ok(s.blockers.includes('recorded_strategy_specific_qualification_required'));
});
test('offline evaluation runner blocks network even for loopback DB or exchange API',async()=>{
 if(process.env.WV3_NETWORK_FENCED==='true'){
  await assert.rejects(async()=>{await fetch('https://external-api.kalshi.com/trade-api/v2/portfolio/events/orders');},/WV3_OFFLINE_NETWORK_DENIED/);
  const net=await import('node:net');assert.throws(()=>net.connect(5432,'127.0.0.1'),/WV3_OFFLINE_NETWORK_DENIED/);
 }else assert.ok(true,'standalone file execution has no IO and is not the hermetic runner');
});

test('a JSON-shaped qualified report cannot upgrade the dashboard status',()=>{
 const fake={artifactDigest:'a'.repeat(64),report:{qualified:true,validationMarkets:999,testMarkets:999,execution:[{mode:'POST_ONLY_GTC',qualified:true}]}};
 const status=independentRuntimeStatus(fake as never);assert.equal(status.qualification.available,false);assert.equal(status.qualification.qualified,false);assert.equal(status.liveActivationReady,false);
});
