import test from 'node:test';import assert from 'node:assert/strict';import {createHash,randomUUID} from 'node:crypto';
import {OWNER_SELF_REVIEW_CONFIRM} from './ownerSelfReviewMode';
import {ownerPolicyApprovalFixture} from '../strategies/ownerApprovedPolicyRenewal.testFixture';
import {digest} from '../v13-production/types';
import {withOwnerArmFence} from './ownerArmContext';
import {validateRiskSaveInvalidation,withApprovedPolicyReleaseRenewal,supersededPolicyReleaseRow} from './ownerPolicyReleaseRenewal';
function fixture(){
 const f=ownerPolicyApprovalFixture(),sha='a'.repeat(40),approvalId=randomUUID(),qualificationId=randomUUID(),reviewId=randomUUID(),grantId=randomUUID();
 const scope={ownerId:f.scope.owner,accountId:f.scope.account,releaseSha:sha,policyId:f.scope.policyId,policyHash:f.scope.policyHash,policyVersion:2};
 const activation={ownerId:scope.ownerId,accountId:scope.accountId,sha,approvalId,qualificationId,reviewId,policyHash:f.scope.selectedPolicyHash};
 const invalidation={ownerId:scope.ownerId,accountId:scope.accountId,stakeCents:200,policyId:scope.policyId,priorApprovalsRevoked:1,reason:'stake_or_risk_envelope_changed_requires_requalification'};
 const row={approval_id:approvalId,qualification_id:qualificationId,revoked_at:new Date(),same_transaction:true,
  activation,activation_digest:digest(activation),invalidation,invalidation_digest:digest(invalidation),
  amendment:structuredClone(f.row.payload),amendment_digest:f.row.digest,next_policy:structuredClone(f.row.policy)};
 const grant={grant_id:grantId,policy_hash:f.scope.selectedPolicyHash,revoked_at:null as Date|null,revocation_reason:null as string|null,
  review_authority:'OWNER_SELF_V1',owner_authorizer_id:scope.ownerId,independent_reviewer_id:null,review_mode:'OWNER_SELF_V1',
  review_owner:scope.ownerId,review_revoked_at:null as Date|null,review_policy_hash:f.scope.selectedPolicyHash,reviewed_release_id:reviewId,
  owner_confirmation:'I_AUTHORIZE_REVOCABLE_CONTINUOUS_EXECUTION_FOR_MY_REVIEWED_EXACT_SHA_V1'};
 const fence={ownerId:scope.ownerId,accountId:scope.accountId,sha,requestId:randomUUID(),epoch:'4',phase:'PREPARING' as const};
 const calls:string[]=[];let approvals=[row],grants=[grant],source=[f.row],failAudit=false;
 const q=async(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[]} >=>{
  calls.push(sql);
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.startsWith('SET LOCAL'))return {rows:[]};
  if(sql.startsWith('SELECT owner_control_epoch'))return {rows:[{epoch:fence.epoch}]};
  if(sql.startsWith('SELECT request_id FROM private.strata_owner_arm_attempt'))return {rows:[{request_id:fence.requestId}]};
  if(sql.startsWith('SELECT a.id FROM public.v13_production_account'))return {rows:[{id:scope.accountId}]};
  if(sql.startsWith('SELECT g.*,r.revoked_at'))return {rows:grants};
  if(sql.startsWith('SELECT oa.approval_id'))return {rows:approvals};
  if(sql.startsWith('SELECT to_jsonb(p) AS policy')){assert.equal(args?.[4],f.scope.selectedPolicyHash);return {rows:source};}
  if(sql.startsWith('UPDATE private.strata_continuous_execution_grants'))return {rows:[{grant_id:grantId}]};
  if(sql.startsWith('INSERT INTO private.strata_continuous_execution_audit'))return {rows:[]};
  if(sql.startsWith('INSERT INTO public.v13_production_observation')){if(failAudit)throw Error('injected_audit_failure');return {rows:[]};}
  throw Error('unexpected_sql');
 };
 return {f,scope,row,grant,fence,calls,db:{query:q,connect:async()=>({query:q,release(){}})},
  setApprovals(v:typeof approvals){approvals=v;},setSource(v:typeof source){source=v;},setFailAudit(){failAudit=true;},setGrants(v:typeof grants){grants=v;}};
}
test('only exact risk-SAVE invalidation proves a replaced financial policy',()=>{
 const f=fixture();assert.equal(validateRiskSaveInvalidation(f.row,f.scope).approvalId,f.row.approval_id);
});
for(const [name,change] of [
 ['wrong transaction',(f:ReturnType<typeof fixture>)=>{f.row.same_transaction=false;}],
 ['foreign owner',(f:ReturnType<typeof fixture>)=>{f.row.activation.ownerId=randomUUID();f.row.activation_digest=digest(f.row.activation);}],
 ['current policy',(f:ReturnType<typeof fixture>)=>{f.row.activation.policyHash=f.scope.policyHash;f.row.activation_digest=digest(f.row.activation);}],
 ['wrong release',(f:ReturnType<typeof fixture>)=>{f.row.activation.sha='b'.repeat(40);f.row.activation_digest=digest(f.row.activation);}],
 ['unrevoked approval',(f:ReturnType<typeof fixture>)=>{(f.row as Record<string,unknown>).revoked_at=null;}],
 ['bad invalidation digest',(f:ReturnType<typeof fixture>)=>{f.row.invalidation_digest='0'.repeat(64);}],
 ['bad amendment digest',(f:ReturnType<typeof fixture>)=>{f.row.amendment_digest='0'.repeat(64);}],
 ['wrong reason',(f:ReturnType<typeof fixture>)=>{f.row.invalidation.reason='owner_revoked';f.row.invalidation_digest=digest(f.row.invalidation);}],
 ['zero revoked approvals',(f:ReturnType<typeof fixture>)=>{f.row.invalidation.priorApprovalsRevoked=0;f.row.invalidation_digest=digest(f.row.invalidation);}],
 ['wrong approved policy',(f:ReturnType<typeof fixture>)=>{f.row.next_policy.max_entry_stake_cents=999;}],
] as const)test('policy release renewal refuses '+name,()=>{const f=fixture();change(f);assert.throws(()=>validateRiskSaveInvalidation(f.row,f.scope),/authority_unverified/);});
test('retirement only runs inside exact PREPARING fence; exemptions never escape it',async()=>{
 const f=fixture();await assert.rejects(withApprovedPolicyReleaseRenewal(f.scope,async()=>true,f.db),/authority_unverified/);
 const row={grant_id:f.grant.grant_id,revoked_at:new Date()};assert.equal(supersededPolicyReleaseRow('grant',row),false);
 await withOwnerArmFence(f.fence,()=>withApprovedPolicyReleaseRenewal(f.scope,async()=>{
  assert.ok(f.calls.includes('COMMIT'));assert.equal(supersededPolicyReleaseRow('grant',row),true);
  assert.equal(supersededPolicyReleaseRow('grant',{...row,revoked_at:null}),false);
  assert.equal(supersededPolicyReleaseRow('grant',{...row,grant_id:randomUUID()}),false);
  assert.equal(supersededPolicyReleaseRow('approval',f.row),true);
  await withOwnerArmFence({...f.fence,epoch:'5'},async()=>assert.equal(supersededPolicyReleaseRow('grant',row),false));
 },f.db));
 assert.equal(supersededPolicyReleaseRow('grant',row),false);
 assert.equal(f.calls.filter(sql=>sql.startsWith('UPDATE private.strata_continuous_execution_grants')).length,1);
 assert.ok(!f.calls.some(sql=>/^UPDATE public|DELETE|INSERT INTO private.strata_owner_sha/.test(sql)));
});
for(const [name,change] of [
 ['explicit owner revocation',(f:ReturnType<typeof fixture>)=>{f.grant.revoked_at=new Date();f.grant.revocation_reason='owner_revoked';}],
 ['explicit review revocation',(f:ReturnType<typeof fixture>)=>{f.grant.review_revoked_at=new Date();}],
 ['missing approval evidence',(f:ReturnType<typeof fixture>)=>f.setApprovals([])],
 ['duplicated approval evidence',(f:ReturnType<typeof fixture>)=>f.setApprovals([f.row,f.row])],
 ['missing saved risk receipt',(f:ReturnType<typeof fixture>)=>f.setSource([])],
 ['audit persistence failure',(f:ReturnType<typeof fixture>)=>f.setFailAudit()],
] as const)test('authority retirement cannot bypass '+name,async()=>{
 const f=fixture();change(f);let ran=false;
 await assert.rejects(withOwnerArmFence(f.fence,()=>withApprovedPolicyReleaseRenewal(f.scope,async()=>{ran=true;},f.db)));
 assert.equal(ran,false);assert.ok(f.calls.includes('ROLLBACK'));assert.equal(f.calls.includes('COMMIT'),false);
});


test('risk-SAVE renewal preserves separate immutable approval and review qualification bindings',()=>{
 const f=fixture(),qid=randomUUID(),at=Date.now()-60000;
 const activation={...f.row.activation,qualificationId:qid,approvalQualificationId:f.row.qualification_id};
 const qualification={qualification_id:qid,owner_user_id:f.scope.ownerId,execution_account_id:f.scope.accountId,
  release_commit_sha:f.scope.releaseSha,evidence_digest:'7'.repeat(64),observed_at:new Date(at-1000),expires_at:new Date(at+60000)};
 const review={release_id:activation.reviewId,owner_user_id:f.scope.ownerId,execution_account_id:f.scope.accountId,
  release_commit_sha:f.scope.releaseSha,policy_hash:activation.policyHash,qualification_id:qid,review_authority:'OWNER_SELF_V1',
  owner_authorizer_id:f.scope.ownerId,independent_reviewer_id:null,state:'approved',revoked_at:null,created_at:new Date(at),
  confirmation:OWNER_SELF_REVIEW_CONFIRM,review_note:'Exact immutable owner-only signed qualification and reviewed release consent. '.repeat(3),
  review_url:'https://github.com/PatentFiles/Strata-Backend/commit/'+f.scope.releaseSha,evidence_digest:''};
 review.evidence_digest=createHash('sha256').update(JSON.stringify({actor:f.scope.ownerId,owner:f.scope.ownerId,sha:f.scope.releaseSha,
  qid,account:f.scope.accountId,policy:activation.policyHash,qualification:qualification.evidence_digest,
  note:review.review_note,url:review.review_url,scope:OWNER_SELF_REVIEW_CONFIRM})).digest('hex');
 const row={...f.row,activation,activation_digest:digest(activation),legacy_qualification_binding_verified:true,
  review_proof:review,review_qualification_proof:qualification};
 assert.equal(validateRiskSaveInvalidation(row,f.scope).approvalId,f.row.approval_id);
 for(const patch of [{legacy_qualification_binding_verified:false},{legacy_qualification_binding_verified:undefined},
  {review_proof:null},{review_qualification_proof:null},{review_proof:{...review,evidence_digest:'0'.repeat(64)}}])
  assert.throws(()=>validateRiskSaveInvalidation({...row,...patch},f.scope),/authority_unverified/,
   'an explicit approvalQualificationId is not an independently verified dual-proof binding');
 const wrong={...activation,approvalQualificationId:randomUUID()};
 assert.throws(()=>validateRiskSaveInvalidation({...row,activation:wrong,activation_digest:digest(wrong)},f.scope),/authority_unverified/,
  'an explicit wrong approval binding cannot fall back to legacy evidence');
 const legacy={...f.row.activation,qualificationId:qid};
 const historical={...row,activation:legacy,activation_digest:digest(legacy)};
 assert.throws(()=>validateRiskSaveInvalidation({...historical,legacy_qualification_binding_verified:undefined},f.scope),/authority_unverified/);
 assert.throws(()=>validateRiskSaveInvalidation({...historical,legacy_qualification_binding_verified:'true'},f.scope),/authority_unverified/);
 assert.equal(validateRiskSaveInvalidation(historical,f.scope).approvalId,f.row.approval_id,
  'legacy mismatches require the database-proved exact immutable qualification and signed owner-review chain');
});
