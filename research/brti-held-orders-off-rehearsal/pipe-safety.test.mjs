/** Synthetic, orders-off pipe invariants. Apply rehearsal.patch first.
 * No signer, account data, sockets or production database is used. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeOrdersOffBrtiPipe} from '../../artifacts/api-server/src/lib/strata/brtiRehearsalPipe.mts';
const NOW=Date.parse('2026-12-04T18:00:00Z');
function setup(){let now=NOW;const b=makeOrdersOffBrtiPipe(false,()=>now);return {b,tick(n=1){now+=n;},get now(){return now;}};}
const session=(b,sid=1)=>b.accept(JSON.stringify({kind:'SESSION',sid}));
function frame(now,seq=1,sid=1){const source=now-70,value='100100';return {kind:'FRAME',receivedAtMs:now,frame:{type:'cfbenchmarks_value_5hz',sid,seq,sending_ts_ms:now-10,msg:{index_id:'BRTI',source_ts_ms:source,received_at:now-30,value_usd:value,data:JSON.stringify({id:'BRTI',type:'value',time:source,value})}}};}
test('orders-enabled construction rejected',()=>assert.throws(()=>makeOrdersOffBrtiPipe(true),/ORDERS_OFF_REQUIRED/));
test('no session cannot produce a quote',async()=>{const {b}=setup();await assert.rejects(b.nextFrame(),/BRTI_UNAVAILABLE/);});
test('cached pre-request frame is never replayed',async()=>{const s=setup();session(s.b);assert.equal(s.b.accept(JSON.stringify(frame(s.now))),true);s.tick();let resolved=false;const promise=s.b.nextFrame().then(x=>{resolved=true;return x;});await Promise.resolve();assert.equal(resolved,false);s.tick();s.b.accept(JSON.stringify(frame(s.now,2)));assert.equal((await promise).frame.seq,2);s.b.close();});
test('disconnect rejects pending readers and revokes old session',async()=>{const {b}=setup();session(b);const p=b.nextFrame();const check=assert.rejects(p,/BRTI_UNAVAILABLE/);assert.equal(b.accept(JSON.stringify({kind:'LOST'})),true);await check;await assert.rejects(b.nextFrame(),/BRTI_UNAVAILABLE/);});
test('restart clears reader and accepts only new-session frames',async()=>{const s=setup();session(s.b);const p=s.b.nextFrame();const reject=assert.rejects(p,/BRTI_UNAVAILABLE/);session(s.b,2);await reject;s.tick();const next=s.b.nextFrame();s.b.accept(JSON.stringify(frame(s.now,1,2)));assert.equal((await next).frame.sid,2);s.b.close();});
const malformed=[
 ['wrong subscription',x=>{x.frame.sid=2;}],
 ['future receipt',x=>{x.receivedAtMs=NOW+1;}],
 ['missing sequence',x=>{delete x.frame.seq;}],
 ['sending clock after receipt',x=>{x.frame.sending_ts_ms=NOW+1;}],
 ['provider clock after upstream',x=>{x.frame.msg.source_ts_ms=NOW;}],
 ['wrong index',x=>{x.frame.msg.index_id='OTHER';}],
];
for(const [name,change] of malformed)test(name+' fails closed',async()=>{const {b}=setup();session(b);const f=frame(NOW);change(f);assert.equal(b.accept(JSON.stringify(f)),false);await assert.rejects(b.nextFrame(),/BRTI_UNAVAILABLE/);});
for(const [name,seq,advance] of [['sequence gap',3,1],['sequence replay',1,1],['duplicate source',2,0]])test(name+' requires new session',async()=>{const s=setup();session(s.b);assert.equal(s.b.accept(JSON.stringify(frame(s.now))),true);s.tick(advance);assert.equal(s.b.accept(JSON.stringify(frame(s.now,seq))),false);await assert.rejects(s.b.nextFrame(),/BRTI_UNAVAILABLE/);});
test('malformed and over-limit frames clear session',async()=>{const {b}=setup();session(b);assert.equal(b.accept('{'),false);await assert.rejects(b.nextFrame(),/BRTI_UNAVAILABLE/);session(b);assert.equal(b.accept('x'.repeat(32769)),false);await assert.rejects(b.nextFrame(),/BRTI_UNAVAILABLE/);});
test('cancelled read never survives to a later frame',async()=>{const s=setup();session(s.b);const c=new AbortController();const p=s.b.nextFrame(c.signal);const rejected=assert.rejects(p,/BRTI_UNAVAILABLE/);c.abort();await rejected;const next=s.b.nextFrame();s.tick();s.b.accept(JSON.stringify(frame(s.now)));assert.equal((await next).frame.seq,1);s.b.close();});
