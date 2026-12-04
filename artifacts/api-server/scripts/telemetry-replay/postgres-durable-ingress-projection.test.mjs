import test from 'node:test';import assert from 'node:assert/strict';
import {projectCommittedWindow as run,MAX_ROWS} from './postgres-durable-ingress-projection.mjs';
const conf={enableCommittedProjection:true}, window={from:100,to:200};
const scope={account:'a',owner:'oa',generation:2,activatedAt:98,active:true,continuityProven:true};
const a={...scope,id:'a1',digest:'a'.repeat(64),observedAt:150,kind:'QUALIFIED_SOURCE'};
const b={...scope,id:'b2',digest:'b'.repeat(64),observedAt:180,kind:'LINKED_INTENT',sourceId:'a1'};
function reader(rows=[a,b],sc=scope){
 let acked=0,scans=0,previous=[];
 return {get scanned(){return scans},get acked(){return acked},readBoundedSnapshot:async query=>{
  scans++;assert.deepEqual(query,{...window,limit:MAX_ROWS+1});return {scope:sc,rows};},ackExactActiveScope:async x=>{
  acked++;assert.deepEqual(x.scope,{account:'a',owner:'oa',generation:2});previous=x.records;return true;},get previous(){return previous}};
}
test('default off before any read; no advisory completion',async()=>{const p=reader();assert.equal((await run({},window,p)).reason,'disabled');assert.equal(p.scanned,0);assert.equal(p.acked,0);});
test('scoped idempotent manifest survives late committed row under earlier ID',async()=>{
 const rows=[b],p=reader(rows);const first=await run(conf,window,p);assert.equal(first.status,'COMMITTED_EVIDENCE_ONLY');assert.equal(first.completeAdvisory,false);
 rows.unshift(a,a);const next=await run(conf,window,p);assert.equal(next.manifest.length,2);assert.deepEqual((await run(conf,window,p)).manifest,next.manifest);
});
test('cross-owner, pre-activation, no continuity, conflicts and overflow deny without sink',async()=>{
 const cases=[reader([{...a,owner:'ob'}]),reader([a],{...scope,activatedAt:101}),reader([a],{...scope,continuityProven:false}),reader([a,{...a,digest:'b'.repeat(64)}]),reader(Array.from({length:MAX_ROWS+1},()=>a))];
 for(const p of cases){assert.equal((await run(conf,window,p)).status,'REFUSED');assert.equal(p.acked,0);}
});
test('active scope change at sink refuses without manifest',async()=>{
 const p=reader();p.ackExactActiveScope=async()=>false;assert.equal((await run(conf,window,p)).manifest,null);
});