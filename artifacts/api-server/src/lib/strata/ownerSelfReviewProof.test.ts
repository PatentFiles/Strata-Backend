import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {ownerSelfReviewProofMatches} from './ownerSelfReviewProof';
import {OWNER_SELF_REVIEW_CONFIRM} from './ownerSelfReviewMode';
const owner='11111111-1111-4111-8111-111111111111',qid='22222222-2222-4222-8222-222222222222';
const reviewId='33333333-3333-4333-8333-333333333333',sha='a'.repeat(40),policy='b'.repeat(64);
function fixture(){
 const at=Date.parse('2026-01-01T00:01:00Z');
 const scope={ownerId:owner,accountId:'review-account',releaseSha:sha,policyHash:policy,reviewId,qualificationId:qid};
 const q={qualification_id:qid,owner_user_id:owner,execution_account_id:scope.accountId,release_commit_sha:sha,
  evidence_digest:'c'.repeat(64),observed_at:new Date(at-60000),expires_at:new Date(at+60000)};
 const r={release_id:reviewId,owner_user_id:owner,execution_account_id:scope.accountId,release_commit_sha:sha,
  policy_hash:policy,qualification_id:qid,review_authority:'OWNER_SELF_V1',owner_authorizer_id:owner,
  independent_reviewer_id:null,state:'approved',revoked_at:null,created_at:new Date(at),confirmation:OWNER_SELF_REVIEW_CONFIRM,
  review_note:'The authenticated owner approved this exact account, release, policy and signed qualification. This is explicit owner consent, not independent review.',
  review_url:'https://github.com/PatentFiles/Strata-Backend/commit/'+sha,evidence_digest:''};
 r.evidence_digest=createHash('sha256').update(JSON.stringify({actor:owner,owner,sha,qid,account:scope.accountId,
  policy,qualification:q.evidence_digest,note:r.review_note,url:r.review_url,scope:OWNER_SELF_REVIEW_CONFIRM})).digest('hex');
 return {r,q,scope,at};
}
test('historical owner review retains its exact original proof after qualification expiry',()=>{
 const f=fixture();assert.equal(ownerSelfReviewProofMatches(f.r,f.q,f.scope,f.at+86400000),true);
 assert.equal(ownerSelfReviewProofMatches(JSON.parse(JSON.stringify(f.r)),JSON.parse(JSON.stringify(f.q)),f.scope,f.at+86400000),true);
 assert.equal(ownerSelfReviewProofMatches(f.r,f.q,{...f.scope,qualificationId:reviewId},f.at+86400000),false);
});
test('review proof rejects inconsistent digest, owner authority, note, URL and qualification binding',()=>{
 const f=fixture();
 for(const change of [{evidence_digest:'0'.repeat(64)},{owner_authorizer_id:qid},{independent_reviewer_id:qid},
  {review_authority:'INDEPENDENT_V1'},{review_note:f.r.review_note+'changed'},{review_url:f.r.review_url+'wrong'},
  {revoked_at:new Date(f.at)},{confirmation:'invalid'},{created_at:new Date(f.at+60000)},
  {qualification_id:reviewId},{policy_hash:'d'.repeat(64)}])
  assert.equal(ownerSelfReviewProofMatches({...f.r,...change},f.q,f.scope,f.at+86400000),false,JSON.stringify(change));
 for(const change of [{evidence_digest:'0'.repeat(64)},{owner_user_id:qid},{execution_account_id:'foreign'},
  {release_commit_sha:'d'.repeat(40)},{observed_at:new Date(f.at+1)},{expires_at:new Date(f.at)}])
  assert.equal(ownerSelfReviewProofMatches(f.r,{...f.q,...change},f.scope,f.at+86400000),false,JSON.stringify(change));
 assert.equal(ownerSelfReviewProofMatches(f.r,f.q,f.scope,f.at-1),false);
});
