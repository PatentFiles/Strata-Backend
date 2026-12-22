import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {marketReaderPreflight} from './railway-market-reader-preflight.mjs';
const id=x=>'00000000-0000-0000-0000-00000000000'+x,hash='a'.repeat(40);
const b={revision:hash,provenance:'git-at-build',dirty:false,tree:'b'.repeat(40),sourceSha256:'c'.repeat(64),executionAuthority:'NONE'};
const bytes=Buffer.from('fixture only, never executed');
const manifest={component:'private-market-reader',build:{...b,version:'STRATA_BUILD_V1',sourceSha256:'d'.repeat(64)},
 bundleDigest:createHash('sha256').update(bytes).digest('hex')};
const check=(e,build)=>marketReaderPreflight(e,build,manifest,bytes);
function env(){
 const e={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:hash,
  RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
  STRATA_HOSTED_MARKET_READER_MODE:'private-market-reader-hosted-v1',STRATA_READER_PRIVATE_SERVICE:'isolated-reader',
  STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT:'explicit-owner-read-only-v1',
  STRATA_READER_EXPECTED_TREE:b.tree,STRATA_READER_EXPECTED_DIGEST:manifest.build.sourceSha256,
  STRATA_READER_SUPABASE_PROJECT:'x'.repeat(20),STRATA_READER_ISSUER_REVIEW_DIGEST:'e'.repeat(64),
  RAILWAY_VOLUME_MOUNT_PATH:'/fixture',RAILWAY_VOLUME_ID:id(5),STRATA_MARKET_READER_EXPECTED_VOLUME_ID:id(5),
  RAILWAY_PROJECT_ID:id(1),RAILWAY_ENVIRONMENT_ID:id(2),RAILWAY_SERVICE_ID:id(3),RAILWAY_DEPLOYMENT_ID:id(4),
  STRATA_MARKET_READER_EXPECTED_PROJECT_ID:id(1),STRATA_MARKET_READER_EXPECTED_ENVIRONMENT_ID:id(2),
  STRATA_MARKET_READER_EXPECTED_SERVICE_ID:id(3),STRATA_MARKET_READER_PREFLIGHT_ENABLED:'true',
  STRATA_MARKET_READER_DECLARED_PURPOSE:'MARKET_DATA_READ_ONLY',STRATA_MARKET_READER_DECLARED_SCOPE:'read',
  STRATA_MARKET_READER_DECLARED_ENDPOINT:'POST /trade-api/v2/api_keys',STRATA_MARKET_READER_DECLARED_SUBACCOUNT:'1',
  LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false'};
 for(const k of ['KALSHI_PROVISIONING_API_KEY_ID','KALSHI_PROVISIONING_PRIVATE_KEY'])
   Object.defineProperty(e,k,{get(){throw Error('must not read credential value');},configurable:true});
 return e;
}
test('static configuration result does not read secrets or approve provider, owner or order',()=>{
 const r=check(env(),b);assert.deepEqual(r,{event:'market-reader-preflight',configurationConsistent:true,providerAuthorizationVerified:false,
  ownerSessionVerified:false,providerCalled:false,keyCreated:false,ordersSubmitted:false,workerStarted:false,executionAuthority:'NONE'});
});
test('missing opt-in or dedicated credential, wrong release/host/branch and dirty build refuse',()=>{
 for(const [k,v] of [['STRATA_MARKET_READER_PREFLIGHT_ENABLED',undefined],['RAILWAY_GIT_BRANCH','draft'],['RAILWAY_SERVICE_ID',id(9)],['RAILWAY_PROJECT_ID',id(9)],['RAILWAY_GIT_COMMIT_SHA','b'.repeat(40)]]){
   const x=env();x[k]=v;assert.throws(()=>check(x,b));
 }
 const x=env();delete x.KALSHI_PROVISIONING_PRIVATE_KEY;assert.throws(()=>check(x,b));
 assert.throws(()=>check(env(),{...b,dirty:true}));assert.throws(()=>check(env(),{...b,provenance:'provider-commit-at-build'}));
});
test('wrong scope, missing/alternate endpoint, invalid subaccount or execution controls refuse',()=>{
 for(const [k,v] of [['STRATA_MARKET_READER_DECLARED_SCOPE','read,write'],['STRATA_MARKET_READER_DECLARED_SCOPE',''],
  ['STRATA_MARKET_READER_DECLARED_ENDPOINT','POST /trade-api/v2/api_keys/generate'],['STRATA_MARKET_READER_DECLARED_SUBACCOUNT','64'],
  ['STRATA_MARKET_READER_DECLARED_SUBACCOUNT','01'],['LIVE_EXECUTION_ENABLED','true'],['V13_PRODUCTION_EXECUTION_ENABLED',undefined]]){
   const x=env();x[k]=v;assert.throws(()=>check(x,b));
 }
});

test('declared enrollment uses the same non-primary subaccount bounds as native issuer gates',()=>{
 for(const sub of ['1','63']){
   const x=env();x.STRATA_MARKET_READER_DECLARED_SUBACCOUNT=sub;
   const r=check(x,b);
   assert.equal(r.configurationConsistent,true);
   assert.equal(r.providerAuthorizationVerified,false);
   assert.equal(r.executionAuthority,'NONE');
 }
 for(const sub of ['0','64']){
   const x=env();x.STRATA_MARKET_READER_DECLARED_SUBACCOUNT=sub;
   assert.throws(()=>check(x,b));
 }
});

test('the static check refuses absent provider volume, wrong repository, private digest or issuer evidence',()=>{
 const fixture=env();
 delete fixture.RAILWAY_VOLUME_ID;
 fixture.RAILWAY_VOLUME_NAME='reader-store';
 assert.throws(()=>check(fixture,b),/reader_host_unavailable/);
 for(const [k,v] of [
  ['STRATA_READER_EXPECTED_DIGEST',b.sourceSha256],['RAILWAY_GIT_REPO_NAME','different'],
  ['STRATA_READER_ISSUER_REVIEW_DIGEST',undefined],['RAILWAY_GIT_REPO_OWNER','other'],
  ['STRATA_READER_ISSUER_REVIEW_DIGEST','invalid'],['STRATA_READER_EXPECTED_TREE','f'.repeat(40)],
  ['RAILWAY_VOLUME_ID',id(6)],['STRATA_MARKET_READER_EXPECTED_VOLUME_ID',undefined],
  ['RAILWAY_VOLUME_MOUNT_PATH','/tmp/not-private'],['STRATA_READER_PRIVATE_SERVICE','shared'],
  ['STRATA_HOSTED_MARKET_READER_MODE',undefined],['STRATA_PRIVATE_READER_PROVIDER_ENROLLMENT',undefined],
  ['STRATA_READER_SUPABASE_PROJECT',undefined]
 ]){
   const e=env();e[k]=v;
   assert.throws(()=>check(e,b),/reader_host_unavailable/);
 }
});
test('the image must contain a matching private bundle from the same clean tree',()=>{
 const attempt=(m,data=bytes)=>marketReaderPreflight(env(),b,m,data);
 for(const m of [undefined,{...manifest,component:'api'},{...manifest,bundleDigest:'a'.repeat(64)}])
  assert.throws(()=>attempt(m));
 for(const bad of [{revision:'e'.repeat(40)},{tree:'a'.repeat(40)},{executionAuthority:'OTHER'},
  {dirty:true},{provenance:'provider-commit-at-build'},{version:'wrong'},{sourceSha256:b.sourceSha256}])
  assert.throws(()=>attempt({...manifest,build:{...manifest.build,...bad}}));
 for(const data of [null,Buffer.alloc(0),Buffer.from('wrong artifact')])
  assert.throws(()=>attempt(manifest,data));
});
test('reject prohibited credential names without inspecting their values',()=>{
 for(const key of ['DATABASE_URL','PGPASSWORD','SUPABASE_SERVICE_ROLE_KEY','KALSHI_ORDER_KEY','ALL_PROXY']){
  const e=env();
  Object.defineProperty(e,key,{enumerable:true,get(){throw Error('credential read');}});
  assert.throws(()=>check(e,b),/reader_host_unavailable/);
 }
});
