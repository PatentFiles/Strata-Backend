import {platformFeeUploadEnabled,UPLOADED_FEE_PROVENANCE,UPLOADED_FEE_MIGRATION_CONFIRM} from "./platformFeeUploadMode";
import {HISTORICAL_SOURCE_KIND,HISTORICAL_RISK_ACCEPTANCE} from "./historicalOwnerFeeBaseline";
/** Compose the real owner release services, not a second execution engine.
 * All authority writes follow a versioned, exact owner consent. Each underlying
 * service retains its own locks, signed evidence, risk and freshness checks.
 * A successful response means eligible for a SEPARATE explicit START only.
 */
import {createHash} from "node:crypto";
import {pool} from "@workspace/db";
import {deployedGitSha} from "./deployedGitSha";
import {publicSelfServiceReleaseQualified,readOwnedSelfServiceScope} from "./ownerSelfServiceEligibility";
import {bindPlatformFeeV5ToOwner,capturePlatformOfficialFeeV5} from "./independentOfficialFeeV5";
import {previewDurableFeeMigration,migrateOwnedDurableFeePolicy,DURABLE_MIGRATION_CONFIRM,DURABLE_PUBLICATION_RISK_ACCEPTANCE} from "./durableFeeMigration";
import {isDurableFeeVersion} from "./durableOwnerFeePolicy";
import {parseV3FeeSource} from "./ownerFeeV3Authority";
import {readOwnedRuntimeFeeEvidence,reportOwnedActivation} from "./personalAccountActivation";
import {ownerArmFence} from "./ownerArmContext";
import {prepareActivationRequest} from "./ownerCommissioningFinancialChecks";
import {qualifyProtectiveRelease} from "./inAppProtectiveRelease";
import {recordOwnerSelfStandingReview} from "./ownerSelfStandingReview";
import {OWNER_SELF_REVIEW_CONFIRM} from "./ownerSelfReviewMode";
import {activateOwnerSelfAccount,ownerSelfActivationOutcome,OWNER_SELF_ACTIVATION_CONFIRM} from "./ownerSelfAccountActivation";
import {standingExecutionStatus} from "./standingExecutionReview";
import {ownerRestoreStatus,authorizeOwnerShaRelease,OWNER_SHA_RELEASE_CONFIRM} from './ownerShaRelease';
import {enrollContinuousGrant,checkContinuousBootstrap,CONTINUOUS_OWNER_CONFIRM} from "./continuousExecutionAuthorization";
import {qualifyPublicIndependentLiveScope} from "../v13-production/liveEntryContainment";
import {digest} from "../v13-production/types";
import {verifyMonetaryFeeContract} from "./monetaryFeeContract";

export const REVIEW_PUBLIC_RELEASE="REVIEW_PUBLIC_OWNER_RELEASE_V1";
export const CONFIRM_PUBLIC_RELEASE="CONFIRM_PUBLIC_OWNER_RELEASE_V1";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
type Row=Record<string,unknown>;
const no=(reason:string)=>({ok:false as const,version:"PUBLIC_OWNER_RELEASE_V1" as const,reason,review:null,
 readyToTrade:false as const,tradingAuthorized:false as const,ordersSubmitted:false as const,workerStarted:false as const,transferAttempted:false as const});
const txt=(x:unknown)=>typeof x==="string"?x:"";
export function parsePublicReleaseConsent(owner:string,raw:unknown){
 if(!UUID.test(owner)||!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const b=raw as Row,preview=b.confirmation===REVIEW_PUBLIC_RELEASE,confirm=b.confirmation===CONFIRM_PUBLIC_RELEASE;
 const keys=Object.keys(b).sort().join(",");
 if(b.expectedOwnerId!==owner||(!preview&&!confirm)||(preview?keys!=="confirmation,expectedOwnerId":keys!=="confirmation,expectedOwnerId,scopeDigest"||!HASH.test(txt(b.scopeDigest))))return null;
 return {preview,scopeDigest:confirm?txt(b.scopeDigest):null};
}
function attemptId(scope:string){const b=createHash("sha256").update("public-owner-release-v1:"+scope).digest("hex");
 return b.slice(0,8)+"-"+b.slice(8,12)+"-5"+b.slice(13,16)+"-a"+b.slice(17,20)+"-"+b.slice(20,32);}
async function current(owner:string,sha:string){
 const a=await readOwnedSelfServiceScope(pool,owner,sha);
 if(!a||!a.commissioned||a.blocked||!a.cashConserved||!a.cashReconciled||a.reservedMicros!=="0"||
  BigInt(a.cashMicros)<BigInt(a.stakeCents)*10000n)return null;
 const p=await pool.query("SELECT a.minimum_exit_micros,a.fee_artifact_digest,p.id,p.version,p.policy_hash,p.fee_policy_version,p.fee_source_url,"+
 "p.capital_limit_cents,p.max_entry_stake_cents,p.max_entry_all_in_cents,p.max_daily_loss_cents,p.max_total_loss_cents,"+
 "p.max_open_positions,p.max_quote_age_ms,p.max_fee_evidence_age_ms "+
 "FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id "+
 "WHERE a.owner_user_id=$1::uuid AND a.id=$2 AND p.created_by=$1::text AND p.approved_by=$1::text AND p.state='APPROVED' LIMIT 2",[owner,a.accountId]);
 if(p.rows.length!==1||p.rows[0]!.policy_hash!==a.policyHash||Number(p.rows[0]!.minimum_exit_micros)!==10000)return null;
 return {a,p:p.rows[0]!};
}
type Current=NonNullable<Awaited<ReturnType<typeof current>>>;
const riskColumns=["capital_limit_cents","max_entry_stake_cents","max_entry_all_in_cents","max_daily_loss_cents","max_total_loss_cents","max_open_positions","max_quote_age_ms","max_fee_evidence_age_ms"] as const;
const reviewBlocked=(reason:string)=>({ok:false as const,reason});

function feeReviewRefusal(reason:string){
 switch(reason){
  case "market_target_ambiguous":
  case "market_listing_incomplete":
  case "exact_market_detail_not_current":
  case "official_api_metadata_unavailable":
  case "market_fee_evidence_stale":
  case "durable_fee_current_market_unverified":
  case "durable_fee_market_observation_deadline_exceeded":
  case "durable_fee_unique_locked_model_required":
  case "durable_fee_feature_disabled":
  case "historical_fee_baseline_provenance_unverified":
  case "durable_fee_genuine_approved_terms_required":
  case "durable_fee_new_terms_require_review":
  case "durable_fee_entry_consent_revoked":
  case "durable_fee_startup_proof_unavailable":
  case "approved_fee_policy_changed_during_verification":
  case "production_entry_policy_revision_not_approved":
   return reason;
  default:return "public_release_runtime_fee_evidence_unavailable";
 }
}
async function review(owner:string,sha:string){
 const scope=await current(owner,sha);if(!scope)return reviewBlocked("public_release_account_scope_unavailable");
 const {a,p}=scope;
 let mode:"existing"|"durable_migration"|"uploaded_durable_migration"="existing",feeDigest=txt(p.fee_artifact_digest),captureId:string|null=null,baselineId:string|null=null,feeEffectiveDate:string|null=null;
 if(!isDurableFeeVersion(p.fee_policy_version)&&!parseV3FeeSource(txt(p.fee_source_url))){
  if(!a.killSwitchOn||a.executionEnabled)return reviewBlocked("public_release_fee_migration_requires_stopped_hold");
  if(platformFeeUploadEnabled()){
   const monetary=await verifyMonetaryFeeContract("STEP_11");
   const migration=await previewDurableFeeMigration(owner,UPLOADED_FEE_PROVENANCE);
   if(!monetary.ok||monetary.sourceKind!==UPLOADED_FEE_PROVENANCE||!migration.ok||!migration.candidateBaseline||
      migration.expectedPolicyHash!==a.policyHash||migration.candidateBaseline.digest!==monetary.sourceDigest)return reviewBlocked("public_release_uploaded_fee_migration_evidence_unavailable");
   mode="uploaded_durable_migration";feeDigest=migration.candidateBaseline.digest;
   baselineId=migration.candidateBaseline.baselineId;feeEffectiveDate=migration.candidateBaseline.effectiveDate;
  }else{
  // Publisher evidence preparation does not create a fee authority.
  await capturePlatformOfficialFeeV5();
  const binding=await bindPlatformFeeV5ToOwner(owner);
  if(!binding.ok)return reviewBlocked("public_release_fee_source_binding_unavailable");
  const monetary=await verifyMonetaryFeeContract("STEP_11");
  if(!monetary.ok||!monetary.monetaryFeeAuthorized||monetary.sourceDigest!==binding.digest)return reviewBlocked("public_release_monetary_terms_unverified");
  const migration=await previewDurableFeeMigration(owner);
  if(!migration.ok||!migration.candidateCapture||migration.expectedPolicyHash!==a.policyHash||
    migration.candidateCapture.digest!==binding.digest||String(migration.candidateCapture.captureId)!==binding.captureId)return reviewBlocked("public_release_fee_migration_evidence_unavailable");
  mode="durable_migration";feeDigest=binding.digest;captureId=binding.captureId;
  }
 }else{
  const fee=await readOwnedRuntimeFeeEvidence(pool,owner);
  if(!fee.ok)return reviewBlocked(feeReviewRefusal(fee.reason));
  if(fee.feeArtifactDigest!==feeDigest)return reviewBlocked("public_release_fee_digest_mismatch");
 }
 if(!HASH.test(feeDigest))return reviewBlocked("public_release_fee_digest_invalid");
 const limits={capitalLimitCents:Number(p.capital_limit_cents),maxEntryStakeCents:Number(p.max_entry_stake_cents),
  maxEntryAllInCents:Number(p.max_entry_all_in_cents),maxDailyLossCents:Number(p.max_daily_loss_cents),
  maxTotalLossCents:Number(p.max_total_loss_cents),maxOpenPositions:Number(p.max_open_positions),
  maxQuoteAgeMs:Number(p.max_quote_age_ms),maxFeeEvidenceAgeMs:Number(p.max_fee_evidence_age_ms)};
 if(!Object.values(limits).every(n=>Number.isSafeInteger(n)&&n>0))return reviewBlocked("public_release_limits_invalid");
 const latest=await current(owner,sha);
 if(!latest||digest(latest)!==digest(scope))return reviewBlocked("public_release_scope_changed_during_verification");
 const core={ownerId:owner,accountId:a.accountId,releaseSha:sha,policyHash:a.policyHash,
  policyVersion:Number(p.version),stakeCents:a.stakeCents,cashMicros:a.cashMicros,minimumExitMicros:10000,
  feeDigest,feeMode:mode,limits,
  ...(mode==="uploaded_durable_migration"?{feeSourceKind:UPLOADED_FEE_PROVENANCE,feeEffectiveDate,feeSourceAuthenticityVerified:false,baselineId}: {})};
 return {ok:true as const,scope,captureId,baselineId,review:{...core,scopeDigest:digest({core,keyFingerprint:a.keyFingerprint,policyId:p.id})}};
}
// Only the server's current ARM attempt can restore a separately recorded
// owner activation while its account fence is closed.
export function canRestoreRecordedActivationForArm(
 fence:ReturnType<typeof ownerArmFence>, exact:{ownerId:string;accountId:string;sha:string}, matches:number
){
 return fence?.phase==="PREPARING"&&fence.ownerId===exact.ownerId&&
  fence.accountId===exact.accountId&&fence.sha===exact.sha&&matches===1;
}
type ReleaseProgress=(stage:string)=>Promise<void>;
async function finishRelease(owner:string,sha:string,scope:Current,progress?:ReleaseProgress){
 await progress?.('release_scope');
 const a=scope.a,account=a.accountId,policyHash=a.policyHash;
 const exact={expectedSha:sha,accountId:account,policyHash};
 let standing=await standingExecutionStatus(owner);
 if(!standing.ok||standing.ownerId!==owner||standing.accountId!==account||standing.policyHash!==policyHash||standing.sha!==sha||!standing.ownerSelfAvailable)
  return no("public_release_owner_scope_changed");
 if(a.killSwitchOn){
  if(a.executionEnabled||standing.grantRevoked)return no("public_release_existing_authority_requires_reconciliation");
  const fence=ownerArmFence(), armScope={ownerId:owner,accountId:account,sha};
  let restoreRecordedActivation=false;
  if(!standing.grantExists&&canRestoreRecordedActivationForArm(fence,armScope,1)&&standing.reviewId&&standing.reviewQualificationId){
   // Require the exact immutable activation, current approval and its original
   // owner review. Only a released worker can use this no-prior-grant branch.
   const receipts=await pool.query(`SELECT o.id FROM public.v13_production_observation o
     JOIN private.strata_owner_sha_approvals a ON a.approval_id::text=o.payload->>'approvalId'
       AND a.owner_user_id=$1::uuid AND a.execution_account_id=$2 AND a.release_commit_sha=$3
       AND a.qualification_id::text=$6 AND a.revoked_at IS NULL
     JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=o.account_id
       AND w.owner_user_id=$1::uuid AND w.state='released' AND w.account_kill=false AND w.arm_requested=false
     WHERE o.account_id=$2 AND o.kind='OWNER_SELF_ACCOUNT_ACTIVATED'
       AND o.payload->>'ownerId'=$1::text AND o.payload->>'accountId'=$2 AND o.payload->>'sha'=$3
       AND o.payload->>'policyHash'=$4 AND o.payload->>'reviewId'=$5 AND o.payload->>'qualificationId'=$6
     LIMIT 2`,[owner,account,sha,policyHash,standing.reviewId,standing.reviewQualificationId]);
   restoreRecordedActivation=canRestoreRecordedActivationForArm(fence,armScope,receipts.rows.length);
  }
  await progress?.('release_qualification');
  if(standing.grantExists||restoreRecordedActivation){
   // The separate public owner confirmation already binds this exact build,
   // account, policy and cash. Reuse current authority through the existing
   // stopped-account restore service; never recreate or revive a grant.
   if(standing.grantExists&&!standing.grantActive)return no('public_release_existing_authority_requires_reconciliation');
   const restore=await ownerRestoreStatus(owner,sha);
   if(!restore.available||!('accountId' in restore)||restore.accountId!==account||restore.policyHash!==policyHash)return no(restore.reason);
   const q=await qualifyProtectiveRelease(owner);
   if(!q.ok||!('qualificationId' in q))return no(q.reason);
   await progress?.('release_authorization');
   const restored=await authorizeOwnerShaRelease(owner,{restoreExistingApproval:true,expectedSha:sha,
    expectedAccountId:account,expectedPolicyId:restore.policyId,expectedPolicyHash:policyHash,
    qualificationId:q.qualificationId,confirmation:OWNER_SHA_RELEASE_CONFIRM});
   if(!restored.ok)return no(restored.reason);
  }else{
  const request=await prepareActivationRequest(owner);
  if(!request.ok)return no(request.reason);
  let qid=txt(standing.reviewQualificationId),rid=txt(standing.reviewId);
  if(rid){
   // Reuse an exact immutable owner review; its qualification is checked
   // again by activateOwnerSelfAccount. Never replace expired/revoked consent.
   if(standing.reviewAuthority!=="OWNER_SELF_V1"||standing.ownerAuthorizerId!==owner||!UUID.test(qid)||!UUID.test(rid))
    return no("public_release_existing_review_requires_reconciliation");
  }else{
   // Refuse to re-create a revoked or ambiguous authority automatically.
   const prior=await pool.query("SELECT 1 FROM private.strata_standing_execution_reviews WHERE owner_user_id=$1::uuid AND execution_account_id=$2 AND release_commit_sha=$3 AND policy_hash=$4 LIMIT 1",[owner,account,sha,policyHash]);
   if(prior.rows.length)return no("public_release_prior_review_requires_reconciliation");
   const q=await qualifyProtectiveRelease(owner);
   if(!q.ok||!("qualificationId" in q)||!UUID.test(String(q.qualificationId)))return no(q.ok?"public_release_qualification_unconfirmed":q.reason);
   qid=String(q.qualificationId);
   const r=await recordOwnerSelfStandingReview(owner,{...exact,qualificationId:qid,confirmation:OWNER_SELF_REVIEW_CONFIRM});
   if(!r.ok||!("reviewId" in r)||!UUID.test(String(r.reviewId)))return no(r.reason);
   rid=String(r.reviewId);
  }
  await progress?.('release_authorization');
  const activation=await activateOwnerSelfAccount(owner,{...exact,qualificationId:qid,reviewId:rid,confirmation:OWNER_SELF_ACTIVATION_CONFIRM});
  if(!activation.ok)return no(activation.reason);
  }
 }else if(!a.executionEnabled)return no("public_release_execution_state_inconsistent");
 await progress?.('activation_readback');
 const active=await ownerSelfActivationOutcome(owner,sha);
 if(active.outcome!=="RECORDED"||!active.eligibilityCurrent||active.accountId!==account)return no("public_release_activation_readback_unverified");
 await progress?.('release_grant');
 standing=await standingExecutionStatus(owner);
 if(!standing.ok||standing.accountId!==account||standing.policyHash!==policyHash||standing.ownerId!==owner||
  standing.sha!==sha||standing.grantRevoked||standing.reviewAuthority!=="OWNER_SELF_V1"||standing.ownerAuthorizerId!==owner)
  return no("public_release_standing_readback_unverified");
 if(!standing.grantActive){
  if(standing.grantExists)return no("public_release_prior_grant_requires_reconciliation");
  const grant=await enrollContinuousGrant(owner,{...exact,confirmation:CONTINUOUS_OWNER_CONFIRM});
  if(!grant.ok)return no(grant.reason);
 }
 await progress?.('release_final_validation');
 const status=await reportOwnedActivation(pool,owner),fee=await readOwnedRuntimeFeeEvidence(pool,owner);
 const admission=await qualifyPublicIndependentLiveScope(pool,{ownerId:owner,accountId:account,releaseSha:sha});
 if(!status.readyForLive||status.accountId!==account||!fee.ok||fee.feeArtifactDigest!==scope.p.fee_artifact_digest||
  !admission||admission.policyHash!==policyHash||!await checkContinuousBootstrap(pool,owner,sha))
  return no("public_release_final_start_preflight_unverified");
 const stopped=await pool.query("SELECT 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='released' AND account_kill=false AND arm_requested=false LIMIT 2",[account,owner]);
 if(stopped.rows.length!==1)return no("public_release_worker_not_disarmed");
 return {...no("public_owner_ready_for_explicit_start"),ok:true as const,readyToTrade:true as const};
}
export async function publicReleaseAction(owner:string,raw:unknown,progress?:ReleaseProgress){
 const consent=parsePublicReleaseConsent(owner,raw),sha=deployedGitSha();
 if(!consent)return no("public_release_exact_owner_consent_required");
 if(!publicSelfServiceReleaseQualified(sha))return no("public_self_service_release_not_qualified");
 if(process.env.STRATA_OWNER_SELF_ACTIVATION_ENABLED!=="true"||
  process.env.STRATA_PROTECTIVE_EXIT_SIGNED_RELEASE!=="true"||process.env.STRATA_INDEPENDENT_LIVE_SOURCE_V1!=="true")
  return no("public_release_platform_execution_not_qualified");
 try{
  const verified=await review(owner,sha);
  if(!verified.ok)return no(verified.reason);
  if(consent.preview)return {...no("public_release_review_ready"),ok:true as const,review:verified.review};
  if(verified.review.scopeDigest!==consent.scopeDigest)return no("public_release_review_scope_changed");
  if(verified.review.feeMode==="durable_migration"||verified.review.feeMode==="uploaded_durable_migration"){
   const p=verified.scope.p,a=verified.scope.a;
   const source=verified.review.feeMode==="uploaded_durable_migration"?
    {sourceKind:HISTORICAL_SOURCE_KIND,baselineId:verified.baselineId,confirmation:UPLOADED_FEE_MIGRATION_CONFIRM,riskAcceptance:HISTORICAL_RISK_ACCEPTANCE}:
    {captureId:verified.captureId,confirmation:DURABLE_MIGRATION_CONFIRM,riskAcceptance:DURABLE_PUBLICATION_RISK_ACCEPTANCE};
   const migrated=await migrateOwnedDurableFeePolicy(owner,{accountId:a.accountId,...source,
    expectedPolicyHash:a.policyHash,expectedPolicyId:p.id,
    expectedPolicyVersion:Number(p.version),expectedSha:sha,modelId:attemptId(verified.review.scopeDigest)});
   if(!migrated.ok)return no(migrated.reason);
  }
  const next=await current(owner,sha);
  if(!next||next.a.accountId!==verified.scope.a.accountId||next.a.keyFingerprint!==verified.scope.a.keyFingerprint||
   next.a.stakeCents!==verified.scope.a.stakeCents||next.a.cashMicros!==verified.scope.a.cashMicros||
   next.p.fee_artifact_digest!==verified.review.feeDigest)return no("public_release_policy_migration_readback_unverified");
  if(verified.review.feeMode!=="existing"&&!isDurableFeeVersion(next.p.fee_policy_version))return no("public_release_durable_model_not_recorded");
  if(verified.review.feeMode==="existing"&&next.a.policyHash!==verified.scope.a.policyHash)return no("public_release_policy_changed");
  if(riskColumns.some(k=>String(next.p[k])!==String(verified.scope.p[k])))return no("public_release_risk_settings_changed");
  return await finishRelease(owner,sha,next,progress);
 }catch{return no("public_release_outcome_unconfirmed_refresh_records");}
}
