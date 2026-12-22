import {createHash} from 'node:crypto';
import {OWNER_SELF_MODE,OWNER_SELF_REVIEW_CONFIRM,standingAuthorityMatches} from './ownerSelfReviewMode';

type Row=Record<string,unknown>;
type Scope={ownerId:string;accountId:string;releaseSha:string;policyHash:string;reviewId?:string;qualificationId?:string};
const object=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const hash=/^[a-f0-9]{64}$/;
const when=(value:unknown)=>value instanceof Date?value.getTime():Date.parse(String(value));

/** Verify the immutable owner-only review exactly as originally recorded by
 * recordOwnerSelfStandingReview and checked by reconciledAuthorityProof.
 * A review qualification and a durable SHA approval may legitimately differ;
 * this verifies the review's own qualification rather than conflating them.
 * Historical proof must have been valid when reviewed, not freshly reissued.
 * Fresh signed exchange checks remain separate at the activation boundary. */
export function ownerSelfReviewProofMatches(review:unknown,qualification:unknown,scope:Scope,now=Date.now()):boolean {
 try{
  if(!object(review)||!object(qualification)||!Number.isFinite(now))return false;
  const r=review,q=qualification;
  if(r.review_authority!==OWNER_SELF_MODE||!standingAuthorityMatches(r,scope.ownerId)||
   r.owner_user_id!==scope.ownerId||r.execution_account_id!==scope.accountId||r.release_commit_sha!==scope.releaseSha||
   r.policy_hash!==scope.policyHash||r.state!=='approved'||r.revoked_at!==null||
   r.confirmation!==OWNER_SELF_REVIEW_CONFIRM||!uuid.test(String(r.release_id))||!uuid.test(String(r.qualification_id))||
   (scope.reviewId!==undefined&&r.release_id!==scope.reviewId)||
   (scope.qualificationId!==undefined&&r.qualification_id!==scope.qualificationId)||
   q.qualification_id!==r.qualification_id||q.owner_user_id!==scope.ownerId||q.execution_account_id!==scope.accountId||
   q.release_commit_sha!==scope.releaseSha||!hash.test(String(q.evidence_digest))||!hash.test(String(r.evidence_digest))||
   typeof r.review_note!=='string'||r.review_note.length<120||r.review_note.length>2500||
   r.review_url!==`https://github.com/PatentFiles/Strata-Backend/commit/${scope.releaseSha}`)return false;
  const at=when(r.created_at),start=when(q.observed_at),end=when(q.expires_at);
  if(!Number.isFinite(at)||!Number.isFinite(start)||!Number.isFinite(end)||start>at||at>=end||at>now)return false;
  // Preserve the original JSON property order. This is the stored owner-review
  // format, distinct from the canonical digest used for ledger observations.
  const expected=createHash('sha256').update(JSON.stringify({actor:r.owner_authorizer_id,owner:scope.ownerId,
   sha:scope.releaseSha,qid:r.qualification_id,account:scope.accountId,policy:r.policy_hash,
   qualification:q.evidence_digest,note:r.review_note,url:r.review_url,scope:OWNER_SELF_REVIEW_CONFIRM})).digest('hex');
  return r.evidence_digest===expected;
 }catch{return false;}
}
