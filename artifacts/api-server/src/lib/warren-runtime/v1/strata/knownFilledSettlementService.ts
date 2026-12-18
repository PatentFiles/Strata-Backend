import {readEconomicExitDischarges,unresolvedEconomicExposureSQL,assertNoEconomicExitContradiction,assertEconomicDischargeSettlements} from './economicExitDischargeScope';
import type {Pool,PoolClient} from '@workspace/db';
import {ProductionLedger,HeldReconciliationCommitUncertain,type Account} from '../v13-production/ledger';
import {digest,requireProof,type Request,type Snapshot} from '../v13-production/types';
import {personalAccountSnapshot,type OwnedKalshiRead} from './personalExchangeRead';
import {dedicatedSignerFingerprint} from './commissioning';
import {lockIndependentActivity} from './ownerUnknownRecoveryHeld';
import {proveKnownSettlement,KNOWN_SETTLEMENT_CONFIRM,type KnownSettlementTarget} from './knownFilledSettlementProof';

type Row=Record<string,unknown>;type Query={query(sql:string,args?:unknown[]):Promise<{rows:Row[]}>};
type Dependencies={db:Pool;now:()=>number;isScheduled:(owner:string,account:string)=>boolean;
 runtimeRole:()=>string;material:(db:Query,account:{owner_id:string;kalshi_connection_id:string;key_fingerprint:string})=>Promise<{keyId:string;privateKey:string}|null>;
 readFeeds:(material:{keyId:string;privateKey:string},at:number)=>Promise<OwnedKalshiRead|{ok:false;reason:string}>};
const UUID=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,HASH=/^[a-f0-9]{64}$/;
const facts={ordersSubmitted:false as const,workerStarted:false as const,tradingAuthorized:false as const};
const errorResult=(e:unknown)=>({ok:false as const,reason:e instanceof Error&&/^(warren_settlement|production)_[a-z_]+$/.test(e.message)?e.message:'warren_settlement_verification_failed',...facts});
const date=(v:unknown)=>v instanceof Date?v.getTime():Date.parse(String(v));
const COUNTS=()=>`SELECT
 ((SELECT count(*) FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=$1 AND state IN ('prepared','attempted','pending','uncertain'))+
  (SELECT count(*) FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=$1 AND state<>'completed')+
  (SELECT count(*) FROM private.kalshi_owner_topups WHERE execution_account_id=$1 AND state='active')+
  (SELECT count(*) FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=$1 AND state<>'completed')+
  (SELECT count(*) FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=$1 AND state<>'completed')+
  (SELECT count(*) FROM private.strata_emergency_exit_reservations x WHERE x.execution_account_id=$1 AND x.state IN ('PREPARED','DISPATCHED','UNKNOWN')${unresolvedEconomicExposureSQL('x.execution_account_id','x.client_order_id')}))::text AS pending`;

export function createKnownFilledSettlementService(deps:Dependencies){
 const db=deps.db,now=deps.now;
 const role=()=>requireProof(deps.runtimeRole()==='WARREN','warren_settlement_isolated_runtime_required');
 async function capture(q:Query,owner:string,lock=false){
  role();requireProof(UUID.test(owner),'warren_settlement_owner_invalid');
  const accounts=await q.query(`SELECT a.*,a.xmin::text AS row_revision FROM public.v13_production_account a
   WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 ORDER BY a.id LIMIT 2${lock?' FOR UPDATE OF a':''}`,[owner]);
  requireProof(accounts.rows.length===1,'warren_settlement_owned_account_ambiguous');const a=accounts.rows[0]!;
  const id=String(a.id);requireProof(a.commissioned===true&&a.cash_precision_verified===true&&a.blocked_reason===null&&
   String(a.reserved_micros)!=='0'&&!deps.isScheduled(owner,id),'warren_settlement_stopped_unblocked_account_required');
  const selection=await q.query(`SELECT s.*,s.xmin::text AS row_revision FROM private.strata_owner_bot_selection s
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid${lock?' FOR SHARE':''}`,[id,owner]);
  requireProof(selection.rows.length===1&&selection.rows[0]!.bot_id==='warren-buffett-delayed-cross-v1','warren_settlement_selected_warren_required');
  const workers=await q.query(`SELECT w.*,w.xmin::text AS row_revision FROM private.kalshi_account_worker_lease w
   WHERE execution_account_id=$1 AND owner_user_id=$2::uuid${lock?' FOR UPDATE':''}`,[id,owner]);
  requireProof(workers.rows.length===1,'warren_settlement_lease_ambiguous');const w=workers.rows[0]!;
  requireProof(w.arm_requested===false&&['owned','killed','released'].includes(String(w.state))&&
   (w.state==='released'||Number.isFinite(date(w.heartbeat_at))&&date(w.heartbeat_at)<=now()-30000)&&
   w.credential_fingerprint===a.key_fingerprint&&String(w.financial_account_id)===String(a.kalshi_connection_id),
   'warren_settlement_worker_not_stopped_or_stale');
  const authority=await q.query(`SELECT p.policy_hash,p.xmin::text AS policy_revision,c.id::text AS credential_id,
   c.vault_secret_id::text AS vault_id,c.xmin::text AS credential_revision,fa.xmin::text AS financial_revision,pc.xmin::text AS provider_revision
   FROM public.v13_live_money_policy p
   JOIN public.financial_accounts fa ON fa.id=$3 AND fa.user_id=$2::uuid AND fa.provider='kalshi'
   JOIN private.provider_connections pc ON pc.financial_account_id=fa.id AND pc.id=$4::uuid
   JOIN private.kalshi_connection_credentials c ON c.financial_account_id=fa.id AND c.provider_connection_id=pc.id AND c.owner_user_id=$2::uuid
   WHERE p.id=$5 AND p.execution_account_id=$1 AND p.state='APPROVED' AND c.role='restricted_execution'
    AND c.key_fingerprint=$6 AND c.revoked_at IS NULL AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
   ${lock?'FOR SHARE OF p,c,fa,pc':''}`,[id,owner,a.kalshi_connection_id,w.provider_connection_id,a.policy_id,a.key_fingerprint]);
  requireProof(authority.rows.length===1&&authority.rows[0]!.vault_id===String(w.vault_secret_id),'warren_settlement_credential_or_policy_changed');
  if(lock)await lockIndependentActivity(q as PoolClient,id);
  const activity=await q.query(COUNTS(),[id]);requireProof(activity.rows.length===1&&activity.rows[0]!.pending==='0','warren_settlement_independent_activity_pending');
  const arms=await q.query(`SELECT request_id FROM private.strata_owner_arm_attempt WHERE execution_account_id=$1
   AND control_epoch>=$2 AND state IN ('PREPARING','READY','STARTING')${lock?' FOR SHARE':''}`,[id,a.owner_control_epoch]);
  requireProof(arms.rows.length===0,'warren_settlement_arm_in_progress');
  const intents=(await q.query(`SELECT i.*,i.xmin::text AS row_revision FROM public.v13_production_intent i WHERE account_id=$1 ORDER BY created_at,id LIMIT 3001${lock?' FOR UPDATE':''}`,[id])).rows;
  const discharges=await readEconomicExitDischarges(q,id,lock);
  const dischargeBindings=discharges.map(d=>{
   const {exit_intent_id,client_order_id,settlement_event_id,settlement_digest,payload_digest,row_revision}=d;
   const bound={exit_intent_id,client_order_id,settlement_event_id,settlement_digest,payload_digest,row_revision};
   requireProof(Object.values(bound).every(v=>typeof v==='string'&&v.length>0),'warren_settlement_prior_exit_receipt_invalid');return bound;
  });
  const dischargedIds=new Set(dischargeBindings.map(d=>d.exit_intent_id));
  requireProof(intents.length>0&&intents.length<=3000&&intents.every(i=>
   i.terminal===true&&!['UNKNOWN','DISPATCHED','PREPARED'].includes(String(i.state))||
   i.kind==='EXIT'&&String(i.reserved_micros)==='0'&&dischargedIds.has(i.id)),
   'warren_settlement_all_orders_must_be_known_terminal');
  const positions=(await q.query(`SELECT p.*,p.xmin::text AS row_revision FROM public.v13_production_position p WHERE account_id=$1 ORDER BY id LIMIT 1001${lock?' FOR UPDATE':''}`,[id])).rows;
  const open=positions.filter(p=>BigInt(String(p.quantity_hundredths))>0n);
  requireProof(open.length===1&&positions.length<=1000,'warren_settlement_one_known_position_required');const position=open[0]!;
  const intent=intents.find(i=>i.id===position.id);
  requireProof(intent&&intent.kind==='ENTRY'&&intent.state==='TERMINAL'&&intent.exchange_order_id&&
   intent.market===position.market&&intent.side===position.side&&['YES','NO'].includes(String(position.side))&&
   BigInt(String(intent.filled_hundredths))===BigInt(String(position.quantity_hundredths))&&
   BigInt(String(intent.reserved_micros))===BigInt(String(a.reserved_micros))&&
   intents.every(i=>i.id===intent.id||BigInt(String(i.reserved_micros))===0n),'warren_settlement_target_not_exact');
  const events=(await q.query(`SELECT e.* FROM public.v13_production_event e WHERE account_id=$1 ORDER BY event_id LIMIT 6001${lock?' FOR SHARE':''}`,[id])).rows;
  requireProof(events.length<=6000,'warren_settlement_history_bound_exceeded');
  const target:KnownSettlementTarget={id:String(intent.id),market:String(position.market),side:position.side as 'YES'|'NO',
   quantityHundredths:String(position.quantity_hundredths),basisMicros:String(position.basis_micros),reservedMicros:String(a.reserved_micros)};
  const scopeDigest=digest({a,w,selection:selection.rows,authority:authority.rows,intents,positions,events,dischargeBindings});
  return {a,w,id,intents,events,target,scopeDigest,discharges};
 }
 const readScope=async(owner:string)=>{const c=await db.connect();try{await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await c.query("SET LOCAL statement_timeout='5000ms'");return await capture(c,owner);
 }finally{try{await c.query('ROLLBACK');}finally{c.release();}}};
 async function collect(owner:string){
  const before=await readScope(owner);let material=await deps.material(db,{owner_id:owner,kalshi_connection_id:String(before.a.kalshi_connection_id),key_fingerprint:String(before.a.key_fingerprint)});
  requireProof(material&&dedicatedSignerFingerprint(material.keyId,material.privateKey)===before.a.key_fingerprint,'warren_settlement_restricted_signer_unverified');
  const at=now();let feeds:Awaited<ReturnType<Dependencies['readFeeds']>>;
  try{feeds=await deps.readFeeds(material!,at);}finally{material=null;}
  requireProof(feeds.ok,'warren_settlement_signed_feeds_unavailable');if(!feeds.ok)throw Error('warren_settlement_signed_feeds_unavailable');
  const snapshot=personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:String(before.a.key_fingerprint)},feeds,before.intents.map(i=>i.request as Request));
  requireProof('identity' in snapshot,'warren_settlement_history_mapping_unverified');if(!('identity' in snapshot))throw Error('warren_settlement_history_mapping_unverified');
  assertNoEconomicExitContradiction(before.discharges,snapshot);assertEconomicDischargeSettlements(before.discharges,snapshot);
  const plan=proveKnownSettlement(snapshot,before.target,before.events.map(e=>String(e.event_id)),String(before.a.cash_micros),now());
  const after=await readScope(owner);requireProof(before.scopeDigest===after.scopeDigest,'warren_settlement_scope_changed');
  return {before,snapshot,plan,previewDigest:digest({scope:before.scopeDigest,plan})};
 }
 async function outcome(owner:string,requestId:string,q:Query=db){
  role();requireProof(UUID.test(owner)&&UUID.test(requestId),'warren_settlement_request_invalid');
  const rows=await q.query(`SELECT o.kind,o.payload,o.digest,a.cash_micros::text AS cash,a.reserved_micros::text AS reserve,
   a.kill_switch,a.execution_enabled,w.state,w.fencing_token::text AS fence,w.arm_requested
   FROM public.v13_production_observation o JOIN public.v13_production_account a ON a.id=o.account_id
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
   WHERE a.owner_user_id=$1::uuid AND o.id=$2 AND o.kind IN ('WARREN_KNOWN_SETTLEMENT_RECOVERY','WARREN_KNOWN_SETTLEMENT_CANCEL')`,[owner,'warren-settled:'+requestId]);
  if(rows.rows.length!==1)return {ok:false as const,status:'UNKNOWN' as const,reason:'warren_settlement_receipt_not_observed',requestId,...facts};
  const r=rows.rows[0]!,p=r.payload as Row;
  requireProof(p&&digest(p)===r.digest&&p.ownerId===owner&&p.requestId===requestId&&p.tradingAuthorized===false,'warren_settlement_receipt_invalid');
  if(r.kind==='WARREN_KNOWN_SETTLEMENT_CANCEL')return {ok:true as const,status:'CANCELED' as const,
   reason:'warren_settlement_request_canceled',requestId,targetIntentId:String(p.targetIntentId),previewDigest:String(p.previewDigest),...facts};
  return {ok:true as const,status:'RECORDED' as const,reason:'warren_settlement_accounted_and_stopped',requestId,targetIntentId:String(p.targetIntentId),previewDigest:String(p.previewDigest),
   market:p.market,cashAfterMicros:p.cashAfterMicros,cashDeltaMicros:p.cashDeltaMicros,pnlMicros:p.pnlMicros,reserveReleasedMicros:p.reserveReleasedMicros,
   currentStateMatches:r.cash===p.cashAfterMicros&&r.reserve==='0'&&r.kill_switch===true&&r.execution_enabled===false&&r.state==='released'&&r.fence===p.nextFence&&r.arm_requested===false,...facts};
 }
 return {
  async preview(owner:string){try{const x=await collect(owner);return {ok:true as const,version:'WARREN_KNOWN_SETTLEMENT_V1',
   targetIntentId:x.before.target.id,previewDigest:x.previewDigest,...x.plan,observedAt:new Date(x.snapshot.observedAtMs).toISOString(),...facts};}catch(e){return errorResult(e);}},
  async outcome(owner:string,requestId:string){try{return await outcome(owner,requestId);}catch(e){return {...errorResult(e),status:'UNKNOWN' as const};}},
  async cancel(owner:string,raw:unknown){
   let tx:PoolClient|undefined,commitSent=false,committed=false,requestId:string|null=null;
   try{
    role();const b=raw as Row;requireProof(UUID.test(owner)&&b&&typeof b==='object'&&!Array.isArray(b)&&
     Object.keys(b).sort().join(',')==='confirmation,previewDigest,requestId,targetIntentId'&&
     b.confirmation==='CANCEL_ONLY_MY_KNOWN_WARREN_SETTLEMENT_REQUEST'&&UUID.test(String(b.requestId))&&
     UUID.test(String(b.targetIntentId))&&HASH.test(String(b.previewDigest)),'warren_settlement_cancel_confirmation_required');requestId=String(b.requestId);
    tx=await db.connect();await tx.query('BEGIN');await tx.query("SET LOCAL lock_timeout='2s'");await tx.query("SET LOCAL statement_timeout='5000ms'");
    const target=await tx.query(`SELECT a.id FROM public.v13_production_account a JOIN public.v13_production_intent i ON i.account_id=a.id
     WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 AND i.id=$2 AND i.kind='ENTRY' FOR UPDATE OF a`,[owner,b.targetIntentId]);
    requireProof(target.rows.length===1,'warren_settlement_cancel_target_unverified');const id=String(target.rows[0]!.id);
    const prior=await outcome(owner,requestId,tx);if(prior.ok){requireProof(prior.targetIntentId===b.targetIntentId&&prior.previewDigest===b.previewDigest,'warren_settlement_request_identity_changed');return prior;}
    const receipt={ownerId:owner,requestId,accountId:id,targetIntentId:b.targetIntentId,previewDigest:b.previewDigest,...facts};
    await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
     VALUES($1,$2,'WARREN_KNOWN_SETTLEMENT_CANCEL',$3::jsonb,$4)`,['warren-settled:'+requestId,id,JSON.stringify(receipt),digest(receipt)]);
    commitSent=true;await tx.query('COMMIT');committed=true;return await outcome(owner,requestId);
   }catch(e){return {...errorResult(e),requestId,status:commitSent?'UNKNOWN' as const:'REFUSED' as const};}
   finally{if(tx){let discard=commitSent&&!committed;if(!committed)try{await tx.query('ROLLBACK');}catch{discard=true;}tx.release(discard);}}
  },
  async apply(owner:string,raw:unknown){
   let requestId:string|null=null;
   try{
    role();const b=raw as Row;requireProof(b&&typeof b==='object'&&!Array.isArray(b)&&Object.keys(b).sort().join(',')==='confirmation,previewDigest,requestId,targetIntentId'&&
     b.confirmation===KNOWN_SETTLEMENT_CONFIRM&&UUID.test(String(b.requestId))&&UUID.test(String(b.targetIntentId))&&HASH.test(String(b.previewDigest)),
     'warren_settlement_explicit_confirmation_required');requestId=String(b.requestId);
    const prior=await outcome(owner,requestId);if(prior.ok){
     requireProof(prior.targetIntentId===b.targetIntentId&&prior.previewDigest===b.previewDigest,'warren_settlement_request_identity_changed');return prior;
    }
    const x=await collect(owner);requireProof(x.previewDigest===b.previewDigest&&x.before.target.id===b.targetIntentId,'warren_settlement_preview_changed');
    const deadline=now()+15000,ledger=new ProductionLedger(db,x.before.id);
    await ledger.reconcileHeld(x.snapshot,String(x.before.a.revision),{
     now,deadlineMs:deadline,
     lock:async(tx,a)=>{requireProof(a.owner_user_id===owner&&!deps.isScheduled(owner,a.id),'warren_settlement_worker_started');
      const locked=await capture(tx,owner,true);requireProof(locked.scopeDigest===x.before.scopeDigest,'warren_settlement_locked_scope_changed');
      const prior=await tx.query('SELECT id FROM public.v13_production_observation WHERE account_id=$1 AND id=$2',[a.id,'warren-settled:'+requestId]);
      requireProof(prior.rows.length===0,'warren_settlement_request_already_terminal');},
     beforeCommit:async(tx,a)=>{
      requireProof(!deps.isScheduled(owner,a.id)&&a.blocked_reason===null&&String(a.reserved_micros)==='0'&&String(a.cash_micros)===x.plan.cashAfterMicros,
       'warren_settlement_final_financial_proof_failed');
      const exposure=await tx.query(`SELECT (SELECT count(*) FROM public.v13_production_position WHERE account_id=$1 AND (quantity_hundredths<>0 OR basis_micros<>0))+
       (SELECT count(*) FROM public.v13_production_intent i WHERE i.account_id=$1 AND (i.reserved_micros<>0 OR ((NOT i.terminal OR i.state IN ('PREPARED','DISPATCHED','UNKNOWN'))${unresolvedEconomicExposureSQL('i.account_id','i.client_order_id','i.kind')}))) AS n`,[a.id]);
      requireProof(exposure.rows.length===1&&String(exposure.rows[0]!.n)==='0','warren_settlement_local_exposure_remaining');
      const current=await tx.query(`UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false,account_kill=false,
       fencing_token=fencing_token+1,released_at=clock_timestamp(),heartbeat_at=clock_timestamp()
       WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND fencing_token=$3::bigint AND arm_requested=false
       RETURNING fencing_token::text`,[a.id,owner,x.before.w.fencing_token]);
      requireProof(current.rows.length===1,'warren_settlement_release_fence_changed');
      const stopped=await tx.query(`UPDATE public.v13_production_account SET kill_switch=true,execution_enabled=false
       WHERE id=$1 AND owner_user_id=$2::uuid AND revision=$3::bigint+1 RETURNING id`,[a.id,owner,x.before.a.revision]);
      requireProof(stopped.rows.length===1,'warren_settlement_stopped_state_unverified');
      const receipt={ownerId:owner,requestId,accountId:a.id,targetIntentId:x.before.target.id,previewDigest:x.previewDigest,
       market:x.plan.market,cashAfterMicros:x.plan.cashAfterMicros,cashDeltaMicros:x.plan.cashDeltaMicros,pnlMicros:x.plan.pnlMicros,
       reserveReleasedMicros:x.plan.reservedBeforeMicros,nextFence:current.rows[0]!.fencing_token,...facts};
      await tx.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
       VALUES($1,$2,'WARREN_KNOWN_SETTLEMENT_RECOVERY',$3::jsonb,$4)`,['warren-settled:'+requestId,a.id,JSON.stringify(receipt),digest(receipt)]);
     }});
    return await outcome(owner,requestId);
   }catch(e){return {...errorResult(e),requestId,status:e instanceof HeldReconciliationCommitUncertain?'UNKNOWN' as const:'REFUSED' as const};}
  }
 };
}
