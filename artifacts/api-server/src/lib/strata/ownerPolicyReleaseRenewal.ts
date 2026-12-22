import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {hasRecordedOwnerPolicyApproval} from '../strategies/ownerApprovedPolicyRenewal';
import {approvedFromRow} from './approvedPolicyRow';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {digest,requireProof} from '../v13-production/types';
import {assertOwnerArmFence,ownerArmFence,type OwnerArmFence} from './ownerArmContext';
import {armTransaction,type ArmDatabase} from './ownerArmStore';
import type {OwnerArmScope} from './ownerArmScope';
import {ownerSelfReviewProofMatches} from './ownerSelfReviewProof';

type Row=Record<string,unknown>;
const FAIL='owner_arm_prior_policy_authority_unverified';
const KIND='OWNER_ARM_POLICY_GRANT_SUPERSEDED';
const REASON='owner_approved_policy_superseded_on_arm';
const object=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);
type Scope=Pick<OwnerArmScope,'ownerId'|'accountId'|'policyId'|'policyHash'|'policyVersion'|'releaseSha'>;
type Proof={fence:OwnerArmFence;scope:Scope;grants:ReadonlySet<string>;approvals:ReadonlySet<string>};
const context=new AsyncLocalStorage<Proof>();
/** No request can provide these exemptions. They exist only inside the exact
 * current authenticated ARM, after old scope and its explicit risk SAVE were
 * proved. All fresh fee, signed cash, qualification and final checks still run. */
export function supersededPolicyReleaseRow(kind:'grant'|'approval',row:Row):boolean {
 const p=context.getStore(),f=ownerArmFence();
 return !!p&&!!f&&f.phase==='PREPARING'&&p.fence.requestId===f.requestId&&
  p.fence.ownerId===f.ownerId&&p.fence.accountId===f.accountId&&p.fence.sha===f.sha&&p.fence.epoch===f.epoch&&
  row.revoked_at!=null&&(kind==='grant'?p.grants:p.approvals).has(String(row[kind==='grant'?'grant_id':'approval_id']));
}

/** Old code approvals are not blindly ignored. Their one-way revocation MUST
 * be the exact timestamp of the existing immutable risk-SAVE invalidation,
 * accompanied by the original activation and amendment receipts. An explicit
 * owner/security revocation, absent receipt or altered digest is never renewed. */
export function validateRiskSaveInvalidation(row:Row,scope:Scope):{approvalId:string;oldPolicyHash:string;reviewId:string} {
 const a=row.activation,i=row.invalidation,m=row.amendment;
 requireProof(object(a)&&object(i)&&object(m)&&object(row.next_policy)&&row.same_transaction===true&&
  row.revoked_at!=null&&digest(a)===row.activation_digest&&digest(i)===row.invalidation_digest&&digest(m)===row.amendment_digest,FAIL);
 requireProof(a.ownerId===scope.ownerId&&a.accountId===scope.accountId&&a.sha===scope.releaseSha&&
  a.approvalId===row.approval_id&&(
    !Object.hasOwn(a,'approvalQualificationId')||a.approvalQualificationId===row.qualification_id
  )&&typeof a.reviewId==='string'&&typeof a.policyHash==='string'&&a.policyHash!==scope.policyHash,FAIL);
 // A separate review qualification is compatible only when both immutable
 // proof chains are verified. An activation payload field alone cannot create
 // an exemption from a recorded approval revocation.
 if(Object.hasOwn(a,'approvalQualificationId')||a.qualificationId!==row.qualification_id){
  requireProof(row.legacy_qualification_binding_verified===true&&
   ownerSelfReviewProofMatches(row.review_proof,row.review_qualification_proof,{ownerId:scope.ownerId,
    accountId:scope.accountId,releaseSha:scope.releaseSha,policyHash:a.policyHash,
    reviewId:a.reviewId,qualificationId:String(a.qualificationId)}),FAIL);
 }
 const next=approvedFromRow(row.next_policy);
 requireProof(next&&['APPROVED','REVOKED'].includes(String(row.next_policy.state))&&
  next.createdBy===scope.ownerId&&next.approvedBy===scope.ownerId&&next.approvedAt&&
  next.policyHash===computeV13LiveMoneyPolicyHash(next)&&next.version<=scope.policyVersion&&
  i.ownerId===scope.ownerId&&i.accountId===scope.accountId&&i.policyId===next.id&&
  i.stakeCents===next.maxEntryStakeCents&&Number.isSafeInteger(i.priorApprovalsRevoked)&&Number(i.priorApprovalsRevoked)>0&&
  i.reason==='stake_or_risk_envelope_changed_requires_requalification'&&
  m.ownerId===scope.ownerId&&m.accountId===scope.accountId&&m.newPolicyId===next.id&&
  m.policyVersion===next.version&&m.newMaxStakeCents===next.maxEntryStakeCents&&
  m.confirmation==='I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',FAIL);
 return {approvalId:String(row.approval_id),oldPolicyHash:a.policyHash,reviewId:a.reviewId};
}

// Shared by the runtime and native regression fixture; one bounded database read.
export const OWNER_POLICY_RELEASE_APPROVALS_SQL=`SELECT oa.approval_id::text,oa.qualification_id::text,oa.revoked_at,
   x.payload AS activation,x.digest AS activation_digest,
   to_jsonb(ar) AS review_proof,to_jsonb(rq) AS review_qualification_proof,
   (aq.qualification_id IS NOT NULL AND ar.release_id IS NOT NULL AND rq.qualification_id IS NOT NULL)
    AS legacy_qualification_binding_verified,
   i.payload AS invalidation,i.digest AS invalidation_digest,m.payload AS amendment,m.digest AS amendment_digest,
   to_jsonb(np) AS next_policy,(oa.revoked_at=i.observed_at AND i.observed_at=m.observed_at) AS same_transaction
   FROM private.strata_owner_sha_approvals oa
   LEFT JOIN public.v13_production_observation x ON x.account_id=oa.execution_account_id AND x.kind='OWNER_SELF_ACCOUNT_ACTIVATED'
    AND x.payload->>'approvalId'=oa.approval_id::text
   LEFT JOIN private.strata_protective_release_qualification aq ON aq.qualification_id=oa.qualification_id
    AND aq.owner_user_id=oa.owner_user_id AND aq.execution_account_id=oa.execution_account_id
    AND aq.release_commit_sha=oa.release_commit_sha AND aq.evidence_digest=oa.qualification_digest
    AND aq.observed_at<=oa.confirmed_at AND oa.confirmed_at<aq.expires_at AND oa.confirmed_at<=now()
   LEFT JOIN private.strata_standing_execution_reviews ar ON ar.release_id::text=x.payload->>'reviewId'
    AND ar.owner_user_id=oa.owner_user_id AND ar.execution_account_id=oa.execution_account_id
    AND ar.release_commit_sha=oa.release_commit_sha AND ar.policy_hash=x.payload->>'policyHash'
    AND ar.qualification_id::text=x.payload->>'qualificationId' AND ar.review_authority='OWNER_SELF_V1'
    AND ar.owner_authorizer_id=oa.owner_user_id AND ar.independent_reviewer_id IS NULL
    AND ar.state='approved' AND ar.revoked_at IS NULL AND ar.created_at<=now()
    AND ar.confirmation='I_AUTHORIZE_OWNER_ONLY_STANDING_EXECUTION_FOR_THIS_EXACT_SHA_ACCOUNT_POLICY_V1'
   LEFT JOIN private.strata_protective_release_qualification rq ON rq.qualification_id=ar.qualification_id
    AND rq.owner_user_id=ar.owner_user_id AND rq.execution_account_id=ar.execution_account_id
    AND rq.release_commit_sha=ar.release_commit_sha
    AND rq.observed_at<=ar.created_at AND ar.created_at<rq.expires_at
   LEFT JOIN public.v13_production_observation i ON i.account_id=oa.execution_account_id AND i.kind='OWNER_STAKE_RELEASE_INVALIDATED'
    AND i.observed_at=oa.revoked_at
   LEFT JOIN public.v13_production_observation m ON m.account_id=i.account_id AND m.kind='OWNER_STAKE_POLICY_AMENDMENT'
    AND m.observed_at=i.observed_at AND m.payload->>'newPolicyId'=i.payload->>'policyId'
   LEFT JOIN public.v13_live_money_policy np ON np.id=i.payload->>'policyId' AND np.execution_account_id=oa.execution_account_id
   WHERE oa.owner_user_id=$1::uuid AND oa.execution_account_id=$2 AND oa.release_commit_sha=$3 AND oa.revoked_at IS NOT NULL
   ORDER BY oa.confirmed_at,oa.approval_id LIMIT 65`;

export async function withApprovedPolicyReleaseRenewal<T>(scope:Scope,work:()=>Promise<T>,db:ArmDatabase=pool):Promise<T>{
 const f=ownerArmFence();
 requireProof(f?.phase==='PREPARING'&&f.ownerId===scope.ownerId&&f.accountId===scope.accountId&&f.sha===scope.releaseSha,FAIL);
 const proof=await armTransaction(db,async tx=>{
  await assertOwnerArmFence(tx,scope.ownerId);
  const account=(await tx.query(`SELECT a.id FROM public.v13_production_account a
   JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
   WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND p.id=$3 AND p.policy_hash=$4 AND p.state='APPROVED'
   AND a.kill_switch=true AND a.execution_enabled=false AND a.blocked_reason IS NULL AND a.reserved_micros=0`,
   [scope.accountId,scope.ownerId,scope.policyId,scope.policyHash])).rows;
  requireProof(account.length===1,FAIL);
  const grants=(await tx.query(`SELECT g.*,r.revoked_at AS review_revoked_at,r.policy_hash AS review_policy_hash,
   r.owner_authorizer_id AS review_owner,r.review_authority AS review_mode
   FROM private.strata_continuous_execution_grants g
   JOIN private.strata_standing_execution_reviews r ON r.release_id=g.reviewed_release_id
    AND r.owner_user_id=g.owner_user_id AND r.execution_account_id=g.execution_account_id AND r.release_commit_sha=g.release_commit_sha
   WHERE g.owner_user_id=$1::uuid AND g.execution_account_id=$2 AND g.release_commit_sha=$3
    AND g.policy_hash<>$4 ORDER BY g.consented_at,g.grant_id LIMIT 65 FOR UPDATE OF g FOR SHARE OF r`,
   [scope.ownerId,scope.accountId,scope.releaseSha,scope.policyHash])).rows;
  const approvals=(await tx.query(OWNER_POLICY_RELEASE_APPROVALS_SQL,[scope.ownerId,scope.accountId,scope.releaseSha])).rows;
  requireProof(grants.length<=64&&approvals.length<=64,FAIL);
  const verified=[];const seen=new Set<string>();const hashes=new Set<string>();
  for(const row of approvals){
   const proof=validateRiskSaveInvalidation(row,scope);
   requireProof(!seen.has(proof.approvalId),FAIL);seen.add(proof.approvalId);hashes.add(proof.oldPolicyHash);verified.push(proof);
  }
  for(const g of grants){
   requireProof(g.review_authority==='OWNER_SELF_V1'&&g.owner_authorizer_id===scope.ownerId&&g.independent_reviewer_id===null&&
    g.review_mode==='OWNER_SELF_V1'&&g.review_owner===scope.ownerId&&g.review_revoked_at===null&&g.review_policy_hash===g.policy_hash&&
    g.owner_confirmation==='I_AUTHORIZE_REVOCABLE_CONTINUOUS_EXECUTION_FOR_MY_REVIEWED_EXACT_SHA_V1'&&
    verified.some(p=>p.reviewId===g.reviewed_release_id&&p.oldPolicyHash===g.policy_hash),FAIL);
   hashes.add(String(g.policy_hash));
   if(g.revoked_at!=null){
    requireProof(g.revocation_reason===REASON,FAIL);
    const receipts=(await tx.query(`SELECT o.payload,o.digest FROM public.v13_production_observation o
     JOIN private.strata_continuous_execution_grants g ON g.grant_id=$3::uuid AND g.execution_account_id=o.account_id
     WHERE o.account_id=$1 AND o.kind=$2 AND o.payload->>'grantId'=g.grant_id::text
      AND o.observed_at=g.revoked_at LIMIT 2`,[scope.accountId,KIND,g.grant_id])).rows;
    requireProof(receipts.length===1&&object(receipts[0]!.payload)&&digest(receipts[0]!.payload)===receipts[0]!.digest,FAIL);
    const r=receipts[0]!.payload;
    requireProof(r.ownerId===scope.ownerId&&r.accountId===scope.accountId&&r.sha===scope.releaseSha&&r.oldPolicyHash===g.policy_hash&&
     r.grantId===g.grant_id&&r.tradingAuthorized===false&&r.reason===REASON,FAIL);
   }
  }
  for(const hash of hashes)requireProof(await hasRecordedOwnerPolicyApproval(tx,{owner:scope.ownerId,account:scope.accountId,
    policyId:scope.policyId,policyHash:scope.policyHash,selectedPolicyHash:hash}),FAIL);
  for(const g of grants.filter(g=>g.revoked_at===null)){
   const retired=await tx.query(`UPDATE private.strata_continuous_execution_grants SET revoked_at=now(),revocation_reason=$2
    WHERE grant_id=$1::uuid AND revoked_at IS NULL AND owner_user_id=$3::uuid AND execution_account_id=$4 AND policy_hash=$5 RETURNING grant_id`,
    [g.grant_id,REASON,scope.ownerId,scope.accountId,g.policy_hash]);requireProof(retired.rows.length===1,FAIL);
   await tx.query(`INSERT INTO private.strata_continuous_execution_audit(grant_id,execution_account_id,kind,reason)
    VALUES($1::uuid,$2,'GRANT_REVOKED',$3)`,[g.grant_id,scope.accountId,REASON]);
   const receipt={ownerId:scope.ownerId,accountId:scope.accountId,sha:scope.releaseSha,grantId:g.grant_id,
    oldPolicyHash:g.policy_hash,newPolicyHash:scope.policyHash,requestId:f.requestId,reason:REASON,tradingAuthorized:false};
   await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,$3,$4,$5)`,
    [randomUUID(),scope.accountId,KIND,receipt,digest(receipt)]);
  }
  return {fence:f,scope,grants:new Set(grants.map(g=>String(g.grant_id))),approvals:seen};
 });
 return context.run(proof,work);
}
