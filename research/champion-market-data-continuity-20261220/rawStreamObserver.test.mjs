import test from 'node:test';
import assert from 'node:assert/strict';
import {RawStreamObserver} from './rawStreamObserver.mjs';
const t={ticker:'KXBTC15M-FIXTURE-00',openMs:10000,closeMs:910000};
function rig(){
 let now=11000;const x=new RawStreamObserver(()=>now);
 const epoch=x.start(t,{lifecycleSid:2,bookSid:3});
 const frame=(type,sid,seq,msg,sent=now)=>x.onFrame(epoch,{type,sid,seq,msg,sending_ts_ms:sent},now);
 const life=(n=1,extra={})=>frame('market_lifecycle_v2',2,n,{market_ticker:t.ticker,exchange_index:2,open_ts:10,close_ts:910,event_type:'activated',floor_strike:25000,strike_type:'greater_or_equal',...extra});
 const snap=()=>frame('orderbook_snapshot',3,10,{market_ticker:t.ticker,clock:1,yes_dollars_fp:[['0.4700','30.00']],no_dollars_fp:[['0.4800','30.00']]},10990);
 const delta=(seq,clock,qty='1.00',provider=10995)=>frame('orderbook_delta',3,seq,{market_ticker:t.ticker,clock,ts_ms:provider,side:'no',price_dollars:'0.4800',delta_fp:qty});
 return {x,life,snap,delta,frame,at:value=>{now=value}};
}
test('raw active lifecycle and complete book recover without an HTTP poll',async()=>{const r=rig();assert.equal(r.life(),true);r.snap();r.delta(11,2);const a=await r.x.observe(()=>assert.fail('unexpected REST poll'));assert.equal(a.source,'STREAM');assert.equal(a.book.upOffer,.52);assert.equal(a.book.observedAtMs,10990);assert.equal(a.book.bookSequence,10);assert.equal(a.executionAuthority,'NONE')});
test('an unconfirmed book frame alone cannot qualify',async()=>{const r=rig();r.life();r.snap();assert.equal((await r.x.observe(()=>null)).ready,false)});
test('unrelated lifecycle sequence loss invalidates full book before filtering',async()=>{const r=rig();r.life();r.snap();r.delta(11,2);assert.equal(r.life(3,{market_ticker:'OTHER'}),false);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('same-clock deltas are held until higher clock, with no refreshed timestamp',async()=>{const r=rig();r.life();r.snap();r.delta(11,2);r.delta(12,2,'2.00');assert.equal((await r.x.observe(()=>null)).book.bookSequence,10);r.delta(13,3);const a=await r.x.observe(()=>null);assert.equal(a.book.bookSequence,12);assert.equal(a.book.observedAtMs,10995)});
test('a partial active payload cannot preserve status or refresh its clock',async()=>{const r=rig();r.life();r.snap();r.delta(11,2);assert.equal(r.life(2,{event_type:'metadata_updated',floor_strike:undefined}),false);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('deactivation refuses even while a fresh complete book exists',async()=>{const r=rig();r.life();r.snap();r.delta(11,2);r.life(2,{event_type:'deactivated'});assert.equal((await r.x.observe(()=>assert.fail('do not overwrite deactivation'))).ready,false)});
test('active strike change refuses until exact resubscription',async()=>{const r=rig();r.life();r.snap();r.delta(11,2);assert.equal(r.life(2,{event_type:'metadata_updated',floor_strike:25001}),false);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('a book gap or negative reconstruction cannot mint new depth',async()=>{for(const kind of ['gap','depth']){const r=rig();r.life();r.snap();assert.equal(kind==='gap'?r.delta(12,2):r.delta(11,2,'-100.00'),false);assert.equal((await r.x.observe(()=>null)).ready,false)}});

test('global milestone and unrelated finalized messages advance sequence without clearing views',async()=>{
 const r=rig();r.life();r.snap();r.delta(11,2);
 assert.equal(r.frame('milestone_updated',2,2,{milestone_id:'fixture'}),true);
 assert.equal(r.frame('event_finalized',2,3,{event_ticker:'OTHER'}),true);
 assert.equal(r.frame('market_lifecycle_v2',2,4,{event_type:'metadata_updated',market_ticker:t.ticker,strike_type:'greater_or_equal',floor_strike:25000,cap_strike:null}),true);
 const a=await r.x.observe(()=>null);assert.equal(a.source,'STREAM');assert.equal(a.meta.observedAtMs,11000);
});
test('no-repeat-fields metadata without active evidence never proves readiness',async()=>{
 const r=rig();assert.equal(r.frame('market_lifecycle_v2',2,1,{event_type:'metadata_updated',market_ticker:t.ticker,strike_type:'greater_or_equal',floor_strike:25000,cap_strike:null}),true);
 r.snap();r.delta(11,2);assert.equal((await r.x.observe(()=>null)).ready,false);
});
test('same-event finalization clears both views',async()=>{
 const r=rig();r.life();r.snap();r.delta(11,2);
 assert.equal(r.frame('event_finalized',2,2,{event_ticker:'KXBTC15M-FIXTURE'}),false);
 assert.equal((await r.x.observe(()=>null)).ready,false);
});
for(const duration of [120,240])test('quiet lifecycle with fresh books and failed REST: '+duration+' seconds is not continuous coverage',async()=>{
 const r=rig();r.life();r.snap();r.delta(11,2);let ready=0;
 for(let second=1;second<=duration;second++){
   const now=11000+1000*second;r.at(now);r.delta(11+second,2+second,'1.00',now-1);
   if(second===4)r.frame('milestone_updated',2,2,{milestone_id:'fixture'});
   if((await r.x.observe(()=>null)).ready)ready++;
 }
 assert.equal(ready,5);
});
