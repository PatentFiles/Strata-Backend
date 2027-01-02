import {GTB_ID,GTB_HASH,GTB_CONSENT,GTB_LEGACY_HASH,splitSizing} from '../gtb/identity';
import {trialRisk} from "../strike/v5/trialRisk";
import {fixedReceipt} from "../strike/v5/fixedRelease";
import {FIXED_ID,FIXED_HASH,FIXED_CONSENT,V5_TRIAL_ID,V5_TRIAL_HASH,TRIAL_CONSENT,WARREN_V5_BOT_ID,WARREN_V5_PARAMETER_HASH} from '../strike/v5/spec';
import {liveV5Enabled,verifiedRelease,releaseQuery,type ReleaseRow} from '../strike/v5/modelRelease';
import {hasRecordedOwnerPolicyApproval} from './ownerApprovedPolicyRenewal';
import {randomUUID} from 'node:crypto';
import {WARREN_BOT,WARREN_BOT_HASH} from './warrenBotIdentity';
export {WARREN_BOT,WARREN_BOT_HASH} from './warrenBotIdentity';
import {LEGACY_WARREN_BOT,STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH,WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH,warrenCatalogFingerprint} from './warrenStrikeIdentity';
export {LEGACY_WARREN_BOT,STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH,WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH} from './warrenStrikeIdentity';

import {V13_CHAMPION_PARAMETER_HASH,V13_CHAMPION_PARAMETER_SET} from '@workspace/v13-strategy';
import {WARREN_BUFFETT_SPEC} from './warrenBuffett';
import {deployedGitSha} from '../strata/deployedGitSha';
import {unresolvedEconomicExposureSQL} from '../strata/economicExitDischargeScope';

export const CHAMPION_BOT=V13_CHAMPION_PARAMETER_SET.id;
export const BOT_SELECT_CONFIRM='I_SELECT_THIS_EXACT_BOT_FOR_MY_OWN_STOPPED_ACCOUNT_V1';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HEX=/^[a-f0-9]{64}$/;
const SHA=/^[a-f0-9]{40}$/;
const digest=(bot:string)=>warrenCatalogFingerprint(bot,V13_CHAMPION_PARAMETER_HASH,CHAMPION_BOT);
type Q={query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[],rowCount?:number|null}>};
type Db=Q&{connect():Promise<Q&{release(err?:Error):void}>};
const error=(reason:string)=>({ok:false as const,reason,selectionChanged:false as const,workerStarted:false as const,ordersSubmitted:false as const});
export function qualifiedWarrenRelease(sha=deployedGitSha(),env=process.env):boolean{
 return env.NODE_ENV==='production'&&env.STRATA_WARREN_BUFFETT_LIVE_ENABLED==='true'&&
  SHA.test(sha)&&env.STRATA_WARREN_BUFFETT_LIVE_SHA===sha&&env.RAILWAY_GIT_COMMIT_SHA===sha;
}
export async function readRuntimeBotChoice(db:Q,owner:string,account:string,policyHash:string,sha:string):Promise<typeof CHAMPION_BOT|typeof STRIKE_WARREN_BOT|typeof LEGACY_WARREN_BOT|typeof WARREN_V5_DATA_BOT_ID|typeof FIXED_ID|typeof V5_TRIAL_ID|typeof WARREN_V5_BOT_ID|typeof GTB_ID>{
 if(!UUID.test(owner)||!HEX.test(policyHash)||!SHA.test(sha))throw Error('bot_runtime_scope_invalid');
 const r=await db.query(`SELECT bot_id,bot_fingerprint,policy_hash,release_sha FROM private.strata_owner_bot_selection WHERE owner_user_id=$1::uuid AND execution_account_id=$2 LIMIT 2`,[owner,account]);
 return verifiedBotChoice(r.rows,owner,policyHash,sha);
}
export function verifiedBotChoice(rows:Record<string,unknown>[],owner:string,policyHash:string,sha:string):typeof CHAMPION_BOT|typeof STRIKE_WARREN_BOT|typeof LEGACY_WARREN_BOT|typeof WARREN_V5_DATA_BOT_ID|typeof FIXED_ID|typeof V5_TRIAL_ID|typeof WARREN_V5_BOT_ID|typeof GTB_ID{
 if(!Array.isArray(rows)||!UUID.test(owner)||!HEX.test(policyHash)||!SHA.test(sha))throw Error('bot_runtime_scope_invalid');
 if(!rows.length)return CHAMPION_BOT; // Historical owners remain on the immutable original champion.
 if(rows.length!==1)throw Error('bot_runtime_selection_ambiguous');
 const s=rows[0]!,hash=digest(String(s.bot_id));
 if(!hash||s.bot_fingerprint!==hash||s.policy_hash!==policyHash||s.release_sha!==sha)throw Error('bot_runtime_selection_stale');
 // Saved legacy identity stays readable for attribution, frozen-engine tests and
 // rollback. Owner ARM/START still refuse it and never fall back to STRIKE.
 if(s.bot_id!==CHAMPION_BOT&&s.bot_id!==STRIKE_WARREN_BOT&&s.bot_id!==LEGACY_WARREN_BOT&&s.bot_id!==WARREN_V5_DATA_BOT_ID&&s.bot_id!==WARREN_V5_BOT_ID&&s.bot_id!==V5_TRIAL_ID&&s.bot_id!==FIXED_ID&&s.bot_id!==GTB_ID)throw Error('bot_runtime_selection_unrecognized');
 return s.bot_id as typeof CHAMPION_BOT|typeof STRIKE_WARREN_BOT|typeof LEGACY_WARREN_BOT|typeof WARREN_V5_DATA_BOT_ID|typeof FIXED_ID|typeof V5_TRIAL_ID|typeof WARREN_V5_BOT_ID|typeof GTB_ID;
}
export async function assertOwnedBotAtOrder(db:Q,owner:string,account:string,policyHash:string,sha:string,bot:string):Promise<void>{
 const live=await readRuntimeBotChoice(db,owner,account,policyHash,sha);
 if(live!==bot)throw Error('bot_selection_changed_before_order');
}
async function fundedV5Available(db:Q,ownerId:string,accountId:string,policyHash:string,releaseSha:string,trial:boolean|"fixed"=false,feeHash?:unknown){
 if(!liveV5Enabled()||releaseSha!==deployedGitSha())return false;
 try{
  const result=await db.query(releaseQuery,[accountId,ownerId,trial==="fixed"?FIXED_HASH:trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH,releaseSha]);
  const receipt=trial==="fixed"
    ?fixedReceipt(result.rows[0],{ownerId,accountId,policyHash,releaseSha},Date.now())
    :verifiedRelease(result.rows[0] as ReleaseRow,{ownerId,accountId,policyHash,releaseSha},Date.now(),trial);
  if(!receipt)return false;
  if(!trial)return true;
  return receipt.manifest.feeScheduleDigest===feeHash&&(await trialRisk(db,accountId,ownerId,trial==="fixed")).remainingMicros!=="0";
 }catch{return false;}
}
export async function readOwnerBotCatalog(owner:string,db:Q,includeGtb=false){
 if(!UUID.test(owner))return error('authenticated_owner_required');
 let rows:Record<string,unknown>[];
 try{rows=(await db.query(`SELECT a.id,a.fee_artifact_digest,a.kill_switch,a.execution_enabled,a.commissioned,a.cash_precision_verified,
 a.cash_micros::text,a.blocked_reason,a.reserved_micros::text,
 a.reconciled_at,a.policy_id,p.state policy_state,p.policy_hash,p.strategy_parameter_set_id,p.strategy_parameter_hash,
 (SELECT count(*)::int FROM public.v13_production_position x WHERE x.account_id=a.id AND x.quantity_hundredths<>0) open_positions,
 (SELECT count(*)::int FROM public.v13_production_intent i WHERE i.account_id=a.id AND
  (i.terminal IS DISTINCT FROM TRUE OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN') OR i.reserved_micros<>0)${unresolvedEconomicExposureSQL('i.account_id','i.client_order_id','i.kind')}) unresolved_intents,
 (SELECT count(*)::int FROM private.kalshi_owner_topups t
  WHERE t.execution_account_id=a.id AND t.owner_user_id=a.owner_user_id
  AND t.state='active') active_topups,
 (SELECT count(*)::int FROM private.strata_emergency_exit_reservations x WHERE x.execution_account_id=a.id AND
  x.state IN ('PREPARED','DISPATCHED','UNKNOWN')${unresolvedEconomicExposureSQL('x.execution_account_id','x.client_order_id')}) pending_exits,
 w.state worker_state,w.arm_requested,w.account_kill,
 s.bot_id selected_bot,s.bot_fingerprint selected_fingerprint,s.policy_hash selected_policy_hash,
 s.release_sha selection_sha,s.revision selection_revision,
 (to_regclass('private.strata_gtb_source') IS NOT NULL AND (${splitSizing?'false':'true'} OR EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('private.strata_gtb_selection')
      AND conname='gtb_sizing_consent_v2' AND convalidated))) gtb_ready
 FROM public.v13_production_account a
 LEFT JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
 LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 LEFT JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
 WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 LIMIT 2`,[owner])).rows;}catch{return error('owner_bot_catalog_schema_unavailable');}
 if(rows.length!==1)return error('owned_account_missing_or_ambiguous');
 const a=rows[0]!,sha=deployedGitSha();
 const selected=typeof a.selected_bot==='string'?a.selected_bot:CHAMPION_BOT;
 const expectedSet=selected===LEGACY_WARREN_BOT?WARREN_BUFFETT_SPEC.baseStrategyId:CHAMPION_BOT;
 const expectedHash=selected===LEGACY_WARREN_BOT?WARREN_BUFFETT_SPEC.baseParameterHash:V13_CHAMPION_PARAMETER_HASH;
 const policyOk=a.policy_state==='APPROVED'&&a.strategy_parameter_set_id===expectedSet&&
   a.strategy_parameter_hash===expectedHash&&HEX.test(String(a.policy_hash));
 // Show earlier GTB choices for replacement. They can never start the new allocator.
 const priorGtb=splitSizing&&selected===GTB_ID&&a.selected_fingerprint===GTB_LEGACY_HASH;
 const selectionValid=!a.selected_bot||priorGtb||digest(selected)===a.selected_fingerprint;
 // Changing approved financial terms requires a fresh *separate* owner review.
 // Only a release SHA rotation with the exact unchanged policy is eligible
 // for automatic reauthorization from the owner's deliberate ARM click.
 // A disabled release must leave the saved identity visible for an
 // explicit switch back. Do not offer automatic renewal of an unqualified bot.
 const warrenLive=true;
 const legacyUpgrade=selected===LEGACY_WARREN_BOT;
 const funded=policyOk&&await fundedV5Available(db,owner,String(a.id),String(a.policy_hash),sha);
 const fixed=policyOk&&await fundedV5Available(db,owner,String(a.id),String(a.policy_hash),sha,"fixed",a.fee_artifact_digest);
 const fixedRisk=selected===FIXED_ID?await trialRisk(db,String(a.id),owner,true).catch(()=>null):null;
 const trial=policyOk&&await fundedV5Available(db,owner,String(a.id),String(a.policy_hash),sha,true,a.fee_artifact_digest);
 const savedTrial=selected===V5_TRIAL_ID?await trialRisk(db,String(a.id),owner).catch(()=>null):null;
 const unavailable=(selected===FIXED_ID&&!fixed)||(selected===WARREN_V5_BOT_ID&&!funded)||(selected===V5_TRIAL_ID&&!trial);
 const selectionPolicyChanged=Boolean(a.selected_bot&&selectionValid&&a.selected_policy_hash!==a.policy_hash);
 // Explicit proof for mixed-version frontend/backend rollout: older backends
 // do not expose this flag and therefore cannot authorize automatic renewal.
 const releaseOnlyReauthorization=Boolean(selected!==GTB_ID&&selected!==FIXED_ID&&selected!==V5_TRIAL_ID&&!legacyUpgrade&&!unavailable&&policyOk&&a.selected_bot&&selectionValid&&!selectionPolicyChanged&&a.selection_sha!==sha);
 // A prior explicit owner risk SAVE is distinct from unchanged-term release renewal.
 const savedPolicyReauthorization=Boolean(selected!==GTB_ID&&selected!==FIXED_ID&&selected!==V5_TRIAL_ID&&!legacyUpgrade&&!unavailable&&policyOk&&selectionPolicyChanged&&
  await hasRecordedOwnerPolicyApproval(db,{owner,account:String(a.id),policyId:String(a.policy_id),
   policyHash:String(a.policy_hash),selectedPolicyHash:String(a.selected_policy_hash)}));
 const requiresReauthorization=Boolean(policyOk&&a.selected_bot&&selectionValid&&
   (priorGtb||legacyUpgrade||unavailable||a.selected_policy_hash!==a.policy_hash||a.selection_sha!==sha));
 const botId=policyOk&&selectionValid?selected:null;
 // A lease state is not sufficient on its own. An inconsistent account/lease pair
 // must never be presented as safely stopped or eligible to select a live bot.
 const killed=a.kill_switch===true&&a.execution_enabled===false&&
   (a.worker_state===null||
    (a.worker_state==='killed'&&a.arm_requested===false&&a.account_kill===true));
 const released=a.worker_state==='released'&&a.arm_requested===false&&a.account_kill===false&&
   ((a.kill_switch===false&&a.execution_enabled===true)||
    (a.kill_switch===true&&a.execution_enabled===false));
 const stopped=killed||released;
 const protectiveStopping=a.worker_state==='owned'&&a.arm_requested===false&&a.account_kill===false;
 const protectiveExposure=Number(a.open_positions)>0||Number(a.unresolved_intents)>0||
  Number(a.pending_exits)>0||String(a.reserved_micros)!=='0';
 const readTime=Date.parse(String(a.reconciled_at??''));
 const fresh=Number.isFinite(readTime)&&readTime<=Date.now()&&Date.now()-readTime<900_000;
 const flat=Number(a.open_positions)===0&&Number(a.unresolved_intents)===0&&Number(a.pending_exits)===0;
 // A real funding maintenance hold cannot grant trading authority, but a
 // KILLed, safely stopped flat account with exactly one active transfer plan
 // can stage a strategy preference. Signed cash stays mandatory for ARM/START.
 const fundingStaging=a.blocked_reason==='owner_topup_maintenance'&&
  a.commissioned===true&&a.cash_precision_verified===true&&
  a.execution_enabled===false&&a.kill_switch===true&&
  Number(a.active_topups)===1&&/^(0|[1-9]\d*)$/.test(String(a.cash_micros))&&
  stopped&&String(a.reserved_micros)==='0'&&flat;
 const eligible=policyOk&&selectionValid&&stopped&&
  (a.blocked_reason===null||fundingStaging)&&
  String(a.reserved_micros)==='0'&&flat&&(fresh||fundingStaging);
 return {ok:true as const,version:'OWNER_BOT_CATALOG_V2' as const,accountId:String(a.id),
  releaseSha:sha,policyHash:policyOk?String(a.policy_hash):null,
  selectionRevision:Number(a.selection_revision??0),currentBotId:botId,
  currentPolicyVerified:policyOk&&selectionValid&&!requiresReauthorization,requiresReauthorization,
  releaseOnlyReauthorization,savedPolicyReauthorization,workerMayBeActive:!stopped,
  fixedReversalStatus:fixed?'AVAILABLE':!liveV5Enabled()?'DISABLED':
    fixedRisk?.remainingMicros==='0'?'LOSS_LIMIT':'RELEASE_OR_ACCOUNT_REQUIRED',
  ...(fixedRisk?{reversalRisk:fixedRisk}:{}),
  ...(savedTrial?{trialRisk:savedTrial}:{}),
  openPositions:Number(a.open_positions),unresolvedIntents:Number(a.unresolved_intents),
  pendingProtectiveExits:Number(a.pending_exits),
  protectiveManagementPending:protectiveStopping&&protectiveExposure,
  selectionEnabled:eligible,fundingHoldSelectionOnly:fundingStaging,
  executionAuthority:'ACCOUNT_OWNER_ONLY' as const,
   reason:eligible&&fundingStaging?'owner_bot_choice_pending_funding_reconciliation':
    eligible&&legacyUpgrade?'warren_strike_upgrade_required':
    eligible&&unavailable?'owner_bot_selected_release_unavailable':
    eligible?(requiresReauthorization?
    (selectionPolicyChanged?(savedPolicyReauthorization?'owner_bot_requires_saved_policy_reauthorization':
     'owner_bot_changed_financial_policy_requires_review'):'owner_bot_requires_exact_release_reauthorization'):
    'owner_can_review_strategy_change'):
   !policyOk?'owner_bot_policy_not_approved':!selectionValid?'owner_bot_selection_invalid':
    !stopped?(protectiveStopping
     ?(protectiveExposure?'owner_bot_protective_exposure_pending':'owner_bot_worker_releasing')
     :'owner_bot_worker_not_stopped'):a.blocked_reason!==null?'owner_bot_financial_hold':
   String(a.reserved_micros)!=='0'?'owner_bot_cash_reserved':!flat?'owner_bot_unresolved_exposure':
   !fresh?'owner_bot_cash_reconciliation_stale':'owner_bot_change_not_ready',
  bots:[{id:CHAMPION_BOT,name:'C52/C53',parameterHash:V13_CHAMPION_PARAMETER_HASH,status:'LIVE_QUALIFIED',description:'Brady original: immutable C52/C53.'},
  {id:STRIKE_WARREN_BOT,name:'Warren Buffett',parameterHash:STRIKE_WARREN_BOT_HASH,status:'LIVE_QUALIFIED',description:'STRIKE V4 quantitative algorithm. Independent of C52/C53 crossing, delayed confirmation and 52/53-cent ceilings.'},
  ...((includeGtb||selected===GTB_ID)&&a.gtb_ready===true?[{id:GTB_ID,name:'GTB · Get the Bag',parameterHash:GTB_HASH,status:'LIVE_AUTOMATIC',description:!splitSizing?'Automatic sizing within the saved stake. Quotes can fill independently.':'Kalshi BTC 15-minute passive quotes. The saved stake is the maximum including fees. Half the stake per side. Different contract counts can lose money even if both sides fill. Live profitability is unverified.'}]:[]),
  ...(fixed?[{id:FIXED_ID,name:'STRIKE One-Second Reversal',parameterHash:FIXED_HASH,status:'LIVE_FIXED',
    description:'Live YES orders only. Up to 10 contracts at 10 cents or less, held to settlement. Cumulative loss stop of $15 including open risk.'}]:[]),
  ...(trial?[{id:V5_TRIAL_ID,name:'STRIKE V5 Live Trial',parameterHash:V5_TRIAL_HASH,status:'LIVE_TRIAL',
   description:'Real orders. Up to $15 all-in per order, with a $15 cumulative loss stop including open exposure. No automatic promotion.'}]:[]),
  ...(funded?[{id:WARREN_V5_BOT_ID,name:'STRIKE V5 Reversal',parameterHash:WARREN_V5_PARAMETER_HASH,
   status:'LIVE_QUALIFIED',description:'One second after minute 14. One YES IOC per market, up to 50 contracts within your fee-inclusive allocation. Holds to settlement.'}]:[]),
  {id:WARREN_V5_DATA_BOT_ID,name:'Warren V5 Data Collection (No Orders)',parameterHash:WARREN_V5_DATA_PARAMETER_HASH,status:'DATA_COLLECTION_ONLY',description:'Records original live Kalshi and BRTI observations. No private key, order submission or financial writes. Funded V5 requires a separate future release.'}]};
}

export async function selectOwnedBot(owner:string,raw:unknown,db:Db){
 const b=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
 const sha=deployedGitSha(),bot=String(b.botId??''),hash=digest(bot);
 if(!UUID.test(owner)||!hash||!UUID.test(String(b.requestId??''))||!HEX.test(String(b.expectedPolicyHash??''))||
  !SHA.test(String(b.expectedSha??''))||b.expectedSha!==sha||!Number.isSafeInteger(b.expectedRevision)||
  Number(b.expectedRevision)<0||b.confirmation!==(bot===GTB_ID?GTB_CONSENT:bot===FIXED_ID?FIXED_CONSENT:bot===V5_TRIAL_ID?TRIAL_CONSENT:BOT_SELECT_CONFIRM)||
  Object.keys(b).sort().join(',')!=='botId,confirmation,expectedPolicyHash,expectedRevision,expectedSha,requestId')
  return error('bot_exact_owner_selection_consent_required');
 if(bot===LEGACY_WARREN_BOT||bot===WARREN_BOT)return error('warren_legacy_not_selectable');
 if(bot!==CHAMPION_BOT&&bot!==STRIKE_WARREN_BOT&&bot!==WARREN_V5_DATA_BOT_ID&&bot!==WARREN_V5_BOT_ID&&bot!==V5_TRIAL_ID&&bot!==FIXED_ID&&bot!==GTB_ID)return error('bot_exact_owner_selection_consent_required');
 let tx:Awaited<ReturnType<Db['connect']>>|null=null,committed=false,commitAttempted=false;
 try{
  tx=await db.connect();await tx.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await tx.query("SET LOCAL lock_timeout='1500ms'");await tx.query("SET LOCAL statement_timeout='12000ms'");
  const a=(await tx.query(`SELECT a.id,a.owner_user_id,a.policy_id,a.fee_artifact_digest,a.blocked_reason,a.kill_switch,a.execution_enabled,
 a.commissioned,a.cash_precision_verified,a.cash_micros::text,
 (SELECT count(*)::int FROM private.kalshi_owner_topups t
  WHERE t.execution_account_id=a.id AND t.owner_user_id=a.owner_user_id
  AND t.state='active') active_topups,
 a.reserved_micros::text,a.reconciled_at,a.owner_control_epoch,a.revision,
 p.state policy_state,p.policy_hash,p.strategy_parameter_set_id,p.strategy_parameter_hash
 FROM public.v13_production_account a JOIN public.v13_live_money_policy p
 ON p.id=a.policy_id AND p.execution_account_id=a.id AND p.created_by=a.owner_user_id::text
 AND p.approved_by=a.owner_user_id::text WHERE a.owner_user_id=$1::uuid
 AND a.subaccount=1 AND a.exchange_index=2 FOR UPDATE OF a,p`,[owner])).rows;
  if(a.length!==1)return error('bot_account_scope_unverified');
  const row=a[0]!;
  if(bot===FIXED_ID&&(!await fundedV5Available(tx,owner,String(row.id),String(row.policy_hash),sha,"fixed",row.fee_artifact_digest)
    ||row.blocked_reason!==null))return error('fixed_reversal_release_or_budget_unavailable');
  if(bot===V5_TRIAL_ID&&(!await fundedV5Available(tx,owner,String(row.id),String(row.policy_hash),sha,true,row.fee_artifact_digest)
    ||row.blocked_reason!==null))return error('v5_trial_review_or_budget_unavailable');
  if(bot===WARREN_V5_BOT_ID&&!await fundedV5Available(tx,owner,String(row.id),String(row.policy_hash),sha))
    return error('v5_owner_release_not_qualified');
  // One exact KILLed active funding plan may stage only the bot identity.
  // All other holds and any reserved cash remain execution blockers.
  const fundingStaging=row.blocked_reason==='owner_topup_maintenance'&&
   row.commissioned===true&&row.cash_precision_verified===true&&
   row.kill_switch===true&&row.execution_enabled===false&&
   Number(row.active_topups)===1&&/^(0|[1-9]\d*)$/.test(String(row.cash_micros));
  if(row.policy_state!=='APPROVED'||row.policy_hash!==b.expectedPolicyHash||
   row.strategy_parameter_set_id!==CHAMPION_BOT||row.strategy_parameter_hash!==V13_CHAMPION_PARAMETER_HASH||
   (row.blocked_reason!==null&&!fundingStaging)||String(row.reserved_micros)!=='0')
   return error('bot_policy_or_financial_hold');
  const prior=(await tx.query('SELECT * FROM private.strata_owner_bot_selection WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE',[row.id,owner])).rows;
  if(prior.length>1)return error('bot_selection_ambiguous');
  const s=prior[0],old=s?String(s.bot_id):CHAMPION_BOT,revision=s?Number(s.revision):0;
  const requiresReauth=Boolean(s&&(s.policy_hash!==row.policy_hash||s.release_sha!==sha||
    (splitSizing&&old===GTB_ID&&s.bot_fingerprint===GTB_LEGACY_HASH)));
  // One exact lost-ack replay may read its original saved revision. It never writes.
  if(s&&!requiresReauth&&s.request_id===b.requestId&&s.bot_id===bot&&s.bot_fingerprint===hash)return {ok:true as const,reason:'selection_previously_recorded',botId:bot,selectionRevision:revision,workerStarted:false,ordersSubmitted:false};
  if(revision!==b.expectedRevision)return error('bot_review_changed');
  if(old===bot&&!requiresReauth)return {ok:true as const,reason:'already_selected',botId:bot,selectionRevision:revision,workerStarted:false,ordersSubmitted:false};
  const lease=(await tx.query('SELECT state,arm_requested,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE',[row.id,owner])).rows;
  // Ordinary STOP leaves execution eligibility enabled without an owned lease.
  // Accept only a coherent safely stopped lease/account pair; never clear
  // unknown exposure or treat a stale owned heartbeat as STOP authority.
  const safeStopped=lease.length===0
   ? row.kill_switch===true&&row.execution_enabled===false
   : lease.length===1&&lease[0]!.arm_requested===false&&(
      (lease[0]!.state==='released'&&lease[0]!.account_kill===false&&
       ((row.kill_switch===false&&row.execution_enabled===true)||
        (row.kill_switch===true&&row.execution_enabled===false)))||
      (lease[0]!.state==='killed'&&lease[0]!.account_kill===true&&
       row.kill_switch===true&&row.execution_enabled===false));
  if(!safeStopped)return error('bot_worker_must_be_stopped');
  const fresh=Date.parse(String(row.reconciled_at??'')),now=Date.now();
  // The original signed cash timestamp may be stale during an outstanding
  // transfer. This exception is not reused by ARM, START, or an order.
  if(!fundingStaging&&(!Number.isFinite(fresh)||now-fresh<0||now-fresh>900_000))
   return error('bot_fresh_cash_reconciliation_required');
  const risk=(await tx.query(`SELECT
   (SELECT count(*)::int FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths<>0) positions,
   (SELECT count(*)::int FROM public.v13_production_intent i WHERE i.account_id=$1 AND
    (i.terminal IS DISTINCT FROM TRUE OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN') OR i.reserved_micros<>0)${unresolvedEconomicExposureSQL('i.account_id','i.client_order_id','i.kind')}) intents,
   (SELECT count(*)::int FROM private.strata_emergency_exit_reservations x WHERE x.execution_account_id=$1 AND
    x.state IN ('PREPARED','DISPATCHED','UNKNOWN')${unresolvedEconomicExposureSQL('x.execution_account_id','x.client_order_id')}) exits`,[row.id])).rows[0]!;
  if(Number(risk.positions)!==0||Number(risk.intents)!==0||Number(risk.exits)!==0)return error('bot_position_or_uncertain_order_present');
  // Explicit selection closes old START authority. ARM later re-verifies signed cash and risk.
  const newRevision=revision+1,requestId=String(b.requestId);
  await tx.query(`INSERT INTO private.strata_owner_bot_selection
   (execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha,revision,request_id)
   VALUES($1,$2::uuid,$3,$4,$5,$6,$7,$8::uuid)
   ON CONFLICT (execution_account_id) DO UPDATE SET
    bot_id=excluded.bot_id,bot_fingerprint=excluded.bot_fingerprint,policy_hash=excluded.policy_hash,
    release_sha=excluded.release_sha,revision=excluded.revision,request_id=excluded.request_id,
    approved_at=clock_timestamp()`,[row.id,owner,bot,hash,row.policy_hash,sha,newRevision,requestId]);
  // A GTB choice is its own expiring, owner-scoped order-type grant.
  // Never reinterpret a saved Champion IOC selection as a passive order grant.
  if(bot===GTB_ID)await tx.query(`INSERT INTO private.strata_gtb_selection
    (request_id,account_id,owner_id,policy_hash,release_sha,selection_revision,parameter_hash,consent)
    VALUES($1::uuid,$2,$3::uuid,$4,$5,$6,$7,$8)`,
    [requestId,row.id,owner,row.policy_hash,sha,newRevision,hash,GTB_CONSENT]);
  if(bot===STRIKE_WARREN_BOT)await tx.query(`INSERT INTO private.strata_owner_strike_selection
   (execution_account_id,owner_user_id,strategy_id,release_sha)
   VALUES($1,$2::uuid,$3,$4)
   ON CONFLICT (execution_account_id) DO UPDATE SET strategy_id=excluded.strategy_id,release_sha=excluded.release_sha,selected_at=now()`,
   [row.id,owner,STRIKE_WARREN_BOT,sha]);
  else await tx.query('DELETE FROM private.strata_owner_strike_selection WHERE execution_account_id=$1 AND owner_user_id=$2::uuid',[row.id,owner]);
  await tx.query(`INSERT INTO private.strata_owner_bot_selection_history
   (id,execution_account_id,owner_user_id,revision,from_bot_id,to_bot_id,bot_fingerprint,policy_hash,release_sha)
   VALUES($1::uuid,$2,$3::uuid,$4,$5,$6,$7,$8,$9)`,
   [randomUUID(),row.id,owner,newRevision,old,bot,hash,row.policy_hash,sha]);
  await tx.query('UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1,execution_enabled=false,kill_switch=true,revision=revision+1 WHERE id=$1 AND owner_user_id=$2::uuid',[row.id,owner]);
  if(lease.length===1)await tx.query(`UPDATE private.kalshi_account_worker_lease
   SET state='killed',account_kill=true,arm_requested=false,fencing_token=fencing_token+1,
   released_at=clock_timestamp(),heartbeat_at=clock_timestamp()
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid`,[row.id,owner]);
  commitAttempted=true;await tx.query('COMMIT');committed=true;
  return {ok:true as const,
   reason:fundingStaging?'bot_preference_staged_funding_hold_still_active':'bot_selected_requires_new_arm',
   botId:bot,selectionRevision:newRevision,workerStarted:false,ordersSubmitted:false};
 }catch{return error(commitAttempted?'bot_selection_commit_uncertain_read_outcome':'bot_selection_not_recorded');}
 finally{if(tx){if(!committed&&!commitAttempted)try{await tx.query('ROLLBACK');}catch{/* never retry uncertain transaction */}tx.release(commitAttempted&&!committed?Error('uncertain_bot_selection_commit'):undefined);}}
}


/** Shared for DISARM maintenance and owner-requested change preparation.
 * Signed Kalshi balance evidence is fetched only via the existing no-transfer
 * reconciliation port; no strategy, account control, exposure or policy is mutated.
 * This routine cannot release a hold or make an unsafe state look stopped. */
export async function prepareOwnerBotChange(
 owner:string,raw:unknown,db:Q,
 reconcile:(owner:string,body:{confirmation:string})=>Promise<{ok:boolean;reason:string}>,
){
 const fail=(reason:string)=>({ok:false as const,reason,workerStarted:false as const,ordersSubmitted:false as const,transferAttempted:false as const});
 if(!UUID.test(owner)||!raw||typeof raw!=='object'||Array.isArray(raw)||
  Object.keys(raw as Record<string,unknown>).join(',')!=='confirmation'||
  (raw as Record<string,unknown>).confirmation!=='PREPARE_STOPPED_OWNER_BOT_CHANGE_V1')
  return fail('owner_change_confirmation_required');
 try{
  const before=await readOwnerBotCatalog(owner,db);
  if(!before.ok)return fail(before.reason);
  if(before.workerMayBeActive)return fail(before.reason);
  if(!before.policyHash)return fail('bot_policy_not_approved');
  if(!before.selectionEnabled&&before.reason!=='owner_bot_cash_reconciliation_stale')return fail(before.reason);
  const observed=await reconcile(owner,{confirmation:'RECORD_OWNED_SUBACCOUNT_CASH'});
  if(!observed.ok)return fail(observed.reason);
  const after=await readOwnerBotCatalog(owner,db);
  if(!after.ok||after.accountId!==before.accountId||after.policyHash!==before.policyHash||
     after.selectionRevision!==before.selectionRevision||after.currentBotId!==before.currentBotId||
     after.workerMayBeActive||!after.selectionEnabled)
   return fail(after.ok?after.reason:'bot_change_readback_unverified');
  return {ok:true as const,reason:'bot_change_cash_reconciled',catalog:after,
   workerStarted:false as const,ordersSubmitted:false as const,transferAttempted:false as const};
 }catch{return fail('bot_change_preparation_unavailable');}
}
