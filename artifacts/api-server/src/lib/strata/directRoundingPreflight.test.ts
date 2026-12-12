import {createDirectRoundingBindingReader} from "./directRoundingBindingReader";
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {dedicatedSignerFingerprint} from './commissioning';
import {collectDirectRoundingReviewReceipt as collect} from './directRoundingPreflight';
const generate=(keyId:string)=>({keyId,privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'}).toString()});
const e=generate('synthetic-order-key'),v=generate('synthetic-verifier-key');
const id='strata-account-'+'a'.repeat(24);
function fixture(mode='ok'){
 let n=0,time=1000;const calls:string[]=[];
 const binding={accountId:id,subaccount:1 as const,exchangeIndex:2 as const,executionFingerprint:dedicatedSignerFingerprint(e.keyId,e.privateKey)!,verificationFingerprint:dedicatedSignerFingerprint(v.keyId,v.privateKey)!};
 return {calls,deps:{
 now:()=>time,readBinding:createDirectRoundingBindingReader(async()=>{n++;return {rows:mode==='rotate'&&n===2?[]:[binding]};},"11111111-1111-4111-8111-111111111111",id),
 resolveAccountCredential:async(_id:string,role:string)=>role==='verification'||mode==='swap'?v:e,
 productionSignedGet:async(c:typeof e,path:string)=>{calls.push(path);if(path.endsWith('api_keys')){
  assert.equal(c.keyId,v.keyId);if(mode==='failA')throw Error('SENSITIVE');
  if(mode==='stale')time=16000;
  return {api_keys:[{api_key_id:e.keyId,subaccount:1,scopes:['read','write::trade'],...mode==='fcm'?{fcm_subtrader_id:'bound'}:{}},{api_key_id:v.keyId,scopes:['read']}]};
 }
 assert.equal(c.keyId,e.keyId);if(mode==='failB')throw Error('SENSITIVE');
 return {subaccount_balances:[{subaccount_number:mode==='wrongPair'?0:1,exchange_index:2,balance:'25.0070',updated_ts:1000}]};
 }}};}
test('valid pair emits only digest material and grants no execution',async()=>{const f=fixture();const out=await collect(id,f.deps);assert.ok(out.ok);assert.equal(out.receipt.executionAuthority,'NONE');assert.match(out.receipt.balanceResponseDigest,/^[a-f0-9]{64}$/);for(const s of [e.keyId,v.keyId,'25.0070','PRIVATE KEY'])assert.ok(!JSON.stringify(out).includes(s));assert.equal(f.calls.length,2);});
for(const [mode,reason,calls] of [['rotate','commissioned_pair_changed',2],['swap','credential_binding_failed',0],['stale','review_receipt_expired',1],['failA','key_metadata_read_failed',1],['failB','numbered_balance_read_failed',2],['fcm','fcm_context_not_direct',2],['wrongPair','numbered_balance_inventory_unproven',2]] as const)
 test(mode,async()=>{const f=fixture(mode);assert.deepEqual(await collect(id,f.deps),{ok:false,reason});assert.equal(f.calls.length,calls);});
