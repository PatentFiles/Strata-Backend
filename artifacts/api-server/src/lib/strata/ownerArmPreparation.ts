import {bindDirectionRecheck} from './ownerDirectionScope';
import {recoverStrikeExitFeeHold} from './ownerStrikeFeeRecovery';
import {withApprovedPolicyReleaseRenewal} from './ownerPolicyReleaseRenewal';
import {createHash} from 'node:crypto';
import {pool} from '@workspace/db';
import type {UserScopePort} from '../../routes/userExecutionRouter';
import {deployedGitSha} from './deployedGitSha';
import {withStrikeStartAllocation} from '../strike/v4/startAllocation';
import {withOwnerArmFence,type OwnerArmFence} from './ownerArmContext';
import {withStrikeArmMarketReads} from '../strike/v4/armMarketReads';
import {type ArmDatabase,armNo,UUID,HASH,requireArm,safeArmReason,beginOwnerArm,readOwnerArmOutcome,
  ownerArmProgress,finishOwnerArm,blockOwnerArm,beginPreparedStart,finishPreparedStart,readCurrentOwnerArm} from './ownerArmStore';
import {readOwnerArmScope,holdForOwnerArm,unchangedArmMoney,OWNER_ARM_CONFIRM,OWNER_START_CONFIRM,type OwnerArmScope} from './ownerArmScope';
import {refreshOwnerCommissioningCash} from './ownerCommissioningCashTransition';
import {DURABLE_REAUTH_CONFIRM,durableFeeReauthorizationPreview,reauthorizeDurableFeeRelease,durableFeeReauthorizationOutcome} from './durableFeeReauthorization';
import {parseDurableFeeSource} from './durableFeeConsumers';
import {durableReleaseMatch} from './durableFeeReleaseBinding';
import {HISTORICAL_RISK_ACCEPTANCE} from './historicalOwnerFeeBaseline';
import {publicReleaseAction,REVIEW_PUBLIC_RELEASE,CONFIRM_PUBLIC_RELEASE} from './publicCommissioningRelease';
import {verifyPersonalStartupAuthority} from './personalStartupAuthority';
import {renewWarrenReleaseOnArm} from './ownerWarrenSelectionRenewal';

const isRecord=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const derivedUuid=(input:string)=>{
  const h=createHash('sha256').update(input).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
};
export function parseOwnerArmBody(body:unknown):{requestId:string;scopeDigest:string}|null {
  if(!isRecord(body)||Object.keys(body).sort().join(',')!=='confirmation,requestId,scopeDigest'||
    body.confirmation!==OWNER_ARM_CONFIRM||!UUID.test(String(body.requestId))||!HASH.test(String(body.scopeDigest)))return null;
  return {requestId:String(body.requestId),scopeDigest:String(body.scopeDigest)};
}

/** Fee consent is renewed only for the exact immutable model reviewed by the
 * owner. No changed PDF, source digest, risk limit or revoked authority can be
 * substituted. A lost acknowledgement is resolved by the same attempt ID. */
async function ensureArmFee(scope:OwnerArmScope,fence:OwnerArmFence) {
  const modelId=parseDurableFeeSource(scope.feeSource);
  if(!modelId)return; // Initial commissioning uses the existing scoped public migration below.
  const bound=await pool.query(`SELECT m.model_id FROM private.strata_durable_owner_fee_model m
    WHERE m.model_id=$1::uuid AND m.owner_user_id=$2::uuid AND m.execution_account_id=$4
      AND m.approved_policy_hash=$5 AND m.official_source_digest=$6 AND ${durableReleaseMatch('$3')}`,
    [modelId,scope.ownerId,scope.releaseSha,scope.accountId,scope.policyHash,scope.feeDigest]);
  if(bound.rows.length===1)return; // Runtime verification still checks publication/revocation/market freshness.
  requireArm(bound.rows.length===0,'owner_arm_fee_binding_ambiguous');
  const authorizationId=derivedUuid(`owner-arm-fee-v1:${fence.requestId}`);
  // Outcome lookup uses the request, owner and release. A stake edit creates
  // a different model and policy, even when the fee document stays identical.
  // Verify both a recovered outcome and the acknowledgement after a write.
  const checkReceipt=(r:Awaited<ReturnType<typeof durableFeeReauthorizationOutcome>>,originalSha?:unknown)=>{
    requireArm(r.outcome==='RECORDED'&&r.authorizationId===authorizationId&&
      r.ownerId===scope.ownerId&&r.accountId===scope.accountId&&r.sha===scope.releaseSha&&
      r.modelId===modelId&&r.policyHash===scope.policyHash&&r.sourceDigest===scope.feeDigest&&
      typeof r.originalSha==='string'&&/^[a-f0-9]{40}$/.test(r.originalSha)&&r.originalSha!==scope.releaseSha&&
      (originalSha===undefined||r.originalSha===originalSha)&&
      r.confirmation===DURABLE_REAUTH_CONFIRM&&r.riskAcceptance===HISTORICAL_RISK_ACCEPTANCE,
      'owner_arm_fee_receipt_scope_changed');
  };
  const previous=await durableFeeReauthorizationOutcome(scope.ownerId,authorizationId,scope.releaseSha);
  if(previous.outcome==='RECORDED')return checkReceipt(previous);
  requireArm(previous.outcome!=='REJECTED','owner_arm_fee_attempt_rejected');
  const preview=await durableFeeReauthorizationPreview(scope.ownerId);
  requireArm(preview.ok&&'modelId' in preview,'reason' in preview?preview.reason:'owner_arm_fee_review_unavailable');
  requireArm(preview.modelId===modelId&&preview.accountId===scope.accountId&&preview.sha===scope.releaseSha&&
    preview.policyHash===scope.policyHash&&preview.sourceDigest===scope.feeDigest,'owner_arm_fee_terms_changed_review_required');
  const result=await reauthorizeDurableFeeRelease(scope.ownerId,{
    authorizationId,accountId:scope.accountId,modelId,originalSha:preview.originalSha,
    expectedSha:scope.releaseSha,policyHash:scope.policyHash,sourceDigest:scope.feeDigest,
    confirmation:preview.confirmation,riskAcceptance:HISTORICAL_RISK_ACCEPTANCE,
  });
  const readback=await durableFeeReauthorizationOutcome(scope.ownerId,authorizationId,scope.releaseSha);
  requireArm(readback.outcome==='RECORDED',result.reason);
  checkReceipt(readback,preview.originalSha);
}

/** Explicit dependency surface makes orchestration testable without production
 * credentials. The HTTP entrypoint below never accepts or supplies overrides. */
export interface OwnerArmStages {
  progress(stage:string):Promise<void>;
  hold():Promise<void>;
  reconcile():Promise<{ok:boolean;reason:string}>;
  fee():Promise<void>;
  qualify():Promise<{ok:boolean;reason:string}>;
  final():Promise<void>;
}
/** Retry only the confirmed pre-COMMIT economic-discharge freshness refusal.
 * Both stages obtain new signed evidence on every call. Recheck the durable
 * attempt fence before each retry; never reuse stale evidence, retry an
 * ambiguous commit, change money terms, or automatically START the worker. */
async function runFreshArmStage(
  steps:OwnerArmStages,stage:'reconciling'|'qualifying',
  work:()=>Promise<{ok:boolean;reason:string}>,
):Promise<void> {
  const maxAttempts=3;
  for(let attempt=1;attempt<=maxAttempts;attempt++){
    await steps.progress(stage);
    const result=await work();
    if(result.ok)return;
    if(result.reason!=='economic_discharge_final_snapshot_expired'||attempt===maxAttempts)
      requireArm(false,result.reason);
  }
}

export async function runOwnerArmStages(steps:OwnerArmStages):Promise<void> {
  await steps.progress('stopping_boundary'); await steps.hold();
  await runFreshArmStage(steps,'reconciling',()=>steps.reconcile());
  await steps.progress('fee_authorization'); await steps.fee();
  await runFreshArmStage(steps,'qualifying',()=>steps.qualify());
  await steps.progress('final_checks'); await steps.final();
}

/** An optional early receipt is delivered only after beginOwnerArm commits the
 * owner-scoped request. The same function still performs every financial and
 * release check; a response is not an ARM approval or a START instruction. */
export async function prepareOwnerArm(owner:string,body:unknown,port:UserScopePort,
  onAccepted?: (receipt:Awaited<ReturnType<typeof readOwnerArmOutcome>>)=>void) {
  const parsed=parseOwnerArmBody(body);
  if(!UUID.test(owner)||!parsed)return armNo('owner_arm_explicit_scoped_consent_required');
  let fence:OwnerArmFence|undefined;
  const armStartedAt=Date.now();
  let lastStage='account';
  try {
    // A duplicate after policy migration must read its original durable result,
    // rather than try to reinterpret the original consent against a new hash.
    const prior=await pool.query(`SELECT scope_digest FROM private.strata_owner_arm_attempt
      WHERE request_id=$1::uuid AND owner_user_id=$2::uuid`,[parsed.requestId,owner]);
    if(prior.rows.length) {
      requireArm(prior.rows.length===1&&prior.rows[0].scope_digest===parsed.scopeDigest,'owner_arm_request_scope_changed');
      return readOwnerArmOutcome(owner,parsed.requestId);
    }
    const scope=await readOwnerArmScope(owner,{allowRecoverableHold:true});
    requireArm(scope.scopeDigest===parsed.scopeDigest,'owner_arm_review_changed');
    const view=await port.settings(owner);
    requireArm(view.ownerUserId===owner&&view.workerRunning===false,'owner_arm_stop_running_worker_first');
    // Proven stale-worker recovery is deliberately not inferred from an old
    // heartbeat. Its existing signed recovery service is used only when the
    // real process registry can prove this owner is not scheduled.
    const needsLeaseRecovery=view.workerLeaseState==='owned';
    const recheck=scope.directionLink?bindDirectionRecheck(scope.directionLink,owner,parsed.requestId,scope.scopeDigest):undefined;
    const started=await beginOwnerArm({owner,account:scope.accountId,requestId:parsed.requestId,
      scopeDigest:parsed.scopeDigest,sha:scope.releaseSha,expectedEpoch:scope.controlEpoch,
      reviewedDirection:scope.directionLink?.mode});
    if(!started)return readOwnerArmOutcome(owner,parsed.requestId);
    fence=started;
    // beginOwnerArm has committed before this point. A fast PREPARING receipt
    // lets the browser follow the SAME requestId by GET while signed exchange
    // history, owner review and release activation run on the server.
    if(onAccepted){
      const accepted=await readOwnerArmOutcome(owner,parsed.requestId);
      if(accepted.ok&&accepted.state==='PREPARING'){
        try{onAccepted(accepted);}catch{
          // A disconnected HTTP client cannot cancel an already committed ARM
          // preparation. All later controls remain fenced and separately gated.
          console.warn(JSON.stringify({event:'owner_arm_receipt_delivery_failed'}));
        }
      }
    }
    await withOwnerArmFence(fence,()=>withStrikeArmMarketReads(pool,scope,async()=>{
      await runOwnerArmStages({
        progress:async stage=>{
          lastStage=stage;
          await ownerArmProgress(started,stage);
          console.info(JSON.stringify({event:'owner_arm_stage',stage,elapsedMs:Date.now()-armStartedAt}));
        },
        hold:async()=>{
          if(needsLeaseRecovery){
            requireArm(typeof port.recoverArmLease==='function','owner_arm_worker_recovery_unavailable');
            const recovery=await port.recoverArmLease(owner);requireArm(recovery.ok,recovery.reason);
          }
          await holdForOwnerArm(started,scope);
          if(scope.recoveryReason)await recoverStrikeExitFeeHold(scope);
          // The owner has explicitly requested ARM for this exact SHA. Rotate
          // only an unchanged saved Warren release binding; never select a new
          // strategy or alter financial limits. This happens AFTER the local
          // stopped/flat fencing and BEFORE the final exact-SHA checks.
          await renewWarrenReleaseOnArm(scope);
        },
        reconcile:()=>refreshOwnerCommissioningCash(owner),
        fee:()=>ensureArmFee(scope,started),
        qualify:()=>withApprovedPolicyReleaseRenewal(scope,async()=>{
          requireArm(deployedGitSha()===scope.releaseSha,'owner_arm_release_changed');
          lastStage='release_review';
          await ownerArmProgress(started,lastStage);
          console.info(JSON.stringify({event:'owner_arm_stage',stage:lastStage,elapsedMs:Date.now()-armStartedAt}));
          const review=await publicReleaseAction(owner,{expectedOwnerId:owner,confirmation:REVIEW_PUBLIC_RELEASE});
          requireArm(review.ok&&review.review,review.reason);
          const r=review.review;
          requireArm(r.ownerId===owner&&r.accountId===scope.accountId&&r.releaseSha===scope.releaseSha&&
            r.feeDigest===scope.feeDigest&&r.stakeCents===scope.stakeCents&&
            r.limits.capitalLimitCents===scope.limits.capital_limit_cents&&
            r.limits.maxEntryStakeCents===scope.limits.max_entry_stake_cents&&
            r.limits.maxEntryAllInCents===scope.limits.max_entry_all_in_cents&&
            r.limits.maxDailyLossCents===scope.limits.max_daily_loss_cents&&
            r.limits.maxTotalLossCents===scope.limits.max_total_loss_cents&&
            r.limits.maxOpenPositions===scope.limits.max_open_positions&&
            r.limits.maxQuoteAgeMs===scope.limits.max_quote_age_ms&&
            r.limits.maxFeeEvidenceAgeMs===scope.limits.max_fee_evidence_age_ms,
            'owner_arm_changed_financial_terms_require_review');
          lastStage='release_confirmation';
          await ownerArmProgress(started,lastStage);
          console.info(JSON.stringify({event:'owner_arm_stage',stage:lastStage,elapsedMs:Date.now()-armStartedAt}));
          const result=await publicReleaseAction(owner,{expectedOwnerId:owner,confirmation:CONFIRM_PUBLIC_RELEASE,scopeDigest:r.scopeDigest},async stage=>{
            lastStage=stage;
            await ownerArmProgress(started,stage);
            console.info(JSON.stringify({event:'owner_arm_stage',stage,elapsedMs:Date.now()-armStartedAt}));
          });
          return {ok:result.ok&&result.readyToTrade,reason:result.reason};
        }),
        final:async()=>{
          const next=await readOwnerArmScope(owner,{priorDirectionScope:scope.scopeDigest,recheck});
          requireArm(unchangedArmMoney(scope,next),'owner_arm_changed_financial_terms_require_review');
          const release=await verifyPersonalStartupAuthority(pool,owner);
          requireArm(release.ok,release.ok?'owner_arm_release_unverified':release.reason);
          await finishOwnerArm(started,{policyHash:next.policyHash,feeDigest:next.feeDigest,fingerprint:next.fingerprint,stakeCents:next.stakeCents});
        },
      });
    }));
    const complete=await readOwnerArmOutcome(owner,parsed.requestId);
    console.info(JSON.stringify({event:'owner_arm_finished',stage:lastStage,elapsedMs:Date.now()-armStartedAt,
      status:complete.ok?complete.state:'outcome_unverified'}));
    return complete;
  }catch(error){
    const reason=safeArmReason(error);
    console.warn(JSON.stringify({event:'owner_arm_failed',stage:lastStage,elapsedMs:Date.now()-armStartedAt,
      failureCategory:reason.startsWith('owner_')||reason.startsWith('public_')?reason:'stage_refused'}));
    if(reason==='owner_arm_already_preparing')return readCurrentOwnerArm(owner);
    if(fence)await blockOwnerArm(fence,reason).catch(()=>undefined);
    return {...armNo(reason),requestId:parsed.requestId};
  }
}

// Only the explicit prepared START accepts this confirmation. The client
// echoes an existing approved ceiling, never a requested policy amendment.
export function parseStrikeStartAllocation(value:unknown){
 if(!isRecord(value)||Object.keys(value).sort().join(',')!=='ceilingCents,confirmation,policyHash'||
   value.confirmation!=='USE_SAVED_STRIKE_ALLOCATION_V1'||typeof value.policyHash!=='string'||
   !HASH.test(value.policyHash)||!Number.isSafeInteger(value.ceilingCents)||Number(value.ceilingCents)<1)return null;
 return Object.freeze({policyHash:value.policyHash,ceilingCents:Number(value.ceilingCents)});
}

export async function startPreparedOwner(owner:string,body:unknown,port:UserScopePort,db:ArmDatabase=pool) {
  const extra=isRecord(body)&&Object.hasOwn(body,'strikeAllocation');
  const allocation=extra?parseStrikeStartAllocation(body.strikeAllocation):null;
  const hasRange=isRecord(body)&&Object.hasOwn(body,'strikeEntryRange');
  const range=hasRange?body.strikeEntryRange:undefined;
  const keys=['confirmation','requestId',...(extra?['strikeAllocation']:[]),...(hasRange?['strikeEntryRange']:[])];
  if(!UUID.test(owner)||!isRecord(body)||(extra&&!allocation)||(hasRange&&range!=='ONE_TO_FIFTEEN')||
    Object.keys(body).sort().join(',')!==keys.join(',')||
    body.confirmation!==OWNER_START_CONFIRM||!UUID.test(String(body.requestId)))return armNo('owner_start_explicit_prepared_consent_required');
  let fence:OwnerArmFence|undefined;
  try {
    fence=await beginPreparedStart(owner,String(body.requestId),deployedGitSha(),db,
      range==='ONE_TO_FIFTEEN'?range:undefined);
    const activeFence=fence;
    return await withOwnerArmFence(activeFence,async()=>{
      // Reconcile immediately before START rather than making stale cash a
      // disabled browser button. START itself still runs signed full history,
      // risk, current market, release and atomic worker-lease checks.
      const cash=await port.reconcileCash(owner,{confirmation:'RECORD_OWNED_SUBACCOUNT_CASH'});
      requireArm(cash.ok,cash.reason);
      const run=()=>port.control(owner,'START');
      const result=allocation?await withStrikeStartAllocation(allocation,run):await run();
      requireArm(result.ok,result.reason??'owner_start_not_confirmed');
      await finishPreparedStart(activeFence,db);
      return {...result,version:'OWNER_START_V1' as const,requestId:activeFence.requestId};
    });
  }catch(error){
    const reason=safeArmReason(error);
    if(fence)await blockOwnerArm(fence,reason,db).catch(()=>undefined);
    // No automatic START retry: a failed transport/write acknowledgement may
    // follow a successful worker schedule. Read actual bot status and outcome.
    return {ok:false as const,version:'OWNER_START_V1' as const,reason,outcomeUnknown:true as const,requestId:String(body.requestId)};
  }
}
