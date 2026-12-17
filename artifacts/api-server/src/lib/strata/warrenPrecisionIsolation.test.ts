import test from 'node:test';import assert from 'node:assert/strict';
import {directPrecisionReleaseCurrent,selectDirectPrecisionSizing,directWorkerFeatures,warrenPrecisionEnvironment} from '../warren-runtime/v1/strata/directPrecisionRollout';
import {directPrecisionReleaseCurrent as championCurrent} from './directPrecisionRollout';
const sha='a'.repeat(40),now=1700000000000,owner='11111111-1111-4111-8111-111111111111';
const scope={ownerId:owner,accountId:'fixture-warren',releaseSha:sha};
const env={NODE_ENV:'production',RAILWAY_GIT_COMMIT_SHA:sha,STRATA_EXECUTION_RUNTIME_ROLE:'WARREN'};
const proof={version:'KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1' as const,accountId:scope.accountId,subaccount:1 as const,exchangeIndex:2 as const,scopeGeneration:1,authorityIssuedAtMs:now-1000,authorityExpiresAtMs:now+1000,executionCredentialFingerprint:'b'.repeat(64),verificationCredentialFingerprint:'c'.repeat(64),documentationPolicyDigest:'d'.repeat(64)};
test('Champion flags cannot opt the isolated Warren service into precision',()=>{
 const generic={...env,STRATA_DIRECT_PRECISION_ENABLED:'true',STRATA_DIRECT_PRECISION_RELEASE_SHA:sha};
 assert.equal(championCurrent(sha,generic),true);assert.equal(directPrecisionReleaseCurrent(sha,generic),false);
 assert.equal(directPrecisionReleaseCurrent(sha,{...env,STRATA_WARREN_DIRECT_PRECISION_ENABLED:'true',STRATA_WARREN_DIRECT_PRECISION_SHA:sha}),true);
 assert.equal(championCurrent(sha,{...env,STRATA_WARREN_DIRECT_PRECISION_ENABLED:'true',STRATA_WARREN_DIRECT_PRECISION_SHA:sha}),false);
});
test('Warren precision remains owner-bound and requires a current existing authority',async()=>{
 const enabled={...env,STRATA_WARREN_DIRECT_PRECISION_ENABLED:'true',STRATA_WARREN_DIRECT_PRECISION_SHA:sha};let reads=0;
 assert.equal(await selectDirectPrecisionSizing(scope,async(o,a)=>{reads++;assert.equal(o,owner);assert.equal(a,scope.accountId);return proof;},enabled,()=>now),true);assert.equal(reads,1);
 for(const changed of [null,{...proof,accountId:'foreign'},{...proof,authorityExpiresAtMs:now},{...proof,authorityIssuedAtMs:now+1},{...proof,authorityExpiresAtMs:null}])
  assert.equal(await selectDirectPrecisionSizing(scope,async()=>changed as never,enabled,()=>now),false);
});
test('Warren cannot inherit zero-recross or persistent run permissions from a copied environment',async()=>{
 const mixed={...env,STRATA_WARREN_DIRECT_PRECISION_ENABLED:'true',STRATA_WARREN_DIRECT_PRECISION_SHA:sha,
  STRATA_NATIVE_ZERO_RECROSS_ENABLED:'true',STRATA_NATIVE_ZERO_RECROSS_SHA:sha,STRATA_DIRECT_OWNER_RUN_SHA:sha};
 const normalized=warrenPrecisionEnvironment(mixed);assert.equal(normalized.STRATA_NATIVE_ZERO_RECROSS_SHA,undefined);assert.equal(normalized.STRATA_DIRECT_OWNER_RUN_SHA,undefined);
 const r=await directWorkerFeatures(scope,false,false,async()=>true,mixed);assert.deepEqual(r,{combined:false,precision:true,recross:false});
 assert.equal(mixed.STRATA_DIRECT_OWNER_RUN_SHA,sha,'normalization never mutates the process environment');
});
