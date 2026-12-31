import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

// Execute the actual ARM coordinator, release binding, fee outcome reader,
// consent codec and money comparison. Only the test bundle supplies I/O.
// There is no production injection point, exchange transport or START call.
const directory=fileURLToPath(new URL('.',import.meta.url));
async function isolated(){
 const adapter=`
  export {armNo,safeArmReason,UUID,HASH,requireArm} from './ownerArmStore.ts';
  export {unchangedArmMoney,OWNER_ARM_CONFIRM,OWNER_START_CONFIRM} from './ownerArmScope.ts';
  export {parseDurableFeeSource} from './durableFeeConsumers.ts';
  export {DURABLE_REAUTH_CONFIRM,durableFeeReauthorizationOutcome} from './durableFeeReauthorization.ts';
  import {validDurableReauthorizationBody} from './durableFeeReauthorization.ts';
  export const io={};
  export const pool={query:(...args)=>io.query(...args)};
  export const deployedGitSha=()=>io.scope.releaseSha;
  export const readOwnerArmScope=async()=>io.scope;
  // The legacy fee path must never acquire a direction continuation.
  export const bindDirectionRecheck=()=>{throw Error('unexpected_direction_recheck')};
  export const beginOwnerArm=async input=>({ownerId:input.owner,requestId:input.requestId,
   accountId:input.account,phase:'PREPARING',epoch:'5',sha:input.sha});
  export const holdForOwnerArm=async()=>{},renewWarrenReleaseOnArm=async()=>{};
  // Champion fee succession must never enter the STRIKE-only hold recovery.
  export const recoverStrikeExitFeeHold=()=>{throw Error('unexpected_strike_fee_recovery')};
  export const refreshOwnerCommissioningCash=async()=>({ok:true});
  export const durableFeeReauthorizationPreview=async()=>io.preview;
  export const reauthorizeDurableFeeRelease=async(owner,body)=>{
   if(!validDurableReauthorizationBody(body))throw Error('bad_test_consent');
   io.writes.push(body);
   return {ok:true,reason:'fee_written'};
  };
  export const withApprovedPolicyReleaseRenewal=async(scope,work)=>work();
  // This fixture tests Champion fee succession only. It cannot impersonate the
  // independently tested owner-bound STRIKE market-data capability.
  export const withStrikeArmMarketReads=async(db,scope,work)=>{
   if(scope.botId!=='v13-champion-2-c52-confirm53')throw Error('unexpected_strike_market_reader');
   return work();
  };
  export const REVIEW_PUBLIC_RELEASE='review',CONFIRM_PUBLIC_RELEASE='confirm';
  export const publicReleaseAction=async(owner,body)=>{
   io.releases.push(body.confirmation);
   return {ok:true,readyToTrade:true,review:io.review};
  };
  export const verifyPersonalStartupAuthority=async()=>({ok:true});
  export const finishOwnerArm=async(fence,receipt)=>{io.final=receipt};
  export const readOwnerArmOutcome=async()=>({ok:true,state:'READY'});
  export const ownerArmProgress=async(f,stage)=>io.stages.push(stage);
  export const blockOwnerArm=async()=>{};
  export const beginPreparedStart=()=>{throw Error('unexpected_start')};
  // Any STRIKE sizing request would be a forbidden START in this ARM-only test.
  export const withStrikeStartAllocation=beginPreparedStart;
  export const finishPreparedStart=beginPreparedStart,readCurrentOwnerArm=beginPreparedStart;
 `;
 const result=await build({absWorkingDir:directory,bundle:true,write:false,platform:'node',format:'esm',
   stdin:{contents:`
    export {prepareOwnerArm} from './ownerArmPreparation.ts';
    export {io,OWNER_ARM_CONFIRM,DURABLE_REAUTH_CONFIRM} from 'fixture';
    export {HISTORICAL_RISK_ACCEPTANCE} from './historicalOwnerFeeBaseline.ts';
   `,resolveDir:directory},plugins:[{name:'offline-arm',setup(b){
     b.onResolve({filter:/.*/},({path,importer,namespace})=>{
       if(path.startsWith('node:'))return {path,external:true};
       if(path==='fixture'||path==='@workspace/db')return {path:'fixture',namespace:'fixture'};
       if(namespace==='fixture'||importer==='<stdin>')return;
       if(importer.endsWith('ownerArmPreparation.ts')){
        if(['./ownerArmContext','./durableFeeReleaseBinding','./historicalOwnerFeeBaseline'].includes(path))return;
        return {path:'fixture',namespace:'fixture'};
       }
       if(path==='./historicalOwnerFeeBaseline')return;
       return {path,namespace:'unused',sideEffects:false};
     });
     b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:adapter,resolveDir:directory}));
     b.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:'throw Error("unexpected provider");module.exports={}'}));
   }}]});
 return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

const moduleUnderTest=await isolated();
const {prepareOwnerArm,io,OWNER_ARM_CONFIRM,DURABLE_REAUTH_CONFIRM,HISTORICAL_RISK_ACCEPTANCE}=moduleUnderTest;
const oldModel=randomUUID(),oldPolicy='1'.repeat(64);
async function arm({amount=2000,recover=false,bound=false,preview={},row={},reviewStake=amount}={}){
 const ownerId=randomUUID(),accountId='strata-account-'+'2'.repeat(24),modelId=randomUUID();
 const releaseSha='a'.repeat(40),policyHash='b'.repeat(64),scopeDigest='c'.repeat(64),feeDigest='d'.repeat(64);
 const originalSha='e'.repeat(40),fingerprint='f'.repeat(64);
 const scope={ownerId,accountId,releaseSha,policyHash,feeDigest,stakeCents:amount,fingerprint,scopeDigest,
  controlEpoch:'4',feeSource:'strata-durable-owner-fee://'+modelId,botId:'v13-champion-2-c52-confirm53',
  limits:{capital_limit_cents:amount,max_entry_stake_cents:amount,max_entry_all_in_cents:amount,
   max_daily_loss_cents:amount,max_total_loss_cents:amount,max_open_positions:1,max_quote_age_ms:5000,max_fee_evidence_age_ms:5000}};
 const terms={ownerId,accountId,modelId,originalSha,sha:releaseSha,policyHash,sourceDigest:feeDigest,
  confirmation:DURABLE_REAUTH_CONFIRM,riskAcceptance:HISTORICAL_RISK_ACCEPTANCE};
 const review={ownerId,accountId,releaseSha,feeDigest,stakeCents:reviewStake,scopeDigest,
  limits:{capitalLimitCents:amount,maxEntryStakeCents:amount,maxEntryAllInCents:amount,
   maxDailyLossCents:amount,maxTotalLossCents:amount,maxOpenPositions:1,maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:5000}};
 Object.assign(io,{scope,preview:{ok:true,...terms,...preview},review,writes:[],releases:[],stages:[],final:null});
 let reads=0;
 io.query=async(sql,params)=>{
  if(sql.includes('SELECT scope_digest'))return {rows:[]};
  if(sql.includes('SELECT m.model_id')){
    assert.deepEqual(params,[modelId,ownerId,releaseSha,accountId,policyHash,feeDigest]);
    assert.match(sql,/ra\.model_id=m\.model_id/);
    assert.match(sql,/ra\.policy_hash=m\.approved_policy_hash/);
    return {rows:bound?[{model_id:modelId}]:[]};
  }
  assert.match(sql,/SELECT ra\.\*,m\.historical_baseline_id/);
  assert.deepEqual(params.slice(1),[ownerId,releaseSha]);
  reads++;
  if(!recover&&!io.writes.length)return {rows:[]};
  const receipt={authorization_id:params[0],owner_user_id:ownerId,execution_account_id:accountId,
    model_id:modelId,release_commit_sha:releaseSha,original_release_sha:originalSha,policy_hash:policyHash,
    source_digest:feeDigest,confirmation:terms.confirmation,risk_acceptance:terms.riskAcceptance,state:'RECORDED',...row};
  return {rows:[receipt]};
 };
 const result=await prepareOwnerArm(ownerId,{requestId:randomUUID(),confirmation:OWNER_ARM_CONFIRM,scopeDigest},
  {settings:async()=>({ownerUserId:ownerId,workerRunning:false,workerLeaseState:'released'})});
 return {result,reads,modelId,policyHash};
}

test('ARM binds the selected successor model and same fee digest to the new amount before owner release',async()=>{
 for(const amount of [2000,2500,3000]){
  const {result,reads,modelId,policyHash}=await arm({amount});
  assert.equal(result.state,'READY');assert.equal(reads,2);
  assert.equal(io.writes.length,1);
  assert.equal(io.writes[0].modelId,modelId);assert.equal(io.writes[0].policyHash,policyHash);
  assert.deepEqual(io.releases,['review','confirm']);
  assert.equal(io.final.stakeCents,amount);assert.equal(io.final.policyHash,policyHash);
 }
});

test('current bound approval and same-scope recorded attempts need no duplicate write',async()=>{
 for(const mode of [{bound:true},{recover:true}]){
  const {result,reads}=await arm(mode);
  assert.equal(result.state,'READY');assert.equal(reads,mode.bound?0:1);
  assert.deepEqual(io.writes,[]);assert.equal(io.final.stakeCents,2000);
 }
});

test('same document cannot substitute predecessor model or policy on recovery or after write',async()=>{
 for(const recover of [true,false]){
  for(const row of [{model_id:oldModel},{policy_hash:oldPolicy},{execution_account_id:'different'},
   {source_digest:'9'.repeat(64)},{risk_acceptance:'changed'},{authorization_id:randomUUID()}]){
   const {result}=await arm({recover,row});
   assert.equal(result.reason,'owner_arm_fee_receipt_scope_changed');
   assert.equal(io.writes.length,recover?0:1);
   assert.deepEqual(io.releases,[]);assert.equal(io.final,null);
  }
 }
});

test('stale preview stops before renewal and stale $15 release stops before confirmation',async()=>{
 const stale=await arm({preview:{modelId:oldModel,policyHash:oldPolicy}});
 assert.equal(stale.result.reason,'owner_arm_fee_terms_changed_review_required');
 assert.deepEqual(io.writes,[]);assert.deepEqual(io.releases,[]);
 const prior=await arm({reviewStake:1500});
 assert.equal(prior.result.reason,'owner_arm_changed_financial_terms_require_review');
 assert.deepEqual(io.releases,['review']);assert.equal(io.final,null);
});
