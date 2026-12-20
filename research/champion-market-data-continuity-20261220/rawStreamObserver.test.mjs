import test from 'node:test';
import assert from 'node:assert/strict';
import {RawStreamObserver} from './rawStreamObserver.mjs';
const t={ticker:'KXBTC15M-FIXTURE-00',openMs:10000,closeMs:910000};
function rig(){
 let now=11000;const x=new RawStreamObserver(()=>now);
 let epoch=x.start(t,{lifecycleSid:2,bookSid:3});
 const frame=(type,sid,seq,msg,sent=now)=>x.onFrame(epoch,{type,sid,seq,msg,sending_ts_ms:sent},now);
 const life=(n=1,extra={})=>frame('market_lifecycle_v2',2,n,{market_ticker:t.ticker,exchange_index:2,open_ts:10,close_ts:910,event_type:'activated',floor_strike:25000,strike_type:'greater_or_equal',...extra});
 const snap=()=>frame('orderbook_snapshot',3,10,{market_ticker:t.ticker,clock:1,yes_dollars_fp:[['0.4700','30.00']],no_dollars_fp:[['0.4800','30.00']]},10990);
 const delta=(seq,clock,qty='1.00',provider=10995)=>frame('orderbook_delta',3,seq,{market_ticker:t.ticker,clock,ts_ms:provider,side:'no',price_dollars:'0.4800',delta_fp:qty});
 return {x,life,snap,delta,frame,disconnect:()=>x.disconnect(epoch),restart:()=>{epoch=x.start(t,{lifecycleSid:2,bookSid:3});},at:value=>{now=value}};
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

const replacement=(r,seq,clock,yes,no)=>r.frame('orderbook_snapshot',3,seq,{
 market_ticker:t.ticker,clock,yes_dollars_fp:yes,no_dollars_fp:no,
});
const proven=async r=>{r.life();r.snap();r.delta(11,2);assert.equal((await r.x.observe(()=>null)).book.bookSequence,10);};
test('empty authoritative replacement revokes old depth immediately',async()=>{
 const r=rig();await proven(r);r.at(11100);
 assert.equal(replacement(r,12,3,[],[]),true);
 const a=await r.x.observe(()=>null);assert.equal(a.ready,false);assert.equal(a.book,undefined);
});
test('changed replacement withholds old price and retains new original clock once confirmed',async()=>{
 const r=rig();await proven(r);r.at(11100);
 assert.equal(replacement(r,12,3,[['0.4600','30.00']],[['0.4500','30.00']]),true);
 assert.equal((await r.x.observe(()=>null)).ready,false);
 r.at(12300);
 assert.equal(r.frame('orderbook_delta',3,13,{market_ticker:t.ticker,clock:4,ts_ms:12299,
   side:'no',price_dollars:'0.4500',delta_fp:'1.00'}),true);
 const a=await r.x.observe(()=>null);assert.equal(a.ready,true);assert.equal(a.book.bookSequence,12);
 assert.equal(a.book.upOffer,.55);assert.equal(a.book.observedAtMs,11100);assert.equal(a.book.confirmedAtMs,12300);
});
test('last opposing bid removal during same-clock group clears older confirmed book',async()=>{
 const r=rig();await proven(r);r.at(11100);
 assert.equal(r.delta(12,2,'-31.00',11099),true);
 assert.equal((await r.x.observe(()=>null)).ready,false);
 r.at(12300);assert.equal(r.delta(13,3,'2.00',12299),true);
 assert.equal((await r.x.observe(()=>null)).ready,false);
 r.at(13500);assert.equal(r.delta(14,4,'1.00',13499),true);
 const a=await r.x.observe(()=>null);assert.equal(a.ready,true);
 assert.equal(a.book.bookSequence,13);assert.equal(a.book.observedAtMs,12299);
});
test('one-sided replacement never reuses old quote or authorizes a side',async()=>{
 const r=rig();await proven(r);r.at(11100);
 assert.equal(replacement(r,12,3,[['0.4700','30.00']],[]),true);
 const a=await r.x.observe(()=>null);assert.equal(a.ready,false);assert.equal(a.executionAuthority,'NONE');
 r.at(12300);assert.equal(r.delta(13,4,'1.00',12299),true);
 assert.equal((await r.x.observe(()=>null)).ready,false);
 r.at(13500);assert.equal(r.delta(14,5,'1.00',13499),true);
 const b=await r.x.observe(()=>null);assert.equal(b.ready,true);assert.equal(b.book.bookSequence,13);
});
test('pending REST pair cannot revive depth across authoritative one-sided snapshot',async()=>{
 const r=rig();r.life();r.snap();
 let finish;const pending=r.x.observe(()=>new Promise(resolve=>{finish=resolve}));
 await Promise.resolve();assert.equal(typeof finish,'function');
 r.at(11100);assert.equal(replacement(r,11,2,[['0.4700','30.00']],[]),true);
 r.at(11110);const rest={meta:{...t,exchangeIndex:2,observedAtMs:11110,status:'active',strike:25000,strikeType:'greater_or_equal',result:null},
  book:{...t,exchangeIndex:2,observedAtMs:11110,complete:true,upOffer:.52,downOffer:.53}};
 finish(rest);const a=await pending;
 assert.equal(a.ready,false);assert.equal(a.reason,'BOOK_CHANGED_DURING_REST');
 assert.equal((await r.x.observe(()=>rest)).source,'REST');
});

test('explicit terminal-empty book prevents new REST and book revival until a fresh epoch',async()=>{
 const r=rig();await proven(r);r.at(11100);
 assert.equal(replacement(r,12,3,[],[]),true);
 let requests=0;const read=()=>{requests++;return {meta:{...t,exchangeIndex:2,observedAtMs:11100,status:'active',strike:25000,strikeType:'greater_or_equal',result:null},
  book:{...t,exchangeIndex:2,observedAtMs:11100,complete:true,upOffer:.52,downOffer:.53}};};
 const a=await r.x.observe(read);
 assert.equal(a.ready,false);assert.equal(a.reason,'TERMINAL_BOOK');assert.equal(requests,0);
 assert.equal(replacement(r,13,4,[['0.4700','30.00']],[['0.4800','30.00']]),false);
 assert.equal(r.delta(99,5,'1.00',11099),false);
 r.disconnect();
 assert.equal((await r.x.observe(read)).reason,'TERMINAL_BOOK');assert.equal(requests,0);
 r.at(t.closeMs);assert.equal((await r.x.observe(read)).reason,'NO_ACTIVE_WINDOW');assert.equal(requests,0);
});
test('terminal-empty snapshot prevents late matching REST pair from reviving quote',async()=>{
 const r=rig();r.life();r.snap();
 let finish;const pending=r.x.observe(()=>new Promise(resolve=>{finish=resolve}));
 await Promise.resolve();assert.equal(typeof finish,'function');
 r.at(11100);assert.equal(replacement(r,11,2,[],[]),true);
 r.at(11110);
 finish({meta:{...t,exchangeIndex:2,observedAtMs:11110,status:'active',strike:25000,strikeType:'greater_or_equal',result:null},
  book:{...t,exchangeIndex:2,observedAtMs:11110,complete:true,upOffer:.52,downOffer:.53}});
 const a=await pending;assert.equal(a.ready,false);assert.equal(a.reason,'TERMINAL_BOOK');
});
test('a fresh subscription epoch may establish new exact observations independently',async()=>{
 const r=rig();await proven(r);
 assert.equal(replacement(r,12,3,[],[]),true);
 assert.equal((await r.x.observe(()=>null)).reason,'TERMINAL_BOOK');
 r.restart();
 assert.equal((await r.x.observe(()=>null)).ready,false);
 r.life();r.snap();r.delta(11,2);
 const b=await r.x.observe(()=>null);assert.equal(b.source,'STREAM');assert.equal(b.book.bookSequence,10);assert.equal(b.executionAuthority,'NONE');
});
test('omitted side does not imply authoritative terminal-empty',async()=>{
 const r=rig();r.life();r.snap();
 r.at(11100);assert.equal(r.frame('orderbook_snapshot',3,11,{market_ticker:t.ticker,clock:2,yes_dollars_fp:[]}),true);
 const rest={meta:{...t,exchangeIndex:2,observedAtMs:11100,status:'active',strike:25000,strikeType:'greater_or_equal',result:null},
  book:{...t,exchangeIndex:2,observedAtMs:11100,complete:true,upOffer:.52,downOffer:.53}};
 assert.equal((await r.x.observe(()=>rest)).source,'REST');
});
