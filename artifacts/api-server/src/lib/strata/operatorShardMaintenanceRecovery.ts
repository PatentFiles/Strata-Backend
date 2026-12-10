import assert from 'node:assert/strict';
import type {Pool} from '@workspace/db';
import {dedicatedSignerFingerprint} from './commissioning';
import {getScopedKalshiJson} from '../kalshiAccountClient';
import {exactShardReceiptStatus,exactSignedCash} from './ownerVariableTopup';
import {readOwnedKalshiFeeds} from './personalExchangeRead';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {digest} from '../v13-production/types';

/** Operator-only maintenance; no HTTP route and no owner-confirmation substitute.
 * A terminal shard move is NOT a bot deposit. Close its unfinished funding plan,
 * retaining the successful shard receipt and leaving money in primary index 2.
 * Unrelated source-index activity does not justify rewriting bot cash/history.
 * Existing owner recovery/transfer semantics are not weakened or replaced.
 */
export const CLOSE_SHARD_ONLY='CLOSE_VERIFIED_SHARD_WITHOUT_BOT_TRANSFER_V1';
export type ShardMaintenanceInput={ownerId:string;accountId:string;planId:string;
 attemptId:string;providerTransferId:string;operator:string;reason:string;
 confirmation:string;apply:boolean};
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const KIND='OPERATOR_VERIFIED_SHARD_ONLY_CLOSURE';
const text=(v:unknown)=>typeof v==='string'?v:'';
const BASE='/trade-api/v2/portfolio/';
export async function closeVerifiedShardMaintenance(db:Pool,input:ShardMaintenanceInput,
 get:typeof getScopedKalshiJson=getScopedKalshiJson){
 assert.equal(input.confirmation,CLOSE_SHARD_ONLY,'exact_operator_confirmation_required');
 assert.ok(UUID.test(input.ownerId)&&UUID.test(input.planId)&&UUID.test(input.attemptId),'invalid_scope');
 assert.ok(/^[A-Za-z0-9_-]{8,128}$/.test(input.providerTransferId),'invalid_provider_id');
 assert.ok(input.operator.length>=3&&input.operator.length<=160&&input.reason.length>=12&&input.reason.length<=500,'audit_actor_required');
 const observationId='operator-shard-only:'+input.planId;
 const old=await db.query(`SELECT account_id,payload,digest FROM public.v13_production_observation
 WHERE id=$1 AND kind=$2`,[observationId,KIND]);
 if(old.rows.length){
  assert.equal(old.rows.length,1);const r=old.rows[0];
  assert.equal(r.account_id,input.accountId);assert.equal(r.payload.ownerId,input.ownerId);
  assert.equal(r.payload.attemptId,input.attemptId);assert.equal(r.payload.providerTransferId,input.providerTransferId);
  assert.equal(digest(r.payload),r.digest,'closure_receipt_integrity');
  return {ok:true,alreadyRecorded:true,tradingAuthorized:false,ordersSubmitted:0,transfersSubmitted:0,receiptId:observationId};
 }
 const rows=(await db.query(`SELECT a.*,p.id AS plan_id,p.state AS plan_state,p.amount_cents,p.prior_blocked_reason,
 p.authority_credential_id,p.authority_fingerprint,l.id AS attempt_id,l.leg,l.kind,l.state AS leg_state,
 l.exchange_transfer_id,l.attempted_at,l.shard_zero_before_micros::text AS source_before,
 l.primary_two_before_micros::text AS primary_before,l.bot_two_before_micros::text AS bot_before,
 (SELECT count(*)::int FROM private.kalshi_owner_topup_legs k WHERE k.topup_id=p.id) leg_count,
 c.id AS credential_id,c.key_fingerprint AS setup_fingerprint,s.decrypted_secret
 FROM public.v13_production_account a
 JOIN private.kalshi_owner_topups p ON p.execution_account_id=a.id AND p.owner_user_id=a.owner_user_id
 JOIN private.kalshi_owner_topup_legs l ON l.topup_id=p.id
 JOIN public.financial_accounts fa ON fa.id=a.kalshi_connection_id AND fa.user_id=a.owner_user_id AND fa.provider='kalshi'
 JOIN private.provider_connections pc ON pc.financial_account_id=fa.id
 JOIN private.kalshi_connection_credentials c ON c.financial_account_id=fa.id AND c.owner_user_id=a.owner_user_id
 AND c.provider_connection_id=pc.id AND c.role='account_setup_execution' AND c.revoked_at IS NULL
 AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
 JOIN vault.decrypted_secrets s ON s.id=c.vault_secret_id
 WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND p.id=$3::uuid AND l.id=$4::uuid`,
 [input.accountId,input.ownerId,input.planId,input.attemptId])).rows;
 assert.equal(rows.length,1,'unique_owned_plan_and_signer_required');const a=rows[0];
 const stopped=(r:Record<string,unknown>)=>r.kill_switch===true&&r.execution_enabled===false&&r.commissioned===true&&
 r.cash_precision_verified===true&&r.blocked_reason==='owner_topup_maintenance'&&String(r.reserved_micros)==='0';
 assert.ok(stopped(a),'account_must_be_stopped');assert.equal(String(a.subaccount),'1');assert.equal(String(a.exchange_index),'2');
 assert.equal(a.plan_state,'active');assert.equal(a.leg_count,1);assert.equal(a.leg,1);assert.equal(a.kind,'shard');
 assert.ok(['claimed','uncertain'].includes(a.leg_state),'only_unverified_original_shard');
 assert.equal(a.exchange_transfer_id,input.providerTransferId);assert.equal(a.authority_credential_id,a.credential_id);
 assert.equal(a.authority_fingerprint,a.setup_fingerprint);assert.equal(String(a.cash_micros),a.bot_before);
 const secret=JSON.parse(a.decrypted_secret);delete a.decrypted_secret;
 const creds={keyId:secret.api_key_id,privateKey:secret.private_key};
 assert.equal(dedicatedSignerFingerprint(creds.keyId,creds.privateKey),a.setup_fingerprint,'signer_identity_changed');
 const amount=BigInt(a.amount_cents)*10000n;
 const receipt=await get(creds,BASE+'intra_exchange_instance_transfers/'+input.providerTransferId,'') as {transfer:Record<string,unknown>};
 assert.equal(exactShardReceiptStatus(receipt?.transfer,input.providerTransferId,input.attemptId,amount),'complete','terminal_shard_receipt_required');
 // This operational exception requires a provider-correlated client ID and time,
 // not only an amount or an unrelated balance delta.
 assert.equal(receipt.transfer.client_transfer_id,input.attemptId,'exact_original_client_id_required');
 const created=Number(receipt.transfer.created_ts),claimed=new Date(a.attempted_at).getTime()/1000;
 assert.ok(Number.isSafeInteger(created)&&created>=claimed-120&&created<=claimed+300,'receipt_claim_time_mismatch');
 const feeds=await readOwnedKalshiFeeds(creds,Date.now(),get);
 assert.ok(feeds.ok,'complete_signed_bot_history_required');
 assert.equal(feeds.cashMicros,a.bot_before,'bot_cash_changed');
 assert.ok(feeds.positions.every((v:unknown)=>{
  const p=v as Record<string,unknown>;const n=p.position_fp??p.position??p.net_position_fp;
  return n!==undefined&&n!==null&&n!==''&&Number.isFinite(Number(n))&&Number(n)===0;
 }),'signed_position_not_flat');
 assert.ok(feeds.orders.every((v:unknown)=>['executed','canceled','cancelled','filled','expired'].includes(text((v as Record<string,unknown>).status).toLowerCase())),'signed_open_order_present');
 // Full subaccount-transfer pagination rules out a bot transfer hidden by an
 // equal-and-opposite movement. Never infer "not sent" from a flat balance.
 let cursor='',complete=false;const cursors=new Set<string>();let transferRecords=0;
 for(let page=0;page<15;page++){
  const doc=await get(creds,BASE+'subaccounts/transfers','?limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):'')) as Record<string,unknown>;
  assert.ok(Array.isArray(doc?.transfers),'transfer_history_unavailable');
  for(const item of doc.transfers){
   assert.ok(item&&typeof item==='object'&&!Array.isArray(item),'transfer_history_invalid');
   const t=item as Record<string,unknown>;const when=Number(t.created_ts);
   assert.ok(Number.isSafeInteger(when)&&when>0,'transfer_timestamp_invalid');transferRecords++;
   if(when>=claimed-120)assert.ok(Number(t.from_subaccount)!==1&&Number(t.to_subaccount)!==1,'bot_transfer_after_shard_claim');
  }
  if(doc.cursor===undefined||doc.cursor===null||doc.cursor===''){complete=true;break;}
  assert.ok(typeof doc.cursor==='string'&&doc.cursor.length<=1024&&!cursors.has(doc.cursor),'transfer_cursor_invalid');
  cursor=doc.cursor;cursors.add(cursor);
 }
 assert.ok(complete,'transfer_history_incomplete');
 const start=Date.now();
 const cash=await Promise.all(['?subaccount=0&exchange_index=0','?subaccount=0&exchange_index=2','?subaccount=1&exchange_index=2'].map(q=>get(creds,BASE+'balance',q)));
 const zero=exactSignedCash(cash[0],0,0),primary=exactSignedCash(cash[1],0,2),bot=exactSignedCash(cash[2],1,2);
 assert.ok(zero!==null&&primary!==null&&bot!==null,'fresh_signed_cash_required');
 assert.equal(bot,BigInt(a.bot_before),'bot_cash_changed');
 assert.equal(primary,BigInt(a.primary_before)+amount,'completed_shard_destination_changed');
 assert.ok(Date.now()-start<15000,'cash_evidence_expired');
 const evidence={version:1,name:KIND,ownerId:input.ownerId,accountId:input.accountId,planId:input.planId,
 attemptId:input.attemptId,providerTransferId:input.providerTransferId,operator:input.operator,reason:input.reason,
 authority:'AUTHORIZED_OPERATOR_MAINTENANCE_NOT_OWNER_CONSENT',providerReceipt:receipt.transfer,
 sourceBeforeMicros:a.source_before,sourceObservedMicros:String(zero),sourceDriftMicros:String(zero-(BigInt(a.source_before)-amount)),
 primaryBeforeMicros:a.primary_before,primaryObservedMicros:String(primary),botBeforeMicros:a.bot_before,botObservedMicros:String(bot),
 historyDigest:digest(feeds),transferHistoryRecords:transferRecords,cashDigest:digest(cash),observedAtMs:start,
 planDisposition:'CANCELLED_BEFORE_ANY_BOT_LEG',shardDisposition:'PROVIDER_COMPLETE',fundsRemain:'PRIMARY_SUBACCOUNT_0_EXCHANGE_2',
 cashDeltaMicros:'0',ordersSubmitted:0,transfersSubmitted:0,tradingAuthorized:false};
 const tx=await db.connect();let commitAttempted=false;
 try{
  await tx.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await tx.query("SET LOCAL lock_timeout='1500ms'");await tx.query("SET LOCAL statement_timeout='12000ms'");
  const owned=(await tx.query(`SELECT * FROM public.v13_production_account WHERE id=$1 AND owner_user_id=$2::uuid FOR UPDATE`,[input.accountId,input.ownerId])).rows;
  assert.equal(owned.length,1);const current=owned[0];assert.ok(stopped(current),'maintenance_state_changed');
  for(const key of ['policy_id','revision','owner_control_epoch','cash_micros','initial_cash_micros','net_funding_micros','reserved_micros','key_fingerprint'])
   assert.equal(String(current[key]),String(a[key]),'account_checkpoint_changed:'+key);
  const unresolved=(await tx.query(`SELECT
   (SELECT count(*)::int FROM public.v13_production_position WHERE account_id=$1 AND quantity_hundredths<>0) positions,
   (SELECT count(*)::int FROM public.v13_production_intent WHERE account_id=$1 AND state NOT IN ('TERMINAL','BLOCKED')) intents,
   (SELECT count(*)::int FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 AND (state='owned' OR arm_requested)) workers,
   (SELECT count(*)::int FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1 AND state IN ('prepared','attempted','pending','uncertain')) withdrawals`,[input.accountId])).rows[0];
  assert.deepEqual(unresolved,{positions:0,intents:0,workers:0,withdrawals:0},'unresolved_activity_present');
  const p=(await tx.query('SELECT * FROM private.kalshi_owner_topups WHERE id=$1::uuid FOR UPDATE',[input.planId])).rows;
  const legs=(await tx.query('SELECT * FROM private.kalshi_owner_topup_legs WHERE topup_id=$1::uuid FOR UPDATE',[input.planId])).rows;
  assert.equal(p.length,1);assert.equal(p[0].owner_user_id,input.ownerId);assert.equal(p[0].execution_account_id,input.accountId);
  assert.equal(p[0].state,'active');assert.equal(p[0].authority_credential_id,a.credential_id);assert.equal(p[0].authority_fingerprint,a.setup_fingerprint);
  assert.equal(p[0].amount_cents,a.amount_cents);assert.equal(p[0].prior_blocked_reason,a.prior_blocked_reason);
  assert.equal(legs.length,1);assert.equal(legs[0].id,input.attemptId);assert.equal(legs[0].leg,1);assert.equal(legs[0].kind,'shard');
  assert.equal(legs[0].state,a.leg_state);assert.equal(legs[0].exchange_transfer_id,input.providerTransferId);
  const credential=await tx.query(`SELECT id FROM private.kalshi_connection_credentials WHERE id=$1::uuid AND owner_user_id=$2::uuid
   AND revoked_at IS NULL AND key_fingerprint=$3 AND verification_reason='credential_verified' FOR SHARE`,[a.credential_id,input.ownerId,a.setup_fingerprint]);
  assert.equal(credential.rows.length,1,'credential_changed');
  const ledger=new ProductionLedger(db,input.accountId);await ledger.assertConservation(tx,current as Account);
  assert.ok(Date.now()>=start&&Date.now()-start<15000,'cash_evidence_expired');
  if(!input.apply){await tx.query('ROLLBACK');return {ok:true,preview:true,evidence,receiptId:observationId,tradingAuthorized:false};}
  const leg=await tx.query(`UPDATE private.kalshi_owner_topup_legs SET state='completed',verified_at=clock_timestamp(),updated_at=clock_timestamp(),
   shard_zero_after_micros=$2,primary_two_after_micros=$3,bot_two_after_micros=$4 WHERE id=$1::uuid AND state IN ('claimed','uncertain') RETURNING id`,
   [input.attemptId,String(zero),String(primary),String(bot)]);assert.equal(leg.rows.length,1);
  const closed=await tx.query(`UPDATE private.kalshi_owner_topups SET state='cancelled',cancelled_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE id=$1::uuid AND state='active' RETURNING id`,[input.planId]);assert.equal(closed.rows.length,1);
  await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest,observed_at)
   VALUES($1,$2,$3,$4::jsonb,$5,$6)`,[observationId,input.accountId,KIND,JSON.stringify(evidence),digest(evidence),new Date(start)]);
  const repaired=await tx.query(`UPDATE public.v13_production_account SET blocked_reason=$3,reconciled_at=$4,revision=revision+1
   WHERE id=$1 AND owner_user_id=$2::uuid AND kill_switch=true AND execution_enabled=false AND blocked_reason='owner_topup_maintenance' RETURNING *`,
   [input.accountId,input.ownerId,a.prior_blocked_reason??null,new Date(start)]);assert.equal(repaired.rows.length,1);
  await ledger.assertConservation(tx,repaired.rows[0] as Account);
  assert.ok(Date.now()>=start&&Date.now()-start<15000,'cash_evidence_expired');
  commitAttempted=true;await tx.query('COMMIT');
  return {ok:true,recorded:true,receiptId:observationId,evidenceDigest:digest(evidence),botCashMicros:String(bot),primaryCashMicros:String(primary),
   holdReason:repaired.rows[0].blocked_reason,tradingAuthorized:false,ordersSubmitted:0,transfersSubmitted:0};
 }catch(e){
  try{await tx.query('ROLLBACK');}catch{}
  if(commitAttempted)return {ok:false,uncertain:true,reason:'operator_closure_commit_outcome_unknown',receiptId:observationId,tradingAuthorized:false};
  throw e;
 }finally{tx.release();}
}
