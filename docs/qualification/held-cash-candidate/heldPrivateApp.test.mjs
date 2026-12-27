// Synthetic owner proof, pool and mount. No sockets or account operations.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
const base='../../../artifacts/api-server/src/';
const original=new URL(base+'lib/strata/directRoundingReviewEvidence.ts?original',import.meta.url).href;
const {sha256,policyDigest}=await import(original);
const {stagedService}=await import(base+'direct-review/stagedService.ts');
const sha='8'.repeat(40),source='9'.repeat(64),owner=randomUUID(),account='strata-account-'+'f'.repeat(24);
const signer='2'.repeat(64),verification='3'.repeat(64),observedAtMs=Date.now()-1000;
const facts={observedAtMs,ok:true,balanceResponseDigest:'a'.repeat(64),keyMetadataDigest:'b'.repeat(64)};
const diagnostic=Object.freeze({...facts,deploymentId:randomUUID(),diagnosticSha:'c'.repeat(40),
 receiptDigest:sha256(JSON.stringify({kind:'DIRECT_SCOPE_REVIEW_ONLY_V1',executionAuthority:'NONE',
  accountId:account,subaccount:1,exchangeIndex:2,executionFingerprint:signer,verificationFingerprint:verification,...facts}))});
const scope=Object.freeze({runMode:true,custodyId:randomUUID(),binding:Object.freeze({mode:'OWNER_ONLY',...stagedService,
 diagnostic,documentationPolicyDigest:policyDigest,issuerRevision:sha,issuerSourceDigest:source})});
const enrolled=Object.freeze({scope,owner,account,executionFingerprint:signer,approvalCert:'d'.repeat(64),
 readerCert:'e'.repeat(64),validUntil:Date.now()+60000});
const build={provenance:'git-at-build',revision:sha,tree:'f'.repeat(40),sourceSha256:source,dirty:false,executionAuthority:'NONE'};
const doubles={
 'directRoundingReviewEvidence.ts':'export * from '+JSON.stringify(original)+';export const retainedDiagnostic=Object.freeze('+JSON.stringify(diagnostic)+')',
 'buildProvenance.ts':'export const BUILD_PROVENANCE='+JSON.stringify(build),
 'preflight.ts':'export const checkIssuerRoles=async(c,run,held)=>run&&held&&c.roles()',
 'supabaseAuth.ts':'export const remoteJwks=()=>({}),createStrataAccess=()=>({requireUser:()=>{}})',
 'service.ts':'export const reviewApp=(db,scope,keys,key,inspection,endpoints)=>Object.keys(endpoints)'
};
const hooks=registerHooks({load(url,ctx,next){
 const source=doubles[url.split('/').at(-1)];
 return source?{format:'module',shortCircuit:true,source}:next(url,ctx);
}});
const {createHeldReviewApp,createQueuedReviewApp}=await import('./heldPrivateApp.ts');
hooks.deregister();

const previous=process.env;
test.before(()=>{process.env={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha,
 RAILWAY_PROJECT_ID:stagedService.projectId,RAILWAY_ENVIRONMENT_ID:stagedService.environmentId,
 RAILWAY_SERVICE_ID:stagedService.serviceId,STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',
 STRATA_DIRECT_REVIEW_CUSTODY_ID:scope.custodyId,STRATA_DIRECT_HELD_CASH_SHA:sha}});
test.after(()=>{process.env=previous});
function setup(fault){
 let isolation=null;
 const evidence={kind:'DIRECT_ACCOUNT_OWNER_PREVIEW_V1',custodyId:scope.custodyId,
   serviceBinding:structuredClone(scope.binding),owner,accountId:account,executionFingerprint:signer,
   verificationFingerprint:verification,subaccount:1,exchangeIndex:2,connection:randomUUID(),provider:randomUUID(),
   previousGeneration:1,previewUntilMs:Date.now()+10000,evidenceValidUntilMs:enrolled.validUntil};
 if(fault==='owner')evidence.owner=randomUUID();
 if(fault==='account')evidence.accountId='strata-account-'+'b'.repeat(24);
 if(fault==='signer')evidence.executionFingerprint='0'.repeat(64);
 if(fault==='verification')evidence.verificationFingerprint='0'.repeat(64);
 if(fault==='binding')evidence.serviceBinding.issuerSourceDigest='1'.repeat(64);
 if(fault==='expired')evidence.evidenceValidUntilMs=Date.now()-1;
 if(fault==='window')evidence.evidenceValidUntilMs--;
 const c={claims:0,rolesChecked:0,sockets:0,rollbacks:0,
  roles(){this.rolesChecked++;return fault!=='permissions'},
  release(discard){this.discard=discard},
  async query(sql,params){
   if(/^BEGIN /.test(sql)){
    assert.equal(isolation,null);assert.match(sql,/READ ONLY$/);isolation=sql;return;
   }
   if(sql==='ROLLBACK'){assert.ok(isolation);isolation=null;this.rollbacks++;return}
   if(sql.includes('strata_held_cash_queue_v1(')){
    assert.match(sql,/pg_stat_ssl/);assert.match(sql,/has_function_privilege/);
    c.claims++;return {rows:[{ready:fault!=='queue'}]};
   }
   if(sql.startsWith('SELECT session_user'))return {rows:[{valid:true}]};
   if(sql.startsWith('SELECT private.strata_direct_run_gate_v2(')){
    assert.match(isolation,/READ COMMITTED/);assert.match(sql,/NULL::uuid,NULL::text,NULL::text/);
    assert.deepEqual(params,[scope.custodyId,JSON.stringify(scope.binding)]);
    return {rows:[{result:{evidence,ms:Date.now(),previewDigest:'a'.repeat(64)}}]};
   }
   assert.match(sql,/^SELECT private\.strata_held_stake_gate_v1/);assert.match(sql,/"action":"resolve"/);
   assert.match(isolation,/SERIALIZABLE/);assert.deepEqual(params,[scope.custodyId,JSON.stringify(scope.binding),owner]);
   return {rows:[{result:{owner,account:fault==='resolution'?'foreign':account,revision:2}}]};
  }
 };
 const run=()=>createHeldReviewApp({connect:async()=>c},enrolled,'synthetic',
  async(client,p)=>{assert.equal(client,c);assert.equal(p,enrolled);c.claims++;return fault!=='approval'},
  async()=>{c.sockets++;throw Error('unexpected reader invocation')});
 return {c,run};
}
test('both read-only preflights pass before exposing the private handlers',async()=>{
 const {c,run}=setup();
 assert.deepEqual(await run(),['current','preview','confirm']);
 assert.equal(c.claims,2);assert.equal(c.rolesChecked,2);assert.equal(c.discard,false);assert.equal(c.rollbacks,2);
 assert.equal(c.sockets,0);
});
for(const fault of ['permissions','approval','owner','account','binding','window','signer','verification','resolution']){
 test('preflight closes without mounting on '+fault,async()=>{
  const {c,run}=setup(fault);
  await assert.rejects(run());assert.equal(c.discard,true);assert.equal(c.sockets,0);
 });
}
test('refuses an order-enabled host before opening the issuer pool',async()=>{
 const {c,run}=setup();
 process.env.LIVE_EXECUTION_ENABLED='true';
 try{await assert.rejects(run(),/private_held_host_unavailable/);assert.equal(c.claims,0);assert.equal(c.rolesChecked,0)}
 finally{delete process.env.LIVE_EXECUTION_ENABLED}
});

const queuedEnv={STRATA_DIRECT_HELD_CASH_ENABLED:'true',STRATA_DIRECT_OWNER_RUN_SHA:sha,
 STRATA_DIRECT_CHAMPION_IOC_V2_SHA:sha};
async function queued(c,settings={},bound=scope){
 const saved=process.env;
 process.env={...saved,...queuedEnv,...settings};
 try{return await createQueuedReviewApp({connect:async()=>c},bound,'synthetic')}
 finally{process.env=saved}
}
test('queue host checks the restricted TLS role in both transactions before mounting',async()=>{
 const {c}=setup();
 assert.deepEqual(await queued(c),['current','preview','confirm']);
 assert.equal(c.claims,2);assert.equal(c.rolesChecked,2);assert.equal(c.discard,false);
 assert.equal(c.rollbacks,2);assert.equal(c.sockets,0);
});
for(const fault of ['permissions','queue','account','binding','expired','signer','verification','resolution']){
 test('queued owner editor rejects '+fault,async()=>{
  const {c}=setup(fault);
  await assert.rejects(queued(c));assert.equal(c.discard,true);assert.equal(c.sockets,0);
 });
}
test('queued editor requires immutable scope, matching release pins and orders off',async()=>{
 const {c}=setup();
 for(const k of [...Object.keys(queuedEnv),'STRATA_DIRECT_HELD_CASH_SHA','RAILWAY_GIT_COMMIT_SHA',
   'STRATA_DIRECT_REVIEW_CUSTODY_ID','LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED',
   'FORWARD_TEST_PRODUCTION_WORKER_ENABLED','DATABASE_URL']){
  await assert.rejects(queued(c,{[k]:k==='STRATA_DIRECT_HELD_CASH_ENABLED'?'false':'true'}));
 }
 await assert.rejects(queued(c,{},{...scope}));
 assert.equal(c.claims,0);assert.equal(c.rolesChecked,0);
});
