import assert from 'node:assert/strict';
import test from 'node:test';
import {readOwnerTopupPrepareReadiness as readPreflight,OWNER_TOPUP_PREPARE_SQL,
  TOPUP_PREPARE_BLOCKERS} from './ownerTopupPrepareReadiness';
const OWNER='d32617a1-3de4-4a85-aefb-d2abcaa122a0';
const FLAGS={STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED:'true',
 STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED:'true',KALSHI_API_ENVIRONMENT:'production'};
const readOwnerTopupPrepareReadiness=(db:Parameters<typeof readPreflight>[0],owner:string)=>
 readPreflight(db,owner,FLAGS);
const safe={
 commissioned:true,execution_enabled:false,kill_switch:true,
 cash_precision_verified:true,blocked_reason:null,reserved_micros:'0',
 positions:0,intents:0,workers:0,credential_linked:true,
};
const db=(rows:Record<string,unknown>[])=>({
 query:async(sql:string,params?:unknown[])=>{
  assert.equal(sql,OWNER_TOPUP_PREPARE_SQL);
  assert.deepEqual(params,[OWNER]);
  return {rows};
 }
});
test('ready is owner-only, read-only, and NEVER provider verification or transfer authority',async()=>{
 const r=await readOwnerTopupPrepareReadiness(db([safe]),OWNER);
 assert.deepEqual(r,{ok:true,reason:'topup_local_preflight_passed',locallyEligible:true,
  blockers:[],providerCashVerified:false,exchangeExposureVerified:false,
  transferAttempted:false});
 assert.match(OWNER_TOPUP_PREPARE_SQL,/owner_user_id=\$1::uuid/);
 assert.match(OWNER_TOPUP_PREPARE_SQL,/i\.state NOT IN/);
 assert.doesNotMatch(OWNER_TOPUP_PREPARE_SQL,/\bUPDATE\b|\bINSERT\b|\bDELETE\b/);
 assert.doesNotMatch(OWNER_TOPUP_PREPARE_SQL,/decrypted_secret|private_key/i);
});
test('each safety condition gets a specific local blocker, never a blanket approval',async()=>{
 const cases:[Record<string,unknown>,string][]=[
  [{commissioned:false},'topup_account_not_commissioned'],
  [{execution_enabled:true},'topup_execution_must_be_disabled'],
  [{kill_switch:false},'topup_kill_switch_required'],
  [{cash_precision_verified:false},'topup_cash_precision_unverified'],
  [{blocked_reason:'risk_freeze'},'topup_account_risk_hold_requires_resolution'],
  [{reserved_micros:'1'},'topup_reserved_cash_present'],
  [{positions:1},'topup_open_positions_present'],
  [{intents:2},'topup_unresolved_order_intents'],
  [{workers:1},'topup_worker_lease_active'],
  [{credential_linked:false},'topup_setup_credentials_unavailable'],
  [{intents:undefined},'topup_exposure_state_unverified']
 ];
 for(const [patch,expected] of cases){
  const r=await readOwnerTopupPrepareReadiness(db([{...safe,...patch}]),OWNER);
  assert.equal(r.ok,true);assert.equal(r.locallyEligible,false);
  assert.ok(r.blockers.includes(expected as never),JSON.stringify(patch));
  assert.equal(r.transferAttempted,false);
 }
 assert.equal(new Set(cases.map(c=>c[1])).size+1,TOPUP_PREPARE_BLOCKERS.length);
 const disabled=await readPreflight(db([safe]),OWNER,{...FLAGS,STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED:'false'});
 assert.deepEqual(disabled.blockers,['topup_feature_not_enabled']);
});
test('multiple simultaneous blockers are preserved in order',async()=>{
 const r=await readOwnerTopupPrepareReadiness(db([{...safe,execution_enabled:true,
  kill_switch:false,intents:2,workers:1}]),OWNER);
 assert.deepEqual(r.blockers,[
  'topup_execution_must_be_disabled','topup_kill_switch_required',
  'topup_unresolved_order_intents','topup_worker_lease_active']);
});
test('missing/ambiguous owner and database failure are never treated as safe',async()=>{
 for(const rows of [[],[safe,safe]]){
  const r=await readOwnerTopupPrepareReadiness(db(rows),OWNER);
  assert.equal(r.ok,false);assert.equal(r.locallyEligible,false);
  assert.equal(r.reason,'topup_owner_account_missing_or_ambiguous');
 }
 assert.equal((await readOwnerTopupPrepareReadiness(db([safe]),'bad-id')).ok,false);
 const error=await readOwnerTopupPrepareReadiness({
  query:async()=>{throw Error('sensitive connection detail');},
 },OWNER);
 assert.equal(error.reason,'topup_preflight_read_unavailable');
 assert.equal(error.transferAttempted,false);
});
