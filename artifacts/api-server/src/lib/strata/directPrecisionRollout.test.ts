import test from 'node:test';
import assert from 'node:assert/strict';
import {selectDirectPrecisionSizing} from './directPrecisionRollout';
import type {DirectAccountRoundingIdentity} from './directAccountRoundingEvidence';
const scope={ownerId:'11111111-1111-4111-8111-111111111111',accountId:'fixture-a',releaseSha:'b'.repeat(40)};
const other='22222222-2222-4222-8222-222222222222';
const env={NODE_ENV:'production',STRATA_DIRECT_PRECISION_ENABLED:'true',
 STRATA_DIRECT_PRECISION_RELEASE_SHA:scope.releaseSha,RAILWAY_GIT_COMMIT_SHA:scope.releaseSha};
const authority:DirectAccountRoundingIdentity={version:'KALSHI_DIRECT_NUMBERED_SUBACCOUNT_V1',
 accountId:scope.accountId,subaccount:1,exchangeIndex:2,executionCredentialFingerprint:'a'.repeat(64),
 verificationCredentialFingerprint:'b'.repeat(64),documentationPolicyDigest:'c'.repeat(64),
 scopeGeneration:1,authorityIssuedAtMs:1000,authorityExpiresAtMs:4000};
test('Direct sizing requires platform exact-build qualification and the current owner-bound registry',async()=>{
 let reads=0;const read=async(owner:string,account:string)=>{reads++;
  return owner===scope.ownerId&&account===scope.accountId?authority:null;};
 const select=(s=scope,e=env,at=2000)=>selectDirectPrecisionSizing(s,read,e,()=>at);
 assert.equal(await select(scope,{...env,STRATA_DIRECT_PRECISION_ENABLED:'false'}),false);
 assert.equal(await select(scope,{...env,RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40)}),false);
 assert.equal(await select(scope,{...env,STRATA_DIRECT_PRECISION_RELEASE_SHA:'c'.repeat(40)}),false);
 assert.equal(await select(scope,{...env,NODE_ENV:'test'}),false);
 assert.equal(reads,0);
 assert.equal(await select(),true);
 assert.equal(await select({...scope,ownerId:other}),false);
 assert.equal(await select({...scope,accountId:'fixture-b'}),false);
 assert.equal(await select(scope,env,4000),false);
 assert.equal(await selectDirectPrecisionSizing(scope,async()=>({...authority,accountId:'fixture-b'}),env,()=>2000),false);
 assert.equal(await selectDirectPrecisionSizing(scope,async()=>null,env,()=>2000),false);
 assert.equal(await selectDirectPrecisionSizing(scope,async()=>{throw Error('registry unavailable')},env,()=>2000),false);
});
