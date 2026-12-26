// Process-local synthetic connector only. No service calls, keys or network.
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';
const file=new URL('./renewal-proof-host.review.ts',import.meta.url);
const hooks=registerHooks({resolve(name,ctx,next){
 if(ctx.parentURL===file.href){
   assert.equal(name,'./renewal-observer.review');
   return {shortCircuit:true,url:'data:text/javascript,'+
     encodeURIComponent('export const connectRestrictedHandoff=(proof,input)=>proof.connect(input)')};
 }
 return next(name,ctx);
}});
const {prepareRenewalProofHost}=await import(file.href).finally(()=>hooks.deregister());
const spki='302a300506032b6570032100'+'2'.repeat(64),digest='1'.repeat(64);
const observation={status:'OBSERVATION_ONLY',authority:'NONE'};
function setup(fault=''){
 const trace=[];
 const proof={async connect(input){
   trace.push('connect');
   assert.ok(Object.isFrozen(input));
   if(fault==='unavailable')throw Error('private input');
   const close=async()=>{trace.push('close');if(fault==='close')throw Error('private input')};
   return {
     spki:fault==='key'?'malformed':spki,close,
     async observe(...args){
       try{
         trace.push('observe');assert.deepEqual(args,[digest]);
         if(fault==='expired')throw Error('private input');
         return fault==='bad'?{status:'unconfirmed'}:{...observation,raw:'private input'};
       }finally{await close()}
     }
   };
 }};
 return {trace,open:()=>prepareRenewalProofHost(proof,{revision:'a'.repeat(40)})};
}

test('only independently matched public key and approved digest reach the one-shot observer',async()=>{
 const x=setup(),host=await x.open();
 assert.equal(host.spki,spki);assert.equal(host.authority,'NONE');assert.ok(Object.isFrozen(host));
 assert.deepEqual(x.trace,['connect']);
 const result=host.observe(spki,digest);
 await assert.rejects(host.observe(spki,digest),/observer_spent/);
 assert.deepEqual(await result,observation);await host.close();
 assert.deepEqual(x.trace,['connect','observe','close']);
});
test('invalid key or digest, or cancellation closes without an observation',async()=>{
 for(const args of [['wrong',digest],[spki,''],[spki,{}],null]){
   const x=setup(),host=await x.open();
   if(args)await assert.rejects(host.observe(...args),/^Error: renewal_review_scope_required$/);
   await host.close();
   await assert.rejects(host.observe(spki,digest),/observer_spent/);
   assert.deepEqual(x.trace,['connect','close']);
 }
});
test('connector or key failure is classified and cannot supply a ready host',async()=>{
 for(const key of ['unavailable','key']){
   const x=setup(key);await assert.rejects(x.open(),/^Error: renewal_proof_host_unavailable$/);
   if(key==='key')assert.deepEqual(x.trace,['connect','close']);
 }
});
test('expired, unconfirmed and lost replies fail closed without exposing internals',async()=>{
 for(const key of ['expired','bad','close']){
   const x=setup(key),host=await x.open();
   await assert.rejects(host.observe(spki,digest),/^Error: renewal_observation_unconfirmed_no_retry$/);
   await assert.rejects(host.observe(spki,digest),/observer_spent/);
   assert.deepEqual(x.trace,['connect','observe','close']);
 }
});
