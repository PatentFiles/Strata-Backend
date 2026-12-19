import type {PoolClient} from '@workspace/db';
import type {Account} from '../../v13-production/ledger';
import {lockOwnedAccountPolicy} from '../../strata/accountProductionSession';
import {WARREN_VALUE_V3,requireThat,int,hash,dollars} from '../../warren-value/v3/spec';
import {verifyFees,type FeeEvidence} from '../../warren-value/v3/fees';
import type {OrderPlan} from '../../warren-value/v3/lifecycle';
import {accountBinding,type NativeScope,type NativeAdmission,type AuthorityPurpose} from './contracts';

export interface NativeFinancialQualification {
 /** Required production adapter: authenticate original recorded evidence,
  * exact owner-selected V3 terms, current fees, live depth and risk capacity.
  * Reject GTC/re-entry outside genuine owner terms. No default implementation
  * or synthetic/flag fallback may create this authority. */
 lock(tx:PoolClient, account:Account, plan:OrderPlan, nowMs:number):Promise<{
  fees:FeeEvidence; maximumReservationMicros:string; validUntilMs:number;
  originalSourceDigest:string; acceptedModes:readonly ('IOC'|'POST_ONLY_GTC')[];
  lastCheck():void;
 }>;
}

/** Native identity/lease/policy admission. This neither selects a strategy nor
 * acquires/renews leases. Entry financial qualification remains mandatory. */
export class LockedOwnerAdmission implements NativeAdmission {
 constructor(readonly scope:NativeScope, readonly qualification:NativeFinancialQualification,
             readonly now:()=>number=Date.now) {}
 async lock(tx:PoolClient,a:Account,purpose:AuthorityPurpose,plan:OrderPlan|null,at:number){
  const s=this.scope;
  requireThat(a.id===s.accountId&&a.owner_user_id===s.ownerId&&a.key_fingerprint===s.keyFingerprint&&
   Number(a.subaccount)===1&&Number(a.exchange_index)===2,'native_owner_or_credential_changed');
  const {rows}=await tx.query(`SELECT * FROM private.kalshi_account_worker_lease
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,[a.id,s.ownerId]);
  const lease=rows[0];
  requireThat(rows.length===1&&lease.credential_fingerprint===s.keyFingerprint&&
   String(lease.fencing_token)===s.fence&&lease.holder_id===s.holderId,'native_lease_fence_changed');
  // A stopped/killed owner must still be able to reconcile and cancel. No
  // new order is authorized by this recovery-only result.
  if(purpose==='RECONCILE'||purpose==='CONTROL'||purpose==='CANCEL')
   return {lastCheck:()=>requireThat(int(this.now(),at,at+5000),'native_recovery_clock_expired')};
  requireThat(plan&&plan.accountBinding===accountBinding(s)&&plan.policyHash===s.policyHash&&
   plan.fence===s.fence&&a.commissioned&&a.execution_enabled&&!a.kill_switch&&
   a.blocked_reason===null&&lease.state==='owned'&&!lease.account_kill&&
   (plan.action==='SELL'||lease.arm_requested===true),'native_entries_not_authorized');
  const heartbeat=new Date(lease.heartbeat_at).getTime();
  requireThat(int(heartbeat,at-30000,at),'native_worker_heartbeat_stale');
  const master=await tx.query('SELECT * FROM public.live_execution_config FOR SHARE');
  requireThat(master.rows.length===1&&master.rows[0].live_execution_enabled===true&&
   master.rows[0].manual_kill_switch===false,'native_global_execution_disabled');
  const policy=await lockOwnedAccountPolicy(tx,a,s.ownerId);
  requireThat(policy.policyHash===s.policyHash,'native_owner_policy_changed');
  if(plan.action==='BUY')requireThat(dollars(plan.reserveMicros)<=BigInt(policy.maxEntryAllInCents)*10000n&&
   BigInt(plan.priceMicros)*BigInt(plan.quantityHundredths)/100n<=BigInt(policy.maxEntryStakeCents)*10000n,
   'native_owner_stake_limit_exceeded');
  const selected=await tx.query(`SELECT * FROM private.strata_owner_bot_selection
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR SHARE`,[a.id,s.ownerId]);
  requireThat(selected.rows.length===1&&selected.rows[0].bot_id===WARREN_VALUE_V3.id&&
   selected.rows[0].policy_hash===s.policyHash,'native_v3_not_owner_selected');
  const proof=await this.qualification.lock(tx,a,plan,at);
  requireThat(hash(proof.originalSourceDigest)&&proof.acceptedModes.includes(plan.mode)&&
   int(proof.validUntilMs,at+1)&&dollars(plan.reserveMicros)<=dollars(proof.maximumReservationMicros),
   'native_financial_qualification_missing');
  return {lastCheck:()=>{
   const now=this.now();requireThat(int(now,at,Math.min(plan.expiresAtMs-1,proof.validUntilMs-1)),
    'native_final_wire_expired');proof.lastCheck();
  }};
 }
 async fees(tx:PoolClient,a:Account,plan:OrderPlan,at:number){
  const proof=await this.qualification.lock(tx,a,plan,at);
  return verifyFees(proof.fees,plan.market,accountBinding(this.scope),at);
 }
}
