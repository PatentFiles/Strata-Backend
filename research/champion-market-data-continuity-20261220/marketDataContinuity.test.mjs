import test from 'node:test';
import assert from 'node:assert/strict';
import {ObservationContinuity} from './marketDataContinuity.mjs';
const t={ticker:'KXBTC15M-FIXTURE-00',openMs:10000,closeMs:910000};
function rig(){
 let now=11000;const x=new ObservationContinuity(()=>now);x.reset(t);
 const seed=(stream,seq,opts={},ticker=t.ticker,epoch=x.epoch)=>x.consume({epoch,stream,sequence:seq,ticker,value:{...t,observedAtMs:now,exchangeIndex:2,status:'active',strike:25000,strikeType:'greater_or_equal',result:null,complete:true,...opts}});
 const rest=()=>({meta:{...t,observedAtMs:now,exchangeIndex:2,status:'active',strike:25000,strikeType:'greater_or_equal',result:null},book:{...t,observedAtMs:now,exchangeIndex:2,complete:true}});
 return {x,seed,rest,at:n=>{now=n}};
}
test('both stream views keep observing without REST',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',30);const a=await r.x.observe(()=>assert.fail('REST should not be used'));assert.equal(a.source,'STREAM');assert.equal(a.executionAuthority,'NONE')});
test('global lifecycle increments before ticker filter',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('lifecycle',4,{},'OTHER');r.seed('lifecycle',5);r.seed('book',30);assert.equal((await r.x.observe(()=>null)).source,'STREAM')});
test('book recovery cannot cover missed lifecycle update',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',1);r.seed('lifecycle',5,{},'OTHER');r.seed('book',2);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('reconnect invalidates both views and ignores old epoch',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',1);const old=r.x.epoch;r.x.disconnected(old);assert.equal(r.seed('lifecycle',4,{},t.ticker,old),false);r.seed('book',2);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('same-ticker deactivation cannot be mistaken for active',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',1);r.seed('lifecycle',4,{status:'inactive'});assert.equal((await r.x.observe(()=>null)).ready,false)});
test('fresh REST requires paired exact identity, timestamp, full book',async()=>{const r=rig();assert.equal((await r.x.observe(r.rest)).source,'REST');const b=rig();assert.equal((await b.x.observe(()=>({...b.rest(),book:{...b.rest().book,complete:false}}))).ready,false)});
test('old stream evidence is not retimestamped',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',1);r.at(16001);assert.equal((await r.x.observe(()=>null)).ready,false)});
test('bounded REST never creates concurrent retries',async()=>{const r=rig();let resolve;const first=r.x.observe(()=>new Promise(ok=>resolve=ok));assert.equal((await r.x.observe(()=>assert.fail())).reason,'REST_IN_FLIGHT');await Promise.resolve();resolve(null);await first;assert.equal((await r.x.observe(()=>assert.fail())).reason,'REST_COOLDOWN')});
test('late REST response cannot survive epoch change',async()=>{const r=rig();let resolve;const first=r.x.observe(()=>new Promise(ok=>resolve=ok));await Promise.resolve();r.x.reset(t);resolve(r.rest());assert.equal((await first).ready,false)});
test('steady transport does not keep expired market alive',async()=>{const r=rig();r.at(t.closeMs);r.seed('book',1);r.seed('lifecycle',3);assert.equal((await r.x.observe(()=>assert.fail())).reason,'NO_ACTIVE_WINDOW')});
test('provider backoff blocks requests but not a complete stream',async()=>{const r=rig();await r.x.observe(()=>({retryAfterMs:30000}));assert.equal((await r.x.observe(()=>assert.fail())).reason,'REST_COOLDOWN');r.seed('lifecycle',3);r.seed('book',1);assert.equal((await r.x.observe(()=>assert.fail())).source,'STREAM')});
test('HOLDBACK frames never gain observation authority',async()=>{const r=rig();r.seed('lifecycle',2);r.seed('book',4,{complete:false});assert.equal((await r.x.observe(()=>null)).ready,false)});
test('deactivation vetoes a conflicting REST response without a read',async()=>{const r=rig();r.seed('lifecycle',2,{status:'inactive'});assert.equal((await r.x.observe(()=>assert.fail('must not overwrite deactivation'))).reason,'LIFECYCLE_CONFLICT')});
test('cancel-ignoring transport holds the single-flight gate until it actually settles',async()=>{const r=rig(),stop=new AbortController();let resolve;const first=r.x.observe(()=>new Promise(ok=>resolve=ok),stop.signal);await Promise.resolve();stop.abort();assert.equal((await first).reason,'WINDOW_CHANGED_OR_ABORTED');assert.equal((await r.x.observe(()=>assert.fail('no overlapping REST'))).reason,'REST_IN_FLIGHT');resolve(null);await new Promise(setImmediate);assert.equal((await r.x.observe(r.rest)).source,'REST')});

test('future or regressed stream clocks invalidate the epoch',async()=>{const r=rig();r.seed('lifecycle',3);r.seed('book',1);assert.equal(r.seed('book',2,{observedAtMs:20000}),false);r.at(20000);assert.equal((await r.x.observe(()=>null)).ready,false);const b=rig();b.seed('lifecycle',1);assert.equal(b.seed('lifecycle',2,{observedAtMs:10999}),false)});


for(const [name,make,bookOptions,ready] of [
 ['fresh status',x=>({meta:x.meta,bookUnavailable:true}),{},true],
 ['metadata timeout',()=>{throw Error('metadata unavailable')},{},false],
 ['stale status',x=>({meta:{...x.meta,observedAtMs:16999},bookUnavailable:true}),{},false],
 ['wrong market',x=>({meta:{...x.meta,ticker:'KXBTC15M-OTHER-30'},bookUnavailable:true}),{},false],
 ['changed strike',x=>({meta:{...x.meta,strike:25001},bookUnavailable:true}),{},false],
 ['closed status',x=>({meta:{...x.meta,status:'closed'},bookUnavailable:true}),{},false],
 ['stale stream book',x=>({meta:x.meta,bookUnavailable:true}),{observedAtMs:11999},false],
 ['incomplete stream book',x=>({meta:x.meta,bookUnavailable:true}),{complete:false},false],
 ['conflicting REST book',x=>({meta:x.meta,book:{...x.book,ticker:'KXBTC15M-OTHER-30'},bookUnavailable:true}),{},false],
 ['untyped missing book',x=>({meta:x.meta}),{},false],
])test('split read recovery: '+name,async()=>{
 const r=rig();
 assert.equal(r.seed('lifecycle',1),true);
 r.at(17000);
 r.seed('book',10,bookOptions);
 const a=await r.x.observe(()=>make(r.rest()));
 assert.equal(a.ready,ready);
 assert.equal(a.executionAuthority,'NONE');
 if(ready){assert.equal(a.source,'REST_STATUS_STREAM_BOOK');assert.equal(a.meta.observedAtMs,17000);assert.equal(a.book.observedAtMs,17000);}
});
test('split read recovery cannot outlive its subscription epoch',async()=>{
 const r=rig();r.seed('lifecycle',1);r.at(17000);r.seed('book',10);
 const a=await r.x.observe(()=>{const {meta}=r.rest();r.x.disconnected(r.x.epoch);return {meta,bookUnavailable:true};});
 assert.equal(a.ready,false);assert.equal(a.executionAuthority,'NONE');
});


for(const [name,read,want] of [
 ['closed',r=>({...r.rest(),meta:{...r.rest().meta,status:'closed'}}),false],
 ['changed strike',r=>({...r.rest(),meta:{...r.rest().meta,strike:25001}}),false],
 ['settled result',r=>({...r.rest(),meta:{...r.rest().meta,status:'settled',result:'yes'}}),false],
 ['stale contradiction',r=>({...r.rest(),meta:{...r.rest().meta,status:'closed',observedAtMs:5000}}),true],
 ['wrong market',r=>({...r.rest(),meta:{...r.rest().meta,status:'closed',ticker:'KXBTC15M-OTHER-30'}}),true],
 ['agrees',r=>r.rest(),true],
 ['absent',()=>null,true],
])test('in-flight status and stream recovery: '+name,async()=>{
 const r=rig();
 const a=await r.x.observe(()=>{
   r.at(12000);r.seed('lifecycle',1);r.seed('book',10);
   return read(r);
 });
 assert.equal(a.ready,want);assert.equal(a.executionAuthority,'NONE');
 if(want){assert.equal(a.source,'STREAM');return;}
 assert.equal(a.reason,'LIFECYCLE_CONFLICT');
 r.at(13000);r.seed('lifecycle',2);r.seed('book',11);
 const held=await r.x.observe(()=>assert.fail('conflict held until reset'));
 assert.equal(held.reason,'LIFECYCLE_CONFLICT');
 r.x.reset(t);r.seed('lifecycle',1);r.seed('book',1);
 assert.equal((await r.x.observe(()=>assert.fail('fresh epoch is ready'))).ready,true);
});
