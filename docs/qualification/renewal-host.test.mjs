// No credentials, provider sessions, sockets, database clients or approvals.
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {lines,send,stopped,verifyManifest,scope,spki} from './renewal-host.mjs';
const disabled={NODE_ENV:'production',STRATA_OFFLINE_ORDERS_DISABLED:'true',
  LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
stopped(disabled);
for(const k of [...Object.keys(disabled),'DATABASE_URL','PGPASSWORD','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED','KALSHI_PRIVATE_KEY']){
 assert.throws(()=>stopped({...disabled,[k]:'incorrect'}));
}
const m={version:'STRATA_STOPPED_RENEWAL_BUILD_V2',tree:'b'.repeat(40),revision:'a'.repeat(40),source:'c'.repeat(64),
 operatorBundle:'d'.repeat(64),observerBundle:'e'.repeat(64),issuerBundle:'f'.repeat(64),schema:'0'.repeat(64),
 dirty:false,provenance:'git-at-build',activated:false,executionAuthority:'NONE'};
const hash=data=>createHash('sha256').update(data).digest('hex');
const data=JSON.stringify(m),manifest=hash(data);
assert.deepEqual(verifyManifest(data,m.revision,manifest),m);
assert.throws(()=>verifyManifest(data,m.tree,manifest));
assert.throws(()=>verifyManifest(data+' ',m.revision,manifest));
for(const change of [{activated:true},{executionAuthority:'ORDER'},{dirty:true},{provenance:'unknown'},{issuerBundle:undefined}]){
 const bad=JSON.stringify({...m,...change});assert.throws(()=>verifyManifest(bad,m.revision,hash(bad)));
}
const roles={proofLogin:'strata_api_login_20260101',proofOid:2,loginOid:3};
assert.equal(scope(m,roles).login,'strata_renewal_delivery_v1');
for(const change of [{proofLogin:'postgres'},{proofOid:3},{proofOid:0},{loginOid:-1}]){
 assert.throws(()=>scope(m,{...roles,...change}));
}
assert.ok(!spki(m.source));
const channel=new PassThrough(),pipe=lines(channel);
await send(channel,'PIN first');
await send(channel,'LISTENING second');
assert.equal(await pipe.read(1000),'PIN first');
assert.equal(await pipe.read(1000),'LISTENING second');
await assert.rejects(send(channel,'ONE\nTWO'));
await assert.rejects(pipe.read(10));pipe.close();channel.destroy();
for(const [file,args] of [['renewal-observe',['once',m.revision,manifest,'bogus']],['renewal-manage',['renew','/nonexistent']]]){
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('./'+file+'.mjs',import.meta.url)),...args],
  {env:disabled,stdio:['ignore','pipe','pipe'],timeout:3000,encoding:'utf8'});
 assert.equal(r.status,1);assert.equal(r.stdout,'');assert.match(r.stderr,/^renewal_(observer_unavailable|configuration_refused)\n$/);
}
console.log('PASS stopped switches, release, roles, channel framing, timeout, private-only startup');

import {registerHooks} from 'node:module';
const file=new URL('./renewal-delivery.review.ts',import.meta.url);
const hook=registerHooks({resolve(name,ctx,next){
 if(ctx.parentURL===file.href){
   assert.equal(name,'./renewal-wire.review');
   return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
    'export const digest=()=>true,channel=async db=>db.check(),must=(ok,msg)=>{if(!ok)throw Error(msg)},authenticated=()=>false')};
 }
 return next(name,ctx);
}});
const {waitForChallenge}=await import(file.href).finally(()=>hook.deregister());
const plan='3'.repeat(64),nonce='0fe88ced-7882-4b31-bc7c-88537b6bfb38';
function inbox(bad){
 const trace=[];
 return {trace,check(){trace.push('verified');return 'pin'},
   getTransactionStatus:()=>bad==='busy'?'T':'I',
   async query(){
    trace.push('select');
    if(bad==='failed')throw Error('inbox_refused');
    if(bad==='present'||trace.includes('listening'))return {rowCount:1,rows:[{plan,nonce}]};
    return {rowCount:0,rows:[]};
   }};
}
for(const fault of ['present','busy','failed']){
 const db=inbox(fault);
 await assert.rejects(waitForChallenge(db,{},plan,async()=>{db.trace.push('listening')}));
 assert.deepEqual(db.trace,['verified','select']);
}
const db=inbox();
assert.equal(await waitForChallenge(db,{},plan,async()=>{db.trace.push('listening')}),nonce);
assert.deepEqual(db.trace,['verified','select','listening','select']);
console.log('PASS observer readiness requires an authenticated, idle, empty inbox');
