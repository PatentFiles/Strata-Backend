import {createHash,randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {economicExitNotDischarged} from './economicExitDischargeScope';
import {ownerCashTransfersEnabled} from './ownerCashFlowAccounting';

export const OWNER_CASH_TRANSFER_LOCK_CONFIRM='I_PAUSE_MY_STOPPED_BOT_FOR_CASH_TRANSFER_V1';
type Row=Record<string,unknown>;
type Client={query(sql:string,args?:unknown[]):Promise<{rows:Row[];command?:string}>;release(error?:Error):void};
type Db={connect():Promise<Client>};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const result=(ok:boolean,reason:string)=>({ok,reason,version:'OWNER_CASH_TRANSFER_LOCK_V1' as const,
 locked:ok,transferAttempted:false as const,workerStarted:false as const,ordersSubmitted:false as const});
function required(value:unknown,reason:string):asserts value{if(!value)throw Error(reason);}
/** Explicit owner maintenance transition, not a transfer or a new trading grant.
 * Unlike emergency KILL, this endpoint refuses a running/protective worker or
 * any open/uncertain exposure. The account/lease locks and incremented epoch
 * fence a racing ARM/START. Never clear a financial hold or change cash/policy.
 * Each transfer still requires its own fresh signed balances and confirmation. */
export async function prepareOwnerCashTransferLock(owner:string,body:unknown,
 db:Db=pool as unknown as Db,isScheduled:(owner:string,account:string)=>boolean=()=>false){
 if(!UUID.test(owner))return result(false,'funding_owner_required');
 if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||
   (body as {confirmation?:unknown}).confirmation!==OWNER_CASH_TRANSFER_LOCK_CONFIRM)
  return result(false,'funding_lock_confirmation_required');
 if(!ownerCashTransfersEnabled())return result(false,'funding_feature_disabled');
 let tx:Client|undefined,committed=false,commitSent=false,discard:Error|undefined;
 try{
  tx=await db.connect();await tx.query('BEGIN');
  await tx.query("SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='12000ms'");
  const accounts=await tx.query(`SELECT id,commissioned,cash_precision_verified,blocked_reason,
    reserved_micros::text,execution_enabled,kill_switch,owner_control_epoch::text AS epoch
   FROM public.v13_production_account WHERE owner_user_id=$1::uuid AND subaccount=1 AND exchange_index=2 FOR UPDATE`,[owner]);
  required(accounts.rows.length===1,'funding_account_ambiguous');const a=accounts.rows[0]!;
  required(a.commissioned===true&&a.cash_precision_verified===true,'funding_account_not_ready');
  required(a.blocked_reason===null&&a.reserved_micros==='0','funding_hold_or_reserve_present');
  required(typeof a.id==='string'&&typeof a.epoch==='string'&&/^\d+$/.test(a.epoch),'funding_account_state_unverified');
  const leases=await tx.query(`SELECT state,arm_requested,account_kill FROM private.kalshi_account_worker_lease
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,[a.id,owner]);
  const lease=leases.rows[0];
  const stopped=leases.rows.length===1&&lease?.arm_requested===false&&
    (lease.state==='released'&&lease.account_kill===false||
     lease.state==='killed'&&lease.account_kill===true&&a.kill_switch===true&&a.execution_enabled===false);
  required(stopped&&!isScheduled(owner,a.id),'funding_stop_required');
  const checks=await tx.query(`SELECT
   EXISTS(SELECT 1 FROM public.v13_production_position WHERE account_id=$1 AND (quantity_hundredths<>0 OR basis_micros<>0)) AS positions,
   EXISTS(SELECT 1 FROM public.v13_production_intent WHERE account_id=$1
    AND (terminal IS DISTINCT FROM TRUE OR state IN ('PREPARED','DISPATCHED','UNKNOWN') OR reserved_micros<>0)
    ${economicExitNotDischarged('account_id','client_order_id')}) AS intents,
   EXISTS(SELECT 1 FROM private.strata_emergency_exit_reservations WHERE execution_account_id=$1
    AND state IN ('PREPARED','DISPATCHED','UNKNOWN')${economicExitNotDischarged('execution_account_id','client_order_id')}) AS exits,
   EXISTS(SELECT 1 FROM private.strata_owner_arm_attempt WHERE execution_account_id=$1
    AND control_epoch=$2::bigint AND state IN ('PREPARING','STARTING')) AS preparing,
   EXISTS(SELECT 1 FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1
    AND state IN ('prepared','attempted','pending','uncertain')) AS withdrawals,
   EXISTS(SELECT 1 FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=$1 AND state<>'completed') AS maintenance,
   EXISTS(SELECT 1 FROM private.kalshi_owner_topups WHERE execution_account_id=$1 AND state='active') AS topups,
   EXISTS(SELECT 1 FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=$1 AND state IN ('prepared','attempted','uncertain')) AS shards,
   EXISTS(SELECT 1 FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=$1 AND state IN ('prepared','attempted','uncertain')) AS pilots`,[a.id,a.epoch]);
  required(checks.rows.length===1,'funding_exposure_unverified');const c=checks.rows[0]!;
  required(['positions','intents','exits','preparing','withdrawals','maintenance','topups','shards','pilots']
    .every(k=>c[k]===false),'funding_exposure_or_operation_pending');
  if(a.execution_enabled===false&&a.kill_switch===true){
   commitSent=true;const ack=await tx.query('COMMIT');required(ack.command==='COMMIT','funding_commit_unconfirmed');committed=true;
   return result(true,'funding_lock_already_set');
  }
  required(a.execution_enabled===true&&a.kill_switch===false&&!isScheduled(owner,a.id),'funding_account_state_unverified');
  const changed=await tx.query(`UPDATE public.v13_production_account
   SET execution_enabled=false,kill_switch=true,revision=revision+1,owner_control_epoch=owner_control_epoch+1
   WHERE id=$1 AND owner_user_id=$2::uuid AND owner_control_epoch=$3::bigint
    AND execution_enabled=true AND kill_switch=false AND blocked_reason IS NULL AND reserved_micros=0 RETURNING id`,[a.id,owner,a.epoch]);
  required(changed.rows.length===1,'funding_account_changed');
  const id=randomUUID(),payload=JSON.stringify({ownerId:owner,priorEpoch:a.epoch,reason:'owner_cash_transfer_lock',transferAttempted:false,ordersSubmitted:false});
  await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
   VALUES($1,$2,'OWNER_CASH_TRANSFER_LOCK',$3,$4)`,[id,a.id,payload,createHash('sha256').update(payload).digest('hex')]);
  commitSent=true;const ack=await tx.query('COMMIT');required(ack.command==='COMMIT','funding_commit_unconfirmed');committed=true;
  return result(true,'funding_lock_set_no_money_moved');
 }catch(error){
  if(commitSent)discard=Error('funding_commit_unconfirmed');
  const safe=error instanceof Error&&/^funding_[a-z_]{1,80}$/.test(error.message)?error.message:'funding_lock_unavailable';
  return result(false,commitSent?'funding_commit_unconfirmed':safe);
 }finally{
  if(tx){if(!committed&&!discard)try{await tx.query('ROLLBACK');}catch{discard=Error('funding_rollback_unconfirmed');}tx.release(discard);}
 }
}