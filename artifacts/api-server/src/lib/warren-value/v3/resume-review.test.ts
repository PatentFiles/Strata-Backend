import test from 'node:test';import assert from 'node:assert/strict';
import {valueSettlement} from './model';import {cashReservation} from './fees';import {SequencedBooks,type BookEnvelope} from './book';
import {initialLifecycle,transition,type LifecycleEvent} from './lifecycle';
import {input,fee,plan,event,AT,CLOSE,TICKER,ACCOUNT,POLICY} from './fixtures.test-support';
const frame=(seq:number,clock=3,source=AT):BookEnvelope=>({connection:'test',receivedAtMs:AT+seq,updateIntervalMs:0,frame:{type:'orderbook_snapshot',sid:1,seq,sending_ts_ms:source,
 msg:{market_ticker:TICKER,clock,yes_dollars_fp:[['0.4900','1.00']],no_dollars_fp:[['0.5000','1.00']]}}});
test('start-boundary benchmark tick uses no final-minute accumulator even when its receipt arrives after start',()=>{
 const i=input(CLOSE-60000);assert.equal(i.window,null);assert.ok(i.nowMs>CLOSE-60000);
 const v=valueSettlement(i);assert.equal(v.observedSamples,0);assert.equal(v.remainingSamples,60);
});
test('zero, negative or fractional whole-entry reservation requests cannot manufacture a budget',()=>{
 for(const q of [0,-100,1,50,NaN,100000001])assert.throws(()=>cashReservation(fee(),'IOC',500000,q));
 for(const px of [0,1000000,500001,NaN])assert.throws(()=>cashReservation(fee(),'IOC',px,100));
});
test('same-session replayed snapshots cannot replace current depth or repair a missing update',()=>{
 const b=new SequencedBooks();assert.equal(b.apply(frame(5)).ok,true);
 assert.equal(b.apply(frame(5)).ok,false);assert.equal(b.current(TICKER,AT+10,100),null);
 assert.equal(b.apply(frame(4)).ok,false);assert.equal(b.current(TICKER,AT+10,100),null);
 assert.equal(b.apply(frame(6)).ok,true);assert.ok(b.current(TICKER,AT+10,100));
});
test('newer sequence cannot launder a backwards market clock or provider timestamp',()=>{
 for(const bad of [frame(2,2),frame(2,3,AT-1)]){const b=new SequencedBooks();b.apply(frame(1));assert.equal(b.apply(bad).ok,false);assert.equal(b.current(TICKER,AT+10,100),null);}
});
test('expiry before first POST does not permit immediate reuse before reserve release is verified',()=>{
 let state=initialLifecycle(ACCOUNT,POLICY,'7');state=transition(state,event('PLAN',AT+5,{plan:plan()},1)).state;
 state=transition(state,event('TICK',AT+4000,{latestDecisionDigest:null,quoteStillValuable:false},2)).state;
 assert.equal(state.order,null);assert.equal(state.phase,'AWAITING_FLAT');assert.equal(state.lastTerminalAtMs,AT+4000);
 assert.throws(()=>transition(state,event('PLAN',AT+5000,{plan:plan(AT+5000)},3)),/entry_before_reserve_release/);
 state=transition(state,event('RECONCILED_FLAT',AT+5000,{accountBinding:ACCOUNT,policyHash:POLICY,fence:'7',openOrders:0,quantityHundredths:0,reservedMicros:'0',observedAtMs:AT+5000,proofDigest:'f'.repeat(64)},4)).state;
 assert.equal(transition(state,event('PLAN',AT+6000,{plan:plan(AT+6000)},5)).state.phase,'PLANNED');
});

test('reconnecting rebuilds every market without comparing the previous connection clocks',()=>{
 const b=new SequencedBooks(),second=TICKER+'-SECOND';b.apply(frame(1,100));const other=frame(2,500);other.frame.msg.market_ticker=second;b.apply(other);
 const firstNew=frame(1,3);firstNew.connection='new';assert.equal(b.apply(firstNew).ok,true);assert.equal(b.current(second,AT+5,100),null);
 const secondNew=frame(2,4);secondNew.connection='new';secondNew.frame.msg.market_ticker=second;
 assert.equal(b.apply(secondNew).ok,true);assert.equal(b.current(second,AT+5,100)?.clock,4);
});
test('deltas cannot repeat the snapshot clock; repeated clocks between subsequent deltas are retained',()=>{
 const b=new SequencedBooks();b.apply(frame(1,3));
 const delta:BookEnvelope={connection:'test',receivedAtMs:AT+2,updateIntervalMs:0,frame:{type:'orderbook_delta',sid:1,seq:2,sending_ts_ms:AT,
  msg:{market_ticker:TICKER,clock:3,side:'yes',price_dollars:'0.4900',delta_fp:'0.50'}}};
 assert.equal(b.apply(delta).ok,false);assert.equal(b.current(TICKER,AT+5,100),null);
 b.apply(frame(3,4));delta.frame.seq=4;delta.receivedAtMs=AT+4;delta.frame.msg.clock=5;assert.equal(b.apply(delta).ok,true);
 delta.frame.seq=5;delta.receivedAtMs=AT+5;assert.equal(b.apply(delta).ok,true);assert.equal(b.current(TICKER,AT+6,100)?.yesBids[0]?.quantityHundredths,200);
});
test('a conflated subscription cannot be interpreted as a complete real-time book',()=>{
 const b=new SequencedBooks();assert.equal(b.apply({...frame(1),updateIntervalMs:1000} as never).ok,false);assert.equal(b.current(TICKER,AT+2,100),null);
});
