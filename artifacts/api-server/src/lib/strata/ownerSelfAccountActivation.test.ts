import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {digest as auditDigest} from '../v13-production/types';
import {OWNER_SELF_REVIEW_CONFIRM} from './ownerSelfReviewMode';
import {activateOwnerSelfAccount,ownerSelfActivationOutcome,OWNER_SELF_ACTIVATION_CONFIRM} from './ownerSelfAccountActivation';

const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const sha='a'.repeat(40),hash='b'.repeat(64),account='strata-account-exact';
const body={expectedSha:sha,accountId:account,policyHash:hash,
 qualificationId:'33333333-3333-4333-8333-333333333333',
 reviewId:'44444444-4444-4444-8444-444444444444',confirmation:OWNER_SELF_ACTIVATION_CONFIRM};
function activationFixture(){
 const qualification={qualification_id:body.qualificationId,owner_user_id:owner,execution_account_id:account,
  release_commit_sha:sha,evidence_digest:'c'.repeat(64),observed_at:'2026-01-01T00:00:00Z',expires_at:'2026-01-01T00:15:00Z'};
 const review={release_id:body.reviewId,owner_user_id:owner,execution_account_id:account,release_commit_sha:sha,
  policy_hash:hash,qualification_id:body.qualificationId,review_authority:'OWNER_SELF_V1',owner_authorizer_id:owner,
  independent_reviewer_id:null,state:'approved',revoked_at:null,created_at:'2026-01-01T00:02:00Z',
  confirmation:OWNER_SELF_REVIEW_CONFIRM,
  review_note:'The authenticated owner approved this exact account, release, policy and signed qualification. This is explicit owner consent, not independent review.',
  review_url:'https://github.com/PatentFiles/Strata-Backend/commit/'+sha,evidence_digest:''};
 review.evidence_digest=createHash('sha256').update(JSON.stringify({actor:owner,owner,sha,qid:body.qualificationId,
  account,policy:hash,qualification:qualification.evidence_digest,note:review.review_note,url:review.review_url,
  scope:OWNER_SELF_REVIEW_CONFIRM})).digest('hex');
 const payload={ownerId:owner,accountId:account,sha,policyHash:hash,reviewId:body.reviewId,qualificationId:body.qualificationId};
 return {id:'event',payload,activation_digest:auditDigest(payload),account_id:account,
  execution_enabled:true,kill_switch:false,state:'released',account_kill:false,arm_requested:false,
  qualification_bindings_verified:true,review_proof:review,review_qualification_proof:qualification,
  review_id:body.reviewId,review_qualification_id:body.qualificationId,approval_qualification_id:body.qualificationId};
}
const originalActivation=process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED;
const originalExit=process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE;
test.after(()=>{
 if(originalActivation===undefined)delete process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED;
 else process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED=originalActivation;
 if(originalExit===undefined)delete process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE;
 else process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE=originalExit;
});
test('invalid owner, forged ownerUserId and malformed consent fail before database access',async()=>{
 const deps={sha:()=>sha,scope:()=>({ownerId:owner,accountId:account}),
  db:{query:async()=>{throw Error('must not query')},connect:async()=>{throw Error('must not connect')}}};
 assert.equal((await activateOwnerSelfAccount('not-a-user',body,deps)).ok,false);
 assert.equal((await activateOwnerSelfAccount(owner,{...body,ownerUserId:other},deps)).reason,'owner_self_explicit_activation_consent_required');
 assert.equal((await activateOwnerSelfAccount(owner,{...body,confirmation:'approve'},deps)).ok,false);
 assert.equal((await activateOwnerSelfAccount(owner,{...body,policyHash:'wrong'},deps)).ok,false);
});
test('enrollment belongs to signed exact owner and account, not to global ADMIN role',async()=>{
 const deps={sha:()=>sha,scope:()=>({ownerId:owner,accountId:account})};
 assert.equal((await activateOwnerSelfAccount(other,body,deps)).reason,'owner_self_account_not_enrolled');
 assert.equal((await activateOwnerSelfAccount(owner,{...body,accountId:'foreign'},deps)).reason,'owner_self_account_not_enrolled');
 assert.equal((await activateOwnerSelfAccount(owner,{...body,expectedSha:'c'.repeat(40)},deps)).reason,'owner_self_deployed_sha_changed');
});
test('missing explicit activation flag and protective capability both fail closed',async()=>{
 process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED='false';
 process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';
 const deps={sha:()=>sha,scope:()=>({ownerId:owner,accountId:account})};
 assert.equal((await activateOwnerSelfAccount(owner,body,deps)).reason,'owner_self_activation_feature_disabled');
 process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED='true';
 process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='false';
 assert.equal((await activateOwnerSelfAccount(owner,body,deps)).reason,'owner_self_signed_protective_exit_feature_disabled');
});
test('activation outcome is scoped to actual owner, source account and recorded SHA',async()=>{
 const rows=[activationFixture()];
 const db={query:async(sql:string,params?:unknown[])=>{
   assert.match(sql,/OWNER_SELF_ACCOUNT_ACTIVATED/);
   assert.deepEqual(params,[owner,sha]);
   return {rows};
 }};
 const r=await ownerSelfActivationOutcome(owner,sha,db);
 assert.equal(r.outcome,'RECORDED');
 assert.equal(r.eligibilityCurrent,true);
 assert.equal(r.tradingAuthorized,false);
 assert.equal((await ownerSelfActivationOutcome(owner,'bad-sha',db)).outcome,'UNKNOWN');
});
test('missing or multiple ambiguous activation receipts never authorize a retry',async()=>{
 const db={query:async()=>({rows:[]})};
 assert.equal((await ownerSelfActivationOutcome(owner,sha,db)).outcome,'UNKNOWN');
 const multi={query:async()=>({rows:[{id:'1'},{id:'2'}]})};
 assert.equal((await ownerSelfActivationOutcome(owner,sha,multi)).outcome,'UNKNOWN');
});

test('pre-transaction exception reports only sanitized stage and preserves stopped no-retry outcome',async()=>{
 process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED='true';
 process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';
 const warnings:unknown[][]=[],warn=console.warn;
 console.warn=(...args:unknown[])=>{warnings.push(args);};
 let queries=0,connects=0;
 try{
  const result=await activateOwnerSelfAccount(owner,body,{sha:()=>sha,scope:()=>({ownerId:owner,accountId:account}),
   db:{query:async()=>{if(queries++===0)return {rows:[]};throw Object.assign(Error('sensitive query and provider details'),{code:'57014'});},
    connect:async()=>{connects++;throw Error('must not connect');}}});
  assert.equal(result.ok,false);
  assert.equal(result.reason,'owner_self_activation_unavailable_or_signed_proof_failed');
  assert.equal(result.ordersSubmitted,false);assert.equal(result.workerStarted,false);assert.equal(result.tradingAuthorized,false);
  assert.equal(connects,0);assert.equal(queries,2);
  assert.ok('diagnostic' in result);
  assert.deepEqual(result.diagnostic,{stage:'owner_scope',failureCode:'activation_internal_failure',sqlState:'57014'});
  assert.equal(JSON.stringify(warnings).includes('sensitive'),false);
  assert.deepEqual(warnings,[['owner_self_activation_failed',result.diagnostic]]);
  assert.equal('retryAuthorized' in result,false);
 }finally{console.warn=warn;}
});

test('a failed diagnostic log cannot replace the original refusal',async()=>{
 process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED='true';
 process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';
 const warn=console.warn;console.warn=()=>{throw Error('logging stream failed');};
 let reads=0;
 try{
  const result=await activateOwnerSelfAccount(owner,body,{sha:()=>sha,scope:()=>({ownerId:owner,accountId:account}),
   db:{query:async()=>{if(reads++===0)return {rows:[]};throw Error('private failure');},connect:async()=>{throw Error('must not connect');}}});
  assert.equal(result.reason,'owner_self_activation_unavailable_or_signed_proof_failed');
  assert.equal(result.ok,false);assert.equal(result.ordersSubmitted,false);assert.equal(result.workerStarted,false);
  assert.equal('retryAuthorized' in result,false);
 }finally{console.warn=warn;}
});


test('failed or ambiguous activation readback cannot trigger a second activation',async()=>{
 process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED='true';
 process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE='true';
 for(const mode of ['query_error','ambiguous','proof_unverified'] as const){
  let queries=0,connects=0,signedReads=0;
  const result=await activateOwnerSelfAccount(owner,body,{sha:()=>sha,scope:()=>({ownerId:owner,accountId:account}),
   db:{query:async()=>{queries++;if(mode==='query_error')throw Object.assign(Error('private SQL detail'),{code:'57014'});
    return {rows:mode==='proof_unverified'?[{...activationFixture(),qualification_bindings_verified:false}]:[{id:'first'},{id:'second'}]};},connect:async()=>{connects++;throw Error('must not mutate');}},
   signedEvidence:async()=>{signedReads++;throw Error('must not call exchange');}});
  assert.equal(result.ok,false);
  assert.equal(result.reason,mode==='ambiguous'?'owner_self_activation_receipt_ambiguous':'owner_self_activation_readback_unavailable');
  assert.equal(queries,1);assert.equal(connects,0);assert.equal(signedReads,0);
  assert.equal(result.ordersSubmitted,false);assert.equal(result.workerStarted,false);
 }
});

test('activation readback diagnostics expose duration and SQLSTATE, never SQL or credentials',async()=>{
 const messages:string[]=[],info=console.info;
 console.info=(value:unknown)=>{messages.push(String(value));};
 try{
  const result=await ownerSelfActivationOutcome(owner,sha,{query:async()=>{throw Object.assign(Error('secret password and SQL'),{code:'42501'});}});
  assert.equal(result.outcome,'UNKNOWN');assert.equal(result.reason,'activation_readback_query_failed');
  assert.equal(messages.length,1);
  const event=JSON.parse(messages[0]);
  assert.equal(event.event,'owner_activation_readback');assert.equal(event.sqlState,'42501');
  assert.ok(Number.isFinite(event.elapsedMs)&&event.elapsedMs>=0);
  assert.equal(messages[0].includes('secret'),false);assert.equal(messages[0].includes(owner),false);
 }finally{console.info=info;}
});
