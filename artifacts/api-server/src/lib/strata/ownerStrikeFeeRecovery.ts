import {pool,type Pool,type PoolClient} from '@workspace/db';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {digest,requireProof} from '../v13-production/types';
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from '../strategies/warrenStrikeIdentity';
import {assertOwnerArmFence,ownerArmFence} from './ownerArmContext';
import type {OwnerArmScope} from './ownerArmScope';
import {collectCommissioningCashEvidence,OWNER_SIGNED_PROOF_ACCOUNT_SQL,type MatchingCommissioningEvidence} from './ownerSignedExchangeReleaseProof';
import {readNeverPostedReleaseHistory} from './neverPostedReleaseHistory';
import {accountingSettlements} from './retainedZeroFillOrderEvidence';
import {proveStrikeFeeReserveDefect} from './strikeFeeRecoveryEvidence';

export const STRIKE_EXIT_FEE_HOLD='exit_fee_exceeded_reservation' as const;
type Deps={db?:Pool;now?:()=>number;collect?:typeof collectCommissioningCashEvidence};
const demand=(ok:unknown,reason:string)=>requireProof(ok,'owner_arm_fee_recovery_'+reason);

/** The owner's durable ARM request keeps the original hold during signed
 * reads. No network call holds a financial lock; STOP invalidates the epoch. */
export async function recoverStrikeExitFeeHold(scope:OwnerArmScope,deps:Deps={}){
 const fence=ownerArmFence();
 demand(fence?.phase==='PREPARING'&&fence.ownerId===scope.ownerId&&fence.accountId===scope.accountId&&
  fence.sha===scope.releaseSha&&scope.botId===STRIKE_WARREN_BOT&&scope.recoveryReason===STRIKE_EXIT_FEE_HOLD,
  'explicit_arm_required');
 const db=deps.db??pool,now=deps.now??Date.now;
 for(let attempt=0;attempt<3;attempt++){
  const {proof,evidence}=await (deps.collect??collectCommissioningCashEvidence)(scope.ownerId,
   {db,now,recoverStrikeFeeHold:true});
  if(!proof.ok||!evidence)throw Error('owner_arm_fee_recovery_signed_history_unverified');
  try{return await commitStrikeFeeRecovery(scope,evidence,db,now);}
  catch(error){
   // Only a verified pre-COMMIT expiry permits new signed reads. Never retry
   // an unknown commit, changed account, or canceled preparation.
   if(attempt===2||!(error instanceof Error)||![
    'economic_discharge_final_snapshot_expired','owner_arm_fee_recovery_evidence_expired'
   ].includes(error.message))throw error;
  }
 }
 throw Error('owner_arm_fee_recovery_evidence_expired');
}

/** Internal transaction entrypoint; no HTTP caller can supply evidence. */
export async function commitStrikeFeeRecovery(scope:OwnerArmScope,evidence:MatchingCommissioningEvidence,db:Pool=pool,now=Date.now){
 const fence=ownerArmFence();
 demand(fence?.phase==='PREPARING'&&fence.ownerId===scope.ownerId&&fence.accountId===scope.accountId&&
  fence.sha===scope.releaseSha&&scope.botId===STRIKE_WARREN_BOT&&scope.recoveryReason===STRIKE_EXIT_FEE_HOLD,
  'explicit_arm_required');
 const id=scope.accountId,owner=scope.ownerId,snapshot=evidence.snapshot;
 const observed=snapshot.observedAtMs,maxAge=evidence.verifiedEconomicHistory?5000:15000;
 const fresh=()=>demand(Number.isSafeInteger(observed)&&observed>0&&now()>=observed&&now()-observed<=maxAge,'evidence_expired');
 demand(evidence.account.owner_id===owner&&evidence.account.id===id&&!evidence.initialFundingCandidate,'owner_scope_changed');
 let tx:PoolClient|undefined,committed=false,commitSent=false,discard:Error|undefined;
 try{
  fresh();tx=await db.connect();
  await tx.query("BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='12000ms'");
  await assertOwnerArmFence(tx,owner,Boolean(evidence.verifiedEconomicHistory));
  const accounts=(await tx.query<Account>('SELECT * FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid FOR UPDATE',[id,owner])).rows;
  demand(accounts.length===1,'owner_scope_changed');
  const a=accounts[0]!;
  demand(a.blocked_reason===STRIKE_EXIT_FEE_HOLD&&a.commissioned===true&&a.cash_precision_verified===true&&
   a.execution_enabled===false&&a.kill_switch===true&&String(a.reserved_micros)==='0'&&
   Number(a.subaccount)===1&&Number(a.exchange_index)===2&&a.policy_id===scope.policyId&&
   a.key_fingerprint===scope.fingerprint&&a.fee_artifact_digest===scope.feeDigest&&
   Number(a.minimum_exit_micros)===scope.minimumExitMicros,'account_changed');
  // The historic trade may use the former $5 policy. Pin the currently saved
  // $20 policy independently; recovery must never restore old financial terms.
  const policies=(await tx.query(`SELECT p.*,s.configured_stake_cents,b.bot_id,b.bot_fingerprint,b.revision AS bot_revision
   FROM public.v13_live_money_policy p
   JOIN public.strata_configured_stake s ON s.execution_account_id=p.execution_account_id
   JOIN private.strata_owner_bot_selection b ON b.execution_account_id=p.execution_account_id AND b.owner_user_id=$2::uuid
   WHERE p.id=$3 AND p.execution_account_id=$1 AND p.created_by=$2::text AND p.approved_by=$2::text AND p.state='APPROVED'
   FOR SHARE OF p,s,b`,[id,owner,scope.policyId])).rows;
  demand(policies.length===1,'policy_changed');
  const p=policies[0]!;
  // The saved catalog fingerprint is immutable across STRIKE runtime releases.
  // It is neither a digest of the bot name nor the current execution-parameter
  // hash. Bind the stored selection to that identity and the reviewed ARM scope.
  demand(p.policy_hash===scope.policyHash&&Number(p.configured_stake_cents)===scope.stakeCents&&
   Object.entries(scope.limits).every(([key,value])=>Number(p[key])===value)&&
   p.bot_id===STRIKE_WARREN_BOT&&scope.botSpecHash===STRIKE_WARREN_BOT_HASH&&
   p.bot_fingerprint===scope.botSpecHash&&
   Number(p.bot_revision)===scope.recoveryBotRevision,'saved_terms_changed');
  const pins=await tx.query(`SELECT c.key_fingerprint FROM public.financial_accounts f
   JOIN private.provider_connections pc ON pc.financial_account_id=f.id
   JOIN private.kalshi_connection_credentials c ON c.financial_account_id=f.id AND c.provider_connection_id=pc.id
    AND c.owner_user_id=f.user_id
   WHERE f.id=$1 AND f.user_id=$2::uuid AND f.provider='kalshi'
    AND c.role='restricted_execution' AND c.key_fingerprint=$3 AND c.revoked_at IS NULL
    AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
   FOR SHARE OF f,pc,c`,[a.kalshi_connection_id,owner,a.key_fingerprint]);
  demand(pins.rows.length===1,'credential_changed');
  await tx.query('SELECT execution_account_id FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 FOR UPDATE',[id]);
  const final=(await tx.query(OWNER_SIGNED_PROOF_ACCOUNT_SQL,[owner])).rows;
  demand(final.length===1&&final[0]!.id===id&&final[0]!.diagnostic_held===true&&
   digest(final[0]!.hold_revision)===digest(evidence.account.hold_revision),'stopped_scope_changed');
  const history=await readNeverPostedReleaseHistory(tx,id,true,{expiredExitOwnerId:owner,batchDischargeEvidence:true});
  demand(history.historyDigest===evidence.historyDigest,'history_changed');
  demand(snapshot.authenticated&&snapshot.complete&&snapshot.cashExact&&!snapshot.unexplainedCashActivity&&
   evidence.feeds.historicalCoverageComplete===true&&snapshot.cashMicros===String(a.cash_micros)&&
   snapshot.positions.length===0&&snapshot.orders.every(o=>o.terminal),'signed_account_unreconciled');
  const settlements=accountingSettlements(history,snapshot);
  if(settlements!==snapshot.settlements){
   // Preserve the existing commissioning proof for a retained historical
   // zero-payout settlement. Matching event IDs alone cannot prove its amount.
   const loss=settlements[settlements.length-1]!;
   const prior=await tx.query("SELECT digest,payload,cash_delta_micros,pnl_micros FROM public.v13_production_event WHERE account_id=$1 AND event_id=$2 AND kind='SETTLEMENT'",[id,'settlement:'+loss.id]);
   demand(prior.rows.length===1&&prior.rows[0].digest===digest(loss)&&digest(prior.rows[0].payload)===digest(loss)&&
    String(prior.rows[0].cash_delta_micros)==='0'&&String(prior.rows[0].pnl_micros)==='-1432200','event_history_mismatch');
  }
  const eventIds=[...snapshot.fills.map(f=>'fill:'+f.id),...settlements.map(s=>'settlement:'+s.id)].sort();
  const events=(await tx.query('SELECT event_id FROM public.v13_production_event WHERE account_id=$1 ORDER BY event_id',[id])).rows.map(r=>String(r.event_id)).sort();
  demand(digest(eventIds)===digest(events),'event_history_mismatch');
  const sources=(await tx.query('SELECT * FROM private.strata_strike_v4_live_source WHERE execution_account_id=$1 AND owner_user_id=$2::uuid',[id,owner])).rows;
  const defects=proveStrikeFeeReserveDefect(owner,id,history.rows,sources,snapshot);
  const ledger=new ProductionLedger(db,id);
  await ledger.assertConservation(tx,a);
  await ledger.finalAccountProof(tx,a,snapshot,now(),history.economicDischarges?.length?'bounded-prepare':false);
  fresh();
  const snapshotDigest=digest(snapshot);
  await ledger.observe(tx,'OWNER_ARM_STRIKE_FEE_RESERVE_RECOVERY',{
   owner,accountId:id,requestId:fence!.requestId,scopeDigest:scope.scopeDigest,releaseSha:scope.releaseSha,
   priorReason:a.blocked_reason,priorRevision:a.revision,policyHash:scope.policyHash,stakeCents:scope.stakeCents,
   cashMicros:String(a.cash_micros),reservedMicros:'0',observedAtMs:observed,snapshotDigest,defects,
   ordersSubmitted:false,workerStarted:false,tradingAuthorized:false});
  const result=await tx.query<Account>(`UPDATE public.v13_production_account SET blocked_reason=NULL,
   reconciled_at=$4,evidence_digest=$5,revision=revision+1
   WHERE id=$1 AND owner_user_id=$2::uuid AND revision=$3 AND blocked_reason=$6
    AND execution_enabled=false AND kill_switch=true AND reserved_micros=0
    AND clock_timestamp() BETWEEN $4::timestamptz AND $4::timestamptz+($7::int*interval '1 millisecond')
   RETURNING *`,[id,owner,a.revision,new Date(observed),snapshotDigest,STRIKE_EXIT_FEE_HOLD,maxAge]);
  demand(result.rows.length===1,'evidence_expired');
  const after=result.rows[0]!;
  demand(after.cash_micros===a.cash_micros&&after.initial_cash_micros===a.initial_cash_micros&&
   after.net_funding_micros===a.net_funding_micros&&String(after.reserved_micros)==='0'&&
   after.policy_id===a.policy_id&&after.execution_enabled===false&&after.kill_switch===true,'post_state_changed');
  fresh();commitSent=true;await tx.query('COMMIT');committed=true;
  return {ok:true as const,reason:'owner_arm_completed_exit_fee_reconciled',ordersSubmitted:false as const,
   workerStarted:false as const,tradingAuthorized:false as const,stakeCents:scope.stakeCents};
 }catch(error){
  if(commitSent){discard=Error('owner_arm_fee_recovery_commit_unknown');throw discard;}
  throw error;
 }finally{
  if(tx){let rollbackUnknown=false;
   if(!committed&&!discard)try{await tx.query('ROLLBACK');}catch{discard=Error('owner_arm_fee_recovery_rollback_unknown');rollbackUnknown=true;}
   tx.release(discard);
   if(rollbackUnknown)throw discard;
  }
 }
}
