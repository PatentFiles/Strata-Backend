// Process-local synthetic modules only. No database, service, environment or network.
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const file=new URL('./renewal-coordinate.review.ts',import.meta.url);
const mocks=new Map([
 ['./renewal-journal.review','export const openRenewalJournal=()=>{throw Error("unexpected disk access")}'],
 ['./renewal-wire.review','export const channel=(db,pin,observer)=>db.channel(pin,observer)'],
 ['./renew-reconcile.review',`
   export const previewConnectedHandoff=(db,...args)=>db.preview(...args);
   export const reviewStoppedRenewal=(db,...args)=>db.review(...args);
   export const finishReviewedHandoff=(db,...args)=>db.finish(...args);
 `]
]);
const hooks=registerHooks({resolve(name,ctx,next){
 if(ctx.parentURL===file.href){
   assert.ok(mocks.has(name),'unexpected dependency');
   return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(mocks.get(name))};
 }
 return next(name,ctx);
}});
const {prepareStoppedRenewal,readBackStoppedRenewal}=await import(file.href).finally(()=>hooks.deregister());
const digest='b'.repeat(64),nonce='0aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const none={kind:'CONFIRMED_STOPPED',authority:'NONE'};
const bad=()=>{throw Error('private database details')};
function setup(){
 const trace=[],fault={};
 let committed=false,reference;
 const incident={revision:'a'.repeat(40)},pin={spki:'local-test'};
 function link(id){return {
   getTransactionStatus:()=>fault.busy?'T':'I',
   async channel(b,observer){assert.equal(observer,false);assert.equal(b.spki,'local-test');if(fault.channel)bad()},
   async query(sql,args){
     assert.match(sql,/^SELECT pg_backend_pid/);assert.deepEqual(args,[digest]);
     return {rowCount:1,rows:[{backend:fault.duplicate?10:id,approved:!fault.denied,
       account:'strata-account-'+(fault.cross&&id===20?'d':'c').repeat(24)}]};
   },
   async preview(p,b){assert.equal(id,10);trace.push('preview');if(fault.preview)bad();return {kind:'PREVIEW',digest}},
   async review(p,b,action,ref){
     assert.ok(Object.isFrozen(b)&&Object.isFrozen(p));assert.equal(p.revision,'a'.repeat(40));
     trace.push(action);
     if(action==='readback'){
       assert.equal(id,20);assert.equal(ref,nonce);
       if(!committed||fault.unconfirmed)bad();
       return fault.unknown?{kind:'UNKNOWN'}:none;
     }
     assert.equal(id,10);assert.equal(action,'challenge');
     if(fault.challenge)bad();
     return {kind:'CHALLENGE',digest:fault.drift?'a'.repeat(64):digest,nonce:fault.malformed?'bad':nonce};
   },
   async finish(p,b,plan,idempotency){
     assert.equal(id,10);trace.push('consume');assert.equal(reference.nonce,nonce);
     assert.equal(plan,digest);assert.equal(idempotency,nonce);
     if(fault.expired)bad();
     committed=true;
     if(fault.lost)bad();
     return {kind:'READBACK_REQUIRED',authority:'NONE'};
   }
 }}
 const journal={
   async reserve(attempt){trace.push('reserve');assert.deepEqual(attempt,{digest,operatorPid:10});return !fault.reserve},
   async record(ref){trace.push('record');assert.ok(Object.isFrozen(ref));reference=ref;if(fault.journal)bad();return true}
 };
 const writer=link(10),reader=link(20);
 return {trace,fault,journal,writer,reader,pin,incident,reference:()=>reference,
   preview:()=>prepareStoppedRenewal(writer,incident,pin)};
}

test('explicit digest, separate managed sessions, immutable plan, durable reference and independent readback',async()=>{
 const x=setup(),p=await x.preview();
 assert.deepEqual(x.trace,['preview']);assert.ok(Object.isFrozen(p));assert.equal(p.authority,'NONE');
 x.pin.spki='changed';x.incident.revision='changed';
 const run=p.run(x.reader,digest,x.journal);
 await assert.rejects(p.run(x.reader,digest,x.journal),/^Error: renewal_attempt_spent$/);
 assert.deepEqual(await run,none);
 assert.deepEqual(x.trace,['preview','reserve','challenge','record','consume','readback']);
 assert.equal(JSON.stringify(p).includes(nonce),false);
});
test('no mutation before independent approval, exact sessions and reservation',async()=>{
 for(const key of ['same','cross','denied','duplicate','mismatch','channel','busy','reserve']){
   const x=setup(),p=await x.preview();x.fault[key]=true;
   await assert.rejects(p.run(key==='same'?x.writer:x.reader,key==='mismatch'?'e'.repeat(64):digest,x.journal),
     /^Error: renewal_(approval_or_session_refused|journal_unconfirmed_no_retry)$/);
   assert.equal(x.trace.includes('challenge'),false);
 }
});
test('preview, challenge or journal uncertainty cannot silently retry or consume',async()=>{
 const fail=setup();fail.fault.preview=true;
 await assert.rejects(fail.preview(),/^Error: renewal_preview_refused$/);
 for(const key of ['challenge','drift','malformed','journal']){
   const x=setup(),p=await x.preview();x.fault[key]=true;
   await assert.rejects(p.run(x.reader,digest,x.journal),/^Error: renewal_(challenge|journal)_unconfirmed_no_retry$/);
   await assert.rejects(p.run(x.reader,digest,x.journal),/attempt_spent/);
   assert.equal(x.trace.includes('consume'),false);
 }
});
test('lost commit reply resolves only via separate confirmed readback',async()=>{
 const x=setup(),p=await x.preview();x.fault.lost=true;
 assert.deepEqual(await p.run(x.reader,digest,x.journal),none);
 assert.deepEqual(x.trace.slice(-2),['consume','readback']);
});
test('expired, absent or ambiguous result remains unconfirmed. Recovery only reads',async()=>{
 for(const key of ['expired','unknown','unconfirmed']){
   const x=setup(),p=await x.preview();x.fault[key]=true;
   await assert.rejects(p.run(x.reader,digest,x.journal),/^Error: renewal_outcome_unconfirmed_read_back_only$/);
   await assert.rejects(readBackStoppedRenewal(x.writer,x.incident,x.pin,x.reference()),/read_back_only/);
   x.fault[key]=false;
   const result=readBackStoppedRenewal(x.reader,x.incident,x.pin,x.reference());
   if(key==='expired')await assert.rejects(result,/read_back_only/);else assert.deepEqual(await result,none);
   assert.deepEqual(x.trace.slice(-3),['consume','readback','readback']);
 }
});
