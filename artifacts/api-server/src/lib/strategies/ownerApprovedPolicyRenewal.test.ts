import test from 'node:test';
import assert from 'node:assert/strict';
import {hasRecordedOwnerPolicyApproval} from './ownerApprovedPolicyRenewal';
import {ownerPolicyApprovalFixture} from './ownerApprovedPolicyRenewal.testFixture';
import {digest} from '../v13-production/types';
import {approvedFromRow} from '../strata/approvedPolicyRow';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';

test('an exact prior owner risk SAVE proves changed terms were already approved without any write',async()=>{
 const {scope,row}=ownerPolicyApprovalFixture();
 const result=await hasRecordedOwnerPolicyApproval({query:async(sql,args)=>{
  assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE)\b/);
  assert.match(sql,/a\.owner_user_id=\$1::uuid/);
  assert.match(sql,/selected\.execution_account_id=a\.id/);
  assert.deepEqual(args,[scope.owner,scope.account,scope.policyId,scope.policyHash,scope.selectedPolicyHash]);
  return {rows:[row]};
 }},scope);
 assert.equal(result,true);
});
const cases:Record<string,(row:any)=>void>={
 'unapproved current policy':r=>r.policy.state='DRAFT',
 'revoked current policy':r=>r.policy.state='REVOKED',
 'active predecessor':r=>r.previous_policy.state='APPROVED',
 'foreign policy owner':r=>r.policy.approved_by='foreign-owner',
 'foreign selected policy':r=>r.selected_policy.created_by='foreign-owner',
 'corrupt policy hash':r=>r.policy.policy_hash='e'.repeat(64),
 'unrecorded financial mutation':r=>r.policy.max_entry_all_in_cents=300,
 'wrong superseded policy':r=>r.policy.supersedes_policy_id='unrelated',
 'no owner confirmation':r=>r.payload.confirmation='ARM_IS_NOT_RISK_CONSENT',
 'wrong receipt owner':r=>r.payload.ownerId='foreign',
 'wrong receipt account':r=>r.payload.accountId='foreign',
 'wrong receipt policy':r=>r.payload.newPolicyId=r.previous_policy.id,
 'wrong receipt predecessor':r=>r.payload.oldPolicyId=r.policy.id,
 'wrong receipt version':r=>r.payload.policyVersion=3,
 'wrong old stake':r=>r.payload.previousMaxStakeCents=200,
 'wrong new stake':r=>r.payload.newMaxStakeCents=300,
 'missing preset':r=>r.payload.presetSelection=null,
 'wrong preset':r=>r.risk_preset_id='another-preset',
 'wrong preset revision':r=>r.risk_preset_revision=2,
 'wrong saved stake':r=>r.configured_stake_cents=300,
 'wrong saved budget':r=>r.risk_capital_cents=600,
 'new source document':r=>r.fee_artifact_digest='e'.repeat(64),
 'wrong new fee model':r=>r.payload.newFeeModelId='unrelated',
 'wrong old fee model':r=>r.payload.previousFeeModelId='unrelated',
 'missing source proof':r=>r.payload.previousFeeSourceDigest=null,
};
for(const [name,mutate] of Object.entries(cases))test('approval proof rejects '+name,async()=>{
 const {scope,row}=ownerPolicyApprovalFixture();mutate(row);
 // Even a consistent receipt digest cannot authorize a mismatched scope.
 row.digest=digest(row.payload);
 assert.equal(await hasRecordedOwnerPolicyApproval({query:async()=>({rows:[row]})},scope),false);
});
test('an altered receipt digest, ambiguity, missing evidence or unavailable schema cannot renew',async()=>{
 const {scope,row}=ownerPolicyApprovalFixture();
 for(const rows of [[],[row,row],[{...row,digest:'0'.repeat(64)}]]){
  assert.equal(await hasRecordedOwnerPolicyApproval({query:async()=>({rows})},scope),false);
 }
 assert.equal(await hasRecordedOwnerPolicyApproval({query:async()=>{throw Error('unavailable');}},scope),false);
});
test('a correctly rehashed policy still cannot silently change algorithm or fee formula',async()=>{
 for(const key of ['strategy_parameter_hash','fee_formula_version']){
  const {scope,row}=ownerPolicyApprovalFixture();
  (row.policy as Record<string,unknown>)[key]='different';
  row.policy.policy_hash=computeV13LiveMoneyPolicyHash(approvedFromRow(row.policy)!);
  scope.policyHash=row.policy.policy_hash;
  assert.equal(await hasRecordedOwnerPolicyApproval({query:async()=>({rows:[row]})},scope),false);
 }
});
