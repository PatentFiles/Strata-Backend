import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {verifyDurableStakeSource,recordDurableStakeSource} from './ownerDurableStakePolicy';
import {HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,HISTORICAL_FEE_VERSION,
 HISTORICAL_MODEL_CONFIRM,HISTORICAL_SOURCE_KIND} from './historicalOwnerFeeBaseline';

const owner='11111111-1111-4111-8111-111111111111';
const account='owner-durable-stake-test';
const oldId='22222222-2222-4222-8222-222222222222';
const oldSha='a'.repeat(40),oldHash='b'.repeat(64),newHash='c'.repeat(64);
const pdf=readFileSync(resolve(process.cwd(),'../../attached_assets/0_kalshi-fee-schedule_1790474920034.pdf'));
assert.equal(createHash('sha256').update(pdf).digest('hex'),HISTORICAL_BASELINE_SHA256);
const originalFee={
 model_id:oldId,owner_user_id:owner,execution_account_id:account,
 approved_policy_hash:oldHash,release_commit_sha:oldSha,
 source_capture_id:null,official_source_digest:HISTORICAL_BASELINE_SHA256,
 policy_version:HISTORICAL_FEE_VERSION,formula_version:'standard-quadratic-0.07-v1',
 source_kind:HISTORICAL_SOURCE_KIND,historical_baseline_id:HISTORICAL_BASELINE_ID,
 genuine_source_verified:false,confirmation:HISTORICAL_MODEL_CONFIRM,
 baseline_digest:HISTORICAL_BASELINE_SHA256,baseline_date:'2026-07-07',
 baseline_formula:'standard-quadratic-0.07-v1',original_bytes:pdf,
 entry_revoked:false,known_publication_change:false,
};
const input={
 ownerId:owner,accountId:account,feeSourceUrl:'strata-durable-owner-fee://'+oldId,
 policyHash:oldHash,feeVersion:HISTORICAL_FEE_VERSION,feeFormulaVersion:'standard-quadratic-0.07-v1',
 accountFeeDigest:HISTORICAL_BASELINE_SHA256,
};
function fixture(model=originalFee){
 const calls:Array<{sql:string;args?:unknown[]}>=[],existing=new Map();
 const tx={query:async(sql:string,args?:unknown[])=>{
  calls.push({sql,args});
  if(sql.includes('SELECT m.*')) {
   assert.equal(args?.[0],oldId);
   assert.equal(args?.[1],owner);
   assert.equal(args?.[2],account);
   assert.equal(args?.[3],oldHash);
   return {rows:[model]};
  }
  if(sql.includes('INSERT INTO private.strata_durable_owner_fee_model')){
   assert.equal(args?.[1],newHash);
   assert.equal(args?.[2],oldId);
   assert.equal(args?.[3],owner);
   assert.equal(args?.[4],account);
   const id=String(args?.[0]);existing.set('model',id);
   return {rows:[{id}]};
  }
  if(sql.includes('INSERT INTO private.strata_durable_owner_fee_state')){
   assert.equal(args?.[0],existing.get('model'));
   return {rows:[{id:existing.get('model')}]};
  }
  if(sql.includes('UPDATE private.strata_durable_owner_fee_state')){
   assert.equal(args?.[0],oldId);
   return {rows:[{id:oldId}]};
  }
  throw Error('unexpected SQL: '+sql);
 }};
 return {calls,tx};
}
test('historical fee risk amendment creates a new immutable fee model and revokes only old entry authority',async()=>{
 const previous=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED='true';
 try{
  const f=fixture(),checked=await verifyDurableStakeSource(f.tx,input);
  assert.ok(checked.ok);
  if(!checked.ok)return;
  assert.equal(checked.model.oldModelId,oldId);
  assert.equal(checked.model.digest,HISTORICAL_BASELINE_SHA256);
  assert.match(checked.model.newModelId,/^[a-f0-9-]{36}$/);
  assert.notEqual(checked.model.newModelId,oldId);
  assert.equal(checked.model.feeSourceUrl,'strata-durable-owner-fee://'+checked.model.newModelId);
  assert.deepEqual(await recordDurableStakeSource(f.tx,owner,account,checked.model,newHash),{ok:true});
  assert.equal(f.calls.filter(x=>x.sql.includes('INSERT INTO private.strata_durable_owner_fee_model')).length,1);
  assert.equal(f.calls.filter(x=>x.sql.includes('INSERT INTO private.strata_durable_owner_fee_state')).length,1);
  assert.equal(f.calls.filter(x=>x.sql.includes('UPDATE private.strata_durable_owner_fee_state')).length,1);
  assert.ok(!f.calls.some(x=>/DELETE FROM|UPDATE public.v13_production_account/.test(x.sql)));
 }finally{if(previous===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=previous;}
});
test('invalid, revoked, changed, cross-owner and damaged historical fee evidence fails closed',async()=>{
 const previous=process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;
 process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED='true';
 try{
  for(const model of [
   {...originalFee,entry_revoked:true},
   {...originalFee,known_publication_change:true},
   {...originalFee,official_source_digest:'c'.repeat(64)},
   {...originalFee,original_bytes:Buffer.from('not the saved PDF')},
   {...originalFee,genuine_source_verified:true}
  ]){
   const f=fixture(model),r=await verifyDurableStakeSource(f.tx,input);
   assert.equal(r.ok,false);
   assert.ok(!f.calls.some(x=>/INSERT |UPDATE |DELETE /.test(x.sql)));
  }
  assert.equal((await verifyDurableStakeSource(fixture().tx,{...input,ownerId:'not-owner'})).ok,false);
  assert.equal((await verifyDurableStakeSource(fixture().tx,{...input,feeSourceUrl:'strata-durable-owner-fee://invalid'})).ok,false);
 }finally{if(previous===undefined)delete process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED;else process.env.STRATA_DURABLE_HISTORICAL_BASELINE_ENABLED=previous;}
});
