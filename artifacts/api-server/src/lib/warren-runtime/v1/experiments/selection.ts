import {unresolvedEconomicExposureSQL} from '../strata/economicExitDischargeScope';
import {readWarrenPerformance} from './performance';
import type {Pool,PoolClient} from '@workspace/db';
import {WARREN_BOT} from '../strategies/warrenBotIdentity';
import {BASELINE,WARREN_PROFILES,experimentDigest,verifiedExperiment,type WarrenExperiment} from './profiles';
import {loadWarrenCalibration,type VerifiedCalibration} from './calibration';
const KIND='WARREN_EXPERIMENT_SELECTION_V1';
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x);
type Query={query(sql:string,values?:unknown[]):Promise<{rows:any[]}>};
export const WARREN_SELECTION_CONFIRMATION='SELECT_MY_STOPPED_WARREN_EXPERIMENT_WITH_EXISTING_RISK_V1';
/** Existing immutable audit journal; no second cash ledger or schema changes. */
export async function readWarrenExperiment(db:Query,owner:string,account:string):Promise<WarrenExperiment|null>{
 if(!uuid(owner)||typeof account!=='string'||account.length>128)throw Error('warren_selection_owner_invalid');
 const r=await db.query(`SELECT o.id,o.payload,o.digest FROM public.v13_production_observation o
  JOIN public.v13_production_account a ON a.id=o.account_id
  WHERE o.account_id=$1 AND a.owner_user_id=$2::uuid AND o.kind=$3
  ORDER BY o.observed_at DESC,o.id DESC LIMIT 1`,[account,owner,KIND]);
 if(!r.rows.length)return null;
 const row=r.rows[0],v=verifiedExperiment(row.payload);
 if(!v||row.id!==v.selectionId||experimentDigest(row.payload)!==row.digest)throw Error('warren_selection_receipt_unverified');
 return v;
}
export function createWarrenExperimentService(deps:{db:Pool;isScheduled:(owner:string,account:string)=>boolean;
 runtimeRole:()=>string;calibration?:()=>VerifiedCalibration|null;valueSizingAvailable?:(owner:string,account:string)=>Promise<boolean>}){
 const cal=()=>deps.calibration?deps.calibration():loadWarrenCalibration();
 const account=async(db:Query,owner:string,lock=false)=>{
  const r=await db.query(`SELECT a.id,a.owner_user_id,a.reserved_micros::text,a.blocked_reason,a.owner_held_policy,
   p.policy_hash,p.state AS policy_state,s.bot_id
   FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
   JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
   WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 ${lock?'FOR UPDATE OF a FOR SHARE OF p,s':''}`,[owner]);
  if(r.rows.length!==1||r.rows[0].bot_id!==WARREN_BOT||r.rows[0].policy_state!=='APPROVED'||
   !/^[a-f0-9]{64}$/.test(r.rows[0].policy_hash))throw Error('warren_selected_owned_account_required');
  return r.rows[0];
 };
 const checkStopped=async(db:Query,owner:string,a:Record<string,unknown>)=>{
  if(deps.isScheduled(owner,String(a.id))||a.blocked_reason!==null||a.reserved_micros!=='0'||a.owner_held_policy!=null)
   throw Error('warren_experiment_requires_stopped_reconciled_account');
  const lease=await db.query(`SELECT state,arm_requested FROM private.kalshi_account_worker_lease
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR SHARE`,[a.id,owner]);
  if(lease.rows.length>1||lease.rows.some(l=>l.state==='owned'||l.arm_requested!==false))throw Error('warren_worker_or_arm_active');
  const exposure=await db.query(`SELECT
   EXISTS(SELECT 1 FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths<>0) AS position,
   EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=$1 AND NOT i.terminal ${unresolvedEconomicExposureSQL('i.account_id','i.client_order_id','i.kind')}) AS unresolved`,[a.id]);
  if(exposure.rows.length!==1||exposure.rows[0].position||exposure.rows[0].unresolved)throw Error('warren_open_position_keeps_its_original_profile');
 };
 const status=async(owner:string)=>{
  if(!uuid(owner))throw Error('warren_owner_unverified');const a=await account(deps.db,owner),selected=await readWarrenExperiment(deps.db,owner,a.id),proof=cal();
  let ready=true,reason='ready';try{await checkStopped(deps.db,owner,a);}catch(e){ready=false;reason=(e as Error).message;}
  const isolated=deps.runtimeRole()==='WARREN';
  const sizing=!!proof&&isolated&&(await deps.valueSizingAvailable?.(owner,a.id))===true;
  return {version:'WARREN_EXPERIMENT_CATALOG_V1',ok:true,accountId:a.id,policyHash:a.policy_hash,
   selected:selected?.profile.id??BASELINE.id,revision:selected?.revision??0,selectionId:selected?.selectionId??null,
   stoppedAndFlat:ready,reason,isolatedRuntime:isolated,requiresRenewal:!!selected&&selected.policyHash!==a.policy_hash,
   profiles:Object.values(WARREN_PROFILES).map(p=>({id:p.id,label:p.label,entry:p.entry,exit:p.exit,
    profileHash:experimentDigest(p),parameters:p,selectable:ready&&(p.id===BASELINE.id||isolated)&&(p.entry!=='SETTLEMENT_VALUE'||!!proof&&sizing),
    unavailableReason:p.id!==BASELINE.id&&!isolated?'isolated_warren_service_required':p.entry==='SETTLEMENT_VALUE'&&!proof?'calibration_evidence_required':p.entry==='SETTLEMENT_VALUE'&&!sizing?'verified_warren_cash_precision_required':!ready?reason:null})),
   calibration:{qualified:!!proof,digest:proof?.digest??null,validationMarkets:proof?.report.validationMarkets??0},
   workerStarted:false,ordersSubmitted:false,riskSettingsChanged:false};
 };
 const select=async(owner:string,raw:unknown)=>{
  if(!uuid(owner)||!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('warren_selection_invalid');
  const b=raw as Record<string,unknown>,keys=['requestId','profileId','expectedProfileHash','expectedRevision','expectedPolicyHash','confirmation'];
  if(Object.keys(b).length!==keys.length||!Object.keys(b).every(k=>keys.includes(k))||!uuid(b.requestId)||
   typeof b.profileId!=='string'||!Object.hasOwn(WARREN_PROFILES,b.profileId)||!Number.isSafeInteger(b.expectedRevision)||Number(b.expectedRevision)<0||
   !/^[a-f0-9]{64}$/.test(String(b.expectedPolicyHash))||b.confirmation!==WARREN_SELECTION_CONFIRMATION)throw Error('warren_selection_exact_confirmation_required');
  const p=WARREN_PROFILES[b.profileId]!,proof=p.entry==='SETTLEMENT_VALUE'?cal():null;
  if(b.expectedProfileHash!==experimentDigest(p))throw Error('warren_profile_version_changed');
  if(p.id!==BASELINE.id&&deps.runtimeRole()!=='WARREN')throw Error('isolated_warren_service_required');
  if(p.entry==='SETTLEMENT_VALUE'&&!proof)throw Error('calibration_evidence_required');
  const tx=await deps.db.connect();let began=false,committing=false;
  try{
   await tx.query('BEGIN');began=true;await tx.query("SET LOCAL lock_timeout='2s'; SET LOCAL statement_timeout='5s'");
   const a=await account(tx,owner,true),prior=await readWarrenExperiment(tx,owner,a.id);
   // Idempotent response to this exact selection. Never replay a previous financial action.
   if(prior?.selectionId===b.requestId){
    if(prior.profile.id!==p.id||prior.policyHash!==b.expectedPolicyHash||prior.revision!==Number(b.expectedRevision)+1)throw Error('warren_selection_id_reused');
    await tx.query('ROLLBACK');began=false;return {ok:true,version:'WARREN_EXPERIMENT_SELECTED_V1',selection:prior,workerStarted:false,ordersSubmitted:false,riskSettingsChanged:false};
   }
   if((prior?.revision??0)!==b.expectedRevision||a.policy_hash!==b.expectedPolicyHash)throw Error('warren_selection_scope_changed');
   await checkStopped(tx,owner,a);
   if(p.entry==='SETTLEMENT_VALUE'&&(await deps.valueSizingAvailable?.(owner,a.id))!==true)throw Error('warren_value_sizing_proof_required');
   const selected:WarrenExperiment={version:KIND,profile:p,profileHash:experimentDigest(p),revision:Number(b.expectedRevision)+1,
    selectionId:b.requestId,policyHash:a.policy_hash,calibrationDigest:proof?.digest??null};
   await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    VALUES($1,$2,$3,$4::jsonb,$5)`,[b.requestId,a.id,KIND,JSON.stringify(selected),experimentDigest(selected)]);
   // A selected profile invalidates earlier READY scopes. It never changes
   // money, loss limits, selected bot, execution flags or an exchange order.
   const bumped=await tx.query('UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1 WHERE id=$1 AND owner_user_id=$2::uuid RETURNING id',[a.id,owner]);
   if(bumped.rows.length!==1)throw Error('warren_selection_owner_changed');
   committing=true;await tx.query('COMMIT');began=false;
   return {ok:true,version:'WARREN_EXPERIMENT_SELECTED_V1',selection:selected,workerStarted:false,ordersSubmitted:false,riskSettingsChanged:false};
  }catch(e){if(began&&!committing)await tx.query('ROLLBACK').catch(()=>{});
   if(committing)return {ok:false,version:'WARREN_EXPERIMENT_SELECTED_V1',reason:'selection_outcome_unknown_read_catalog',outcomeUnknown:true,retryAuthorized:false,workerStarted:false,ordersSubmitted:false,riskSettingsChanged:false};throw e;
  }finally{tx.release(began&&committing?new Error('warren_selection_connection_outcome_unknown'):undefined);}
 };
 return {status,select,performance:(owner:string)=>readWarrenPerformance(deps.db,owner)};
}
export type WarrenExperimentService=ReturnType<typeof createWarrenExperimentService>;
