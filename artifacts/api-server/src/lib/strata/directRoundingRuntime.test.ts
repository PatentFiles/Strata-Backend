import {createDirectRoundingRuntime} from './directRoundingRuntime';
import test from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync} from 'node:crypto';
import {composeDirectAccountRoundingEvidence,type DirectRoundingOwnedDependencies} from './directAccountRoundingComposer';
import {dedicatedSignerFingerprint} from './commissioning';import {DIRECT_ROUNDING_EVIDENCE_VERSION} from './directAccountRoundingEvidence';
const key=()=>generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString();
const execution={keyId:'test-execution',privateKey:key()},verification={keyId:'test-verification',privateKey:key()};
const accountId='strata-account-test-commissioned';
function fixture(){let time=2000;let reads=0;const calls:string[]=[];const scope={version:DIRECT_ROUNDING_EVIDENCE_VERSION,accountId,subaccount:1 as const,exchangeIndex:2 as const,executionCredentialFingerprint:dedicatedSignerFingerprint(execution.keyId,execution.privateKey)!,verificationCredentialFingerprint:dedicatedSignerFingerprint(verification.keyId,verification.privateKey)!,documentationPolicyDigest:'c'.repeat(64),scopeGeneration:1,authorityIssuedAtMs:1000,authorityExpiresAtMs:100000};const deps:DirectRoundingOwnedDependencies={now:()=>time,readCurrentAuthority:async()=>{reads++;return scope;},resolveAccountCredential:async(id,role,fp)=>{assert.equal(id,accountId);assert.equal(fp,role==='verification'?scope.verificationCredentialFingerprint:scope.executionCredentialFingerprint);return role==='verification'?verification:execution;},productionSignedGet:async(credential,path)=>{calls.push(path);if(path.endsWith('api_keys')){assert.deepEqual(credential,verification);return {api_keys:[{api_key_id:execution.keyId,subaccount:1,scopes:['read','write::trade']},{api_key_id:verification.keyId,scopes:['read']}]};}assert.deepEqual(credential,execution);return {subaccount_balances:[{subaccount_number:1,exchange_index:2,balance:'25.0070',updated_ts:1000}]};}};return {deps,scope,calls,setTime:(v:number)=>time=v,reads:()=>reads};}
test('runtime refuses before refresh and validation, then uses no extra provider calls for wire',async()=>{const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);assert.throws(()=>r.assertWire());await assert.rejects(r.read());assert.equal(await r.refresh(),true);assert.throws(()=>r.assertWire());const token={};const result=await r.read(token);assert.equal(result.evidence.accountId,accountId);r.assertWire(token);assert.equal(f.calls.length,2);f.setTime(17000);assert.throws(()=>r.assertWire(token));});
test('runtime scope changes and failed refresh clear entry readiness',async()=>{const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);await r.refresh();await r.read();f.scope.scopeGeneration++;await assert.rejects(r.read());assert.throws(()=>r.assertWire());f.deps.readCurrentAuthority=async()=>null;f.setTime(12000);assert.equal(await r.refresh(),false);await assert.rejects(r.read());});
test('runtime coalesces refresh and binds active execution signer',async()=>{const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);const one=r.refresh(),two=r.refresh();assert.equal(one,two);await one;assert.equal(f.calls.length,2);const wrong=createDirectRoundingRuntime(accountId,'d'.repeat(64),f.deps);assert.equal(await wrong.refresh(),false);await assert.rejects(wrong.read());});
test('runtime cannot publish an older overlapping authority read or reuse another transaction',async()=>{const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);await r.refresh();let resolve!:(v:any)=>void;f.deps.readCurrentAuthority=async()=>new Promise(done=>{resolve=done;});const old=r.read({});const finish=resolve;f.deps.readCurrentAuthority=async()=>null;await assert.rejects(r.read({}));finish(f.scope);await assert.rejects(old);assert.throws(()=>r.assertWire({}));f.deps.readCurrentAuthority=async()=>f.scope;const token={};await r.read(token);r.assertWire(token);assert.throws(()=>r.assertWire({}));});
test('failed refresh is rate limited rather than retried by every snapshot',async()=>{const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);let calls=0;f.deps.readCurrentAuthority=async()=>{calls++;return null;};await r.refresh();await r.refresh();assert.equal(calls,1);f.setTime(12000);await r.refresh();assert.equal(calls,2);});
test('cold receipt refuses; a same-authority refresh preserves only the original transaction until its original expiry',async()=>{
 const f=fixture(),originalGet=f.deps.productionSignedGet;
 let release=()=>{};let gate=new Promise<void>(done=>{release=done;});
 f.deps.productionSignedGet=async(...args)=>{await gate;return originalGet(...args);};
 const r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps),cold=r.refresh();
 await assert.rejects(r.read({}),/receipt_unavailable/);release();assert.equal(await cold,true);
 const originalToken={}; await r.read(originalToken);
 f.setTime(12000);
 gate=new Promise<void>(done=>{release=done;});
 const renewal=r.refresh();r.assertWire(originalToken);
 release();assert.equal(await renewal,true);r.assertWire(originalToken);
 assert.throws(()=>r.assertWire({}),/authority_unverified/);
 f.setTime(17000);assert.throws(()=>r.assertWire(originalToken),/authority_unverified/);
 const nextToken={};const fresh=await r.read(nextToken);assert.equal(fresh.evidence.observedAtMs,12000);r.assertWire(nextToken);
});
test('changed or failed refresh invalidates the transaction before wire',async()=>{
 for(const changed of [false,true]){
  const f=fixture(),r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);
  assert.equal(await r.refresh(),true);
  const token={};await r.read(token);f.setTime(12000);
  if(changed)f.scope.scopeGeneration++;else f.deps.readCurrentAuthority=async()=>null;
  assert.equal(await r.refresh(),changed);assert.throws(()=>r.assertWire(token),/authority_unverified/);
 }
});

test('a short authority expiry inside the refresh throttle never reports readiness',async()=>{
 const f=fixture();f.scope.authorityExpiresAtMs=5000;
 const r=createDirectRoundingRuntime(accountId,f.scope.executionCredentialFingerprint,f.deps);
 assert.equal(await r.refresh(),true);const token={};await r.read(token);r.assertWire(token);
 f.setTime(5000);assert.equal(await r.refresh(),false);
 await assert.rejects(r.read(token));assert.throws(()=>r.assertWire(token));
});
