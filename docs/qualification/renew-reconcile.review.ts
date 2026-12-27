// Unmounted operator source. No collector, credential material or venue code in this process.
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
type Client={getTransactionStatus():string|null;query<T=Record<string,unknown>>(sql:string,params?:unknown[]):Promise<{rowCount:number|null;rows:T[]}>};
import {authenticated,channel,loginSql,ids,type Pin,type Observation,type Challenge} from './renewal-wire.review';
import {readNeverPostedReleaseHistory} from '../../artifacts/api-server/src/lib/strata/neverPostedReleaseHistory';

declare const __STRATA_SCOPED_RENEWAL_REVIEW__:boolean;
type Plan = Readonly<{revision:string; source:string; next:string; until:string; old:string; previous:string; expired:string}>;
type Scope = {prior_enabled:boolean; prior_kill:boolean; account:string; owner:string; fingerprint:string; cash:string; scope:string; preserved:string; expected:string};
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
function requireTrue(ok:unknown,label:string):asserts ok {if(ok!==true)throw Error(label);}
const command=fileURLToPath(new URL('../../artifacts/api-server/scripts/direct-review-plan.mjs',import.meta.url));
function render(p:Plan){
 const args=[p.revision,p.source,p.next,p.until,p.old,p.previous,p.expired];
 requireTrue(args.every(s=>typeof s==='string'&&s.length<=64),'renewal_inputs_required');
 const sql=execFileSync(process.execPath,[command,'renew',...args],{encoding:'utf8',timeout:2000,env:{},stdio:['ignore','pipe','ignore']});
 requireTrue(sql.match(/^BEGIN;$/gm)?.length===1&&sql.match(/^COMMIT;$/gm)?.length===1&&
   sql.includes('custody_renewal_not_stopped')&&sql.includes('custody_replacement_unverified'),'renewal_plan_drift');
 // Keep every statement inside the existing binder. The outer account correction owns the transaction.
 return sql.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'');
}

const authorized=`SELECT current_database()='postgres' AND session_user='postgres' AND current_user=session_user
 AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
 AND current_setting('server_version_num')::int/10000=17 AND current_setting('transaction_isolation')='read committed'
 AND EXISTS (SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
 AND EXISTS (SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
 AND current_setting('strata.direct_review_account',true) ~ '^strata-account-[0-9a-f]{24}$' AS ok`;

const protectedRows=`jsonb_build_array(to_jsonb(w),to_jsonb(p),to_jsonb(st),to_jsonb(cr),
 (SELECT jsonb_agg(to_jsonb(d) ORDER BY to_jsonb(d)) FROM private.strata_direct_rounding_authority d WHERE d.account_id=a.id),
 (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.request_id) FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=a.id))`;
const digestSql=(sql:string)=>"encode(sha256(convert_to(("+sql+")::text,'UTF8')),'hex')";
const relations=`FROM public.v13_production_account a
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
 JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
 JOIN private.strata_class_review_v2 cr ON cr.account_id=a.id AND cr.owner_id=a.owner_user_id
   AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash
 JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision`;
// A renewal never changes the owner's selection. Keep legacy fixed approval
// separate from the all-in path, including all-in $15. The latter requires
// the live, immutable, owner-confirmed receipt and its historical predecessor.
const renewalTerms=`(
  (p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500 AND st.configured_stake_cents=1500
   AND st.risk_preset_id='strata-fixed-15-no-loss-cap-v1' AND st.risk_preset_revision=1
   AND st.risk_capital_cents=4500 AND p.capital_limit_cents=4500
   AND jsonb_typeof(cr.evidence)='object' AND NOT (cr.evidence?'stakeRevision'))
  OR
  (st.risk_preset_id='strata-cash-all-in-no-loss-v1' AND st.risk_preset_revision=1
   AND st.revision BETWEEN 2 AND 2147483647 AND st.configured_stake_cents BETWEEN 500 AND 2500000
   AND st.configured_stake_cents=st.risk_capital_cents
   AND p.max_entry_stake_cents=st.configured_stake_cents AND p.max_entry_all_in_cents=st.configured_stake_cents
   AND p.capital_limit_cents=st.configured_stake_cents
   AND p.max_daily_loss_cents=p.capital_limit_cents AND p.max_total_loss_cents=p.capital_limit_cents
   AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
   AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
   AND p.strategy_version='V1.3' AND p.entry_policy_version='v13-first-qualifying-cross-v2'
   AND p.champion_selected_by=p.approved_by AND p.entry_time_in_force='IOC'
   AND p.max_open_positions=1 AND p.require_full_depth
   AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
   AND p.fee_policy_version='owner_attested_historical_terms_v1'
   AND p.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
   AND cr.evidence->>'successorModel'=cr.evidence->>'nonce'
   AND cr.confirmed_at=p.approved_at AND cr.predecessor=p.supersedes_policy_id
   AND cr.confirmed_at>=c.configured_at AND cr.confirmed_at<c.valid_until
   AND cr.release_sha=c.service_binding->>'issuerRevision'
   AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
   AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
   AND cr.evidence->>'sessionDigest' ~ '^[a-f0-9]{64}$'
   AND cr.evidence->>'previewDigest' ~ '^[a-f0-9]{64}$'
   AND cr.evidence->>'cashDigest' ~ '^[a-f0-9]{64}$'
   AND NOT (cr.evidence?'successorConsent') AND NOT (cr.evidence?'publicationCapture')
   AND cr.evidence @> jsonb_build_object(
     'custody',c.id,'source',c.service_binding->>'issuerSourceDigest','sha',cr.release_sha,
     'owner',a.owner_user_id,'account',a.id,'previous',cr.predecessor,'hash',cr.previous_hash,
     'execution',a.key_fingerprint,'verification',c.verification_fingerprint,
     'action','approve','aal','aal2','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
     'hold','HOLD_TO_SETTLEMENT_V1','version',p.entry_limit_source,
     'champion',p.strategy_parameter_set_id,'parameters',p.strategy_parameter_hash,
     'quoteMs',p.max_quote_age_ms,'feeMs',p.max_fee_evidence_age_ms,
     'scoutMicros',520000,'confirmMicros',530000,'brtiMs',3000,
     'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
     'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
     'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
     'entryCents',st.configured_stake_cents,'allInCents',st.configured_stake_cents,
     'capitalCents',st.risk_capital_cents,'presetId',st.risk_preset_id,'selectedPresetId',st.risk_preset_id,
     'allocationPercent',100,'presetRevision',st.risk_preset_revision,'stakeRevision',st.revision,
     'feeVersion',p.fee_policy_version,'feeDigest',a.fee_artifact_digest,'formula',p.fee_formula_version,
     'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL)
   AND EXISTS(SELECT FROM public.v13_live_money_policy old_policy
     JOIN private.strata_class_review_v2 prior ON prior.policy_id=old_policy.id
       AND prior.policy_hash=old_policy.policy_hash AND prior.confirmed_at=old_policy.approved_at
       AND prior.owner_id=cr.owner_id AND prior.account_id=cr.account_id
       AND prior.decision=cr.evidence->>'previousDecision'
       AND prior.decision=encode(sha256(convert_to(prior.evidence::text,'UTF8')),'hex')
       AND prior.policy_id='class-v2-'||prior.release_sha||'-'||prior.decision
     WHERE old_policy.id=cr.predecessor AND old_policy.policy_hash=cr.previous_hash
       AND old_policy.execution_account_id=a.id AND old_policy.approved_by=p.approved_by
       AND old_policy.state='REVOKED' AND old_policy.version+1=p.version
       AND old_policy.approved_at<cr.confirmed_at AND old_policy.entry_limit_source=p.entry_limit_source
       AND old_policy.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'previousModel')
       AND old_policy.fee_source_url<>p.fee_source_url))
 ) IS TRUE`;

const inventory=`SELECT a.execution_enabled AS prior_enabled,a.kill_switch AS prior_kill,
 a.id AS account,a.owner_user_id::text AS owner,a.key_fingerprint AS fingerprint,a.cash_micros::text AS cash,
 ${digestSql('jsonb_build_array(to_jsonb(a),a.xmin::text,a.ctid::text,w.xmin::text,w.ctid::text,p.xmin::text,st.xmin::text,cr.xmin::text,c.xmin::text,e.xmin::text,v.xmin::text,fa.xmin::text,pc.xmin::text,u.email_confirmed_at,u.banned_until,to_jsonb(c),'+protectedRows+')')} AS scope,
 ${digestSql(protectedRows)} AS preserved,
 ${digestSql("to_jsonb(a)||jsonb_build_object('execution_enabled',false,'kill_switch',true,'owner_control_epoch',a.owner_control_epoch+1,'revision',a.revision+1)")} AS expected
 ${relations}
 JOIN private.strata_direct_review_custody_v1 c ON c.account_id=a.id AND c.owner_user_id=a.owner_user_id
   AND c.financial_account_id=a.kalshi_connection_id AND c.provider_connection_id=w.provider_connection_id
   AND c.execution_fingerprint=a.key_fingerprint AND c.id=$1::uuid AND c.revoked_at IS NULL
   AND c.valid_until=$2::timestamptz AND c.valid_until<=clock_timestamp() AND ${digestSql('c.service_binding')}=$3
 JOIN public.financial_accounts fa ON fa.id=c.financial_account_id AND fa.user_id=a.owner_user_id AND fa.provider='kalshi'
 JOIN private.provider_connections pc ON pc.id=c.provider_connection_id AND pc.financial_account_id=fa.id
 JOIN private.strata_runtime_auth_user_v1 u ON u.id=a.owner_user_id AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
 JOIN private.kalshi_connection_credentials e ON e.financial_account_id=c.financial_account_id
   AND e.owner_user_id=c.owner_user_id AND e.provider_connection_id=c.provider_connection_id
   AND e.role='restricted_execution' AND e.key_fingerprint=c.execution_fingerprint AND e.revoked_at IS NULL
   AND e.verification_reason='credential_verified' AND e.verified_at<=clock_timestamp() AND e.vault_secret_id=w.vault_secret_id
 JOIN private.kalshi_connection_credentials v ON v.financial_account_id=c.financial_account_id
   AND v.owner_user_id=c.owner_user_id AND v.provider_connection_id=c.provider_connection_id
   AND v.role='verification' AND v.key_fingerprint=c.verification_fingerprint AND v.revoked_at IS NULL
   AND v.verification_reason='credential_verified' AND v.verified_at<=clock_timestamp()
 WHERE a.id=current_setting('strata.direct_review_account',true)
 -- Admit only the released legacy state or its already-fenced counterpart.
 -- The signed scope includes both flags, and consumption matches them again.
 AND ((a.execution_enabled IS TRUE AND a.kill_switch IS FALSE)
   OR (a.execution_enabled IS FALSE AND a.kill_switch IS TRUE))
 AND a.commissioned AND a.cash_precision_verified
 AND a.cash_micros>=0 AND a.reconciled_at IS NOT NULL AND a.blocked_reason IS NULL AND a.reserved_micros=0
 AND a.subaccount=1 AND a.exchange_index=2 AND a.owner_control_epoch>0 AND a.revision>=0
 AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
   'accountId',a.id,'policyId',a.policy_id,'policyHash',p.policy_hash)
 AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill AND w.fencing_token>0
 AND w.released_at IS NOT NULL AND w.financial_account_id=c.financial_account_id AND w.credential_fingerprint=c.execution_fingerprint
 AND p.state='APPROVED' AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
 AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
 AND ${renewalTerms}
 AND EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
 AND EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_flat_v1'::regclass
  AND relowner=current_user::regrole AND reloptions @> ARRAY['security_barrier=true','security_invoker=false']
  AND ${digestSql('pg_get_viewdef(oid,false)')}='ac34b917e2785e174f548591e43577253c18b9f0755750509011adfe1d4a90d1')
 AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=a.id AND
  (r.control_epoch>a.owner_control_epoch OR (r.control_epoch=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED'))))
 AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=a.id
  AND d.state='APPROVED' AND d.revoked_at IS NULL AND
  (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE execution_account_id=a.id AND state='active')
 AND NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=a.id AND state IN ('prepared','attempted','pending','uncertain'))
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=a.id AND state IN ('prepared','attempted','uncertain'))
 AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=a.id AND state IN ('prepared','attempted','uncertain'))
 AND NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=a.id AND state IS DISTINCT FROM 'completed')
 AND NOT EXISTS(SELECT FROM private.kalshi_account_worker_lease
    WHERE state IS DISTINCT FROM 'released' OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)
 AND NOT EXISTS(SELECT FROM pg_rewrite WHERE ev_class='public.v13_production_account'::regclass AND ev_type='2')
 AND NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid='public.v13_production_account'::regclass
  AND NOT t.tgisinternal AND (t.tgtype::int & 16)=16 AND
  (cardinality(t.tgattr)=0 OR EXISTS(SELECT FROM pg_attribute att
    WHERE att.attrelid=t.tgrelid AND att.attnum=ANY(t.tgattr)
    AND att.attname IN ('execution_enabled','kill_switch','owner_control_epoch','revision'))))`;

// A transaction-only, non-waiting write fence. No network request to a venue occurs under lock.
const locks=`LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
 public.v13_production_intent,public.v13_production_position,public.v13_live_money_policy,
 private.strata_emergency_exit_reservations,private.strata_protective_exit_local_no_send,private.strata_economic_exit_discharge,
 private.strata_economic_settlement_receipt,public.v13_production_event,private.strata_economic_exit_discharge_cancel,
 private.strata_economic_settlement_cancel,private.strata_direct_rounding_authority,private.strata_direct_review_custody_v1,
 private.kalshi_owner_topups,private.strata_manual_profit_withdrawals,private.kalshi_owner_shard_allocations,
 private.kalshi_owner_pilot_transfers,private.strata_auto_withdrawal_maintenance,public.strata_configured_stake,
 private.strata_class_review_v2,private.strata_class_revocation_v2,private.kalshi_connection_credentials,
 public.v13_production_observation,public.financial_accounts,private.provider_connections IN SHARE ROW EXCLUSIVE MODE NOWAIT`;

function bind(scope:Scope,body:string,pins:string){return hash(JSON.stringify(['RECONCILE_DISABLED_FOR_EXACT_EXPIRED_RENEWAL_V1',scope.scope,hash(body),pins]));}
async function getScope(client:Client,p:Plan){
 const r=await client.query<Scope>(inventory,[p.old,p.expired,p.previous]);
 requireTrue(r.rowCount===1,'renewal_predecessor_not_eligible');
 return r.rows[0]!;
}

async function guard(client:Client,write=false){
 requireTrue(typeof __STRATA_SCOPED_RENEWAL_REVIEW__!=='undefined'&&__STRATA_SCOPED_RENEWAL_REVIEW__===true,'review_only');
 for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
   requireTrue(process.env[k]==='false','review_only');
 requireTrue(client.getTransactionStatus()==='I','dedicated_idle_operator_required');
 await client.query('BEGIN ISOLATION LEVEL READ COMMITTED '+(write?'READ WRITE':'READ ONLY'));
 await client.query("SET LOCAL search_path=pg_catalog; SET LOCAL row_security=off; SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1100ms'; SET LOCAL transaction_timeout='1800ms'");
 requireTrue((await client.query(authorized)).rows[0]?.ok,'managed_operator_required');
}

const linked=`SELECT c.*,o.observed_ms,o.history,o.snapshot,o.sig FROM private.renewal_challenge_v1 c
 JOIN private.renewal_observation_v1 o USING(nonce)
 JOIN (${loginSql(9)}) r ON r.oid=c.login_id
 WHERE c.nonce=$2 AND c.plan=$3 AND c.pin=$4 AND c.account=$5 AND c.owner_id=$6
 AND c.fingerprint=$7 AND c.cash=$8 AND o.observed_ms>=c.created_ms
 AND floor(extract(epoch FROM clock_timestamp())*1000)-c.created_ms BETWEEN 0 AND 5000
 AND floor(extract(epoch FROM clock_timestamp())*1000)-o.observed_ms BETWEEN 0 AND 5000`;

// Technical scope binding, never an approval. Permission stays with the authenticated managed operator.
// Preview, review, challenge, and consume are separate actions. Nothing self-authorizes.
export async function reviewStoppedRenewal(client:Client,proposal:Plan,input:Pin,action:'preview'|'challenge'|'consume'|'readback'='preview',nonce?:string){
 requireTrue(['preview','challenge','consume','readback'].includes(action),'invalid_review_action');
 const pin=Object.freeze({...input}),pins=await channel(client,pin,false);
 const p=Object.freeze({...proposal}),body=render(p);
 requireTrue(pin.revision===p.revision&&pin.source===p.source,'issuer_release_mismatch');
 let uncertain=false;
 try{
   await guard(client,action==='challenge'||action==='consume');
   if(action==='readback'){
    const rows=await client.query<Challenge&Observation>(`SELECT x.*,o.observed_ms,o.history,o.snapshot,o.sig
      FROM private.renewal_consumed_v1 z JOIN private.renewal_observation_v1 o USING(nonce)
       JOIN private.renewal_challenge_v1 x USING(nonce)
       JOIN private.strata_direct_review_custody_v1 original ON original.id=z.old_id
       JOIN private.strata_direct_review_custody_v1 successor ON successor.id=z.next_id
       JOIN (SELECT a.id,${digestSql('to_jsonb(a)')} projection,${digestSql(protectedRows)} preserved
         ${relations} WHERE a.kill_switch AND NOT a.execution_enabled AND w.state='released'
          AND NOT w.arm_requested AND NOT w.account_kill) a ON a.id=x.account
       WHERE x.nonce=$1 AND x.pin=$2 AND x.account=current_setting('strata.direct_review_account',true)
        AND x.plan=current_setting('strata.reviewed_renewal_digest',true)
        AND z.old_id=$3 AND z.next_id=$4 AND original.revoked_at=successor.configured_at
        AND original.account_id=x.account AND successor.account_id=x.account AND successor.revoked_at IS NULL
        AND successor.valid_until=$5 AND successor.valid_until>clock_timestamp()
        AND original.valid_until=$6 AND ${digestSql('original.service_binding')}=$7
        AND successor.service_binding->>'issuerRevision'=$8 AND successor.service_binding->>'issuerSourceDigest'=$9
        AND z.account_projection=a.projection AND z.preserved=a.preserved`,
      [nonce,pins,p.old,p.next,p.until,p.expired,p.previous,p.revision,p.source]);
    requireTrue(rows.rowCount===1&&authenticated(pin,rows.rows[0]!,rows.rows[0]!),'outcome_not_proven');
    await client.query('ROLLBACK');return {kind:'CONFIRMED_STOPPED',authority:'NONE'} as const;
   }
   const before=await getScope(client,p),digest=bind(before,body,pins);
   const approved=async()=>requireTrue((await client.query("SELECT current_setting('strata.reviewed_renewal_digest',true)=$1 ok",[digest])).rows[0]?.ok,'explicit_operator_approval_required');
   if(action==='preview'){await client.query('ROLLBACK');return {kind:'PREVIEW',digest} as const;}
   await approved();
   if(action==='challenge'){
    // A lost challenge acknowledgement cannot create another challenge for
    // the same reviewed plan or boot. Each fresh attempt needs its own pin.
    requireTrue((await client.query('SELECT pg_try_advisory_xact_lock(72521347) ok')).rows[0]?.ok,
     'concurrent_renewal');
    requireTrue((await client.query(`SELECT NOT EXISTS(SELECT FROM private.renewal_challenge_v1
     WHERE plan=$1 OR spki=$2) ok`,[digest,pin.spki])).rows[0]?.ok,'challenge_already_issued');
    const row=await client.query<{nonce:string}>(`INSERT INTO private.renewal_challenge_v1
      (account,owner_id,login_name,login_id,spki,pin,plan,fingerprint,cash)
      SELECT $2,$3,$1,r.oid,$4,$5,$6,$7,$8 FROM (${loginSql(9)}) r RETURNING nonce`,
      [pin.login,before.account,before.owner,pin.spki,pins,digest,before.fingerprint,before.cash,ids(pin)]);
    requireTrue(row.rowCount===1,'observer_login_unverified');
    await client.query('COMMIT');return {kind:'CHALLENGE',nonce:row.rows[0]!.nonce,digest} as const;
   }
   const args=[pin.login,nonce,digest,pins,before.account,before.owner,before.fingerprint,before.cash,ids(pin)];
   const signed=async()=>{
    const r=await client.query<Challenge&Observation>(linked,args);
    const x=r.rows[0];requireTrue(r.rowCount===1&&!!x&&authenticated(pin,x,x),'signed_flatness_required');
    return x!;
   };
   const event=await signed();
   const claim=hash(randomUUID());
   // Burn even if the locked, one-shot redemption aborts. Ambiguity requires readback.
   const claimed=await client.query(`INSERT INTO private.renewal_claim_v1(nonce,claimant)
     SELECT $1,$2 WHERE floor(extract(epoch FROM clock_timestamp())*1000)-$3::bigint BETWEEN 0 AND 5000
     ON CONFLICT(nonce) DO NOTHING`,[nonce,claim,event.created_ms]);
   requireTrue(claimed.rowCount===1,'already_claimed_or_expired');
   await client.query('COMMIT');
   await guard(client,true);
   await approved();
   requireTrue((await client.query("SELECT pg_try_advisory_xact_lock(72521347) AND pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0)) ok")).rows[0]?.ok,'concurrent_renewal');
   await client.query(locks);
   requireTrue((await client.query('SELECT id FROM private.strata_runtime_auth_user_v1 WHERE id=$1 FOR SHARE NOWAIT',[before.owner])).rowCount===1,'owner_lock_failed');
   const locked=await getScope(client,p);
   requireTrue(bind(locked,body,pins)===digest,'stale_scoped_renewal');
   requireTrue((await signed()).sig===event.sig,'signed_scope_changed');
   const financial=await readNeverPostedReleaseHistory(client,before.account,true,{expiredExitOwnerId:before.owner});
   requireTrue(financial.historyDigest===event.history,'signed_history_drift');
   const delta=await client.query(`UPDATE public.v13_production_account
       SET execution_enabled=false,kill_switch=true,revision=revision+1,owner_control_epoch=owner_control_epoch+1
       WHERE id=$1 AND owner_user_id=$2 AND execution_enabled=$4::boolean AND kill_switch=$5::boolean
          AND ((execution_enabled IS TRUE AND kill_switch IS FALSE)
            OR (execution_enabled IS FALSE AND kill_switch IS TRUE))
          AND floor(extract(epoch FROM clock_timestamp())*1000)-$3::bigint BETWEEN 0 AND 5000`,
     [before.account,before.owner,Number(event.observed_ms),before.prior_enabled,before.prior_kill]);
   requireTrue(delta.rowCount===1,'signed_scope_expired');
   await client.query(body);
   await client.query('SET CONSTRAINTS ALL IMMEDIATE');
   const final=await client.query(`SELECT ${digestSql('to_jsonb(a)')}=$2 AND ${digestSql(protectedRows)}=$3 AS exact
     ${relations} WHERE a.id=$1`,[before.account,before.expected,before.preserved]);
   requireTrue(final.rowCount===1&&final.rows[0]?.exact===true,'unexpected_reconciliation_delta');
   const receipt=await client.query(`INSERT INTO private.renewal_consumed_v1(nonce,old_id,next_id,account_projection,preserved)
     SELECT nonce,$3,$4,$5,$6 FROM private.renewal_claim_v1 WHERE nonce=$1 AND claimant=$2
     AND floor(extract(epoch FROM clock_timestamp())*1000)-$7::bigint BETWEEN 0 AND 5000`,
     [nonce,claim,p.old,p.next,before.expected,before.preserved,event.created_ms]);
   requireTrue(receipt.rowCount===1,'signed_scope_expired');
   await client.query("SELECT set_config('strata.signed_observed_ms',$1,true)",[event.created_ms]);
   uncertain=true;
   const result=await client.query(`DO $verify$ BEGIN
    IF (floor(extract(epoch FROM clock_timestamp())*1000)-current_setting('strata.signed_observed_ms')::bigint BETWEEN 0 AND 5000)
      IS NOT TRUE THEN RAISE EXCEPTION 'signed_scope_expired'; END IF; END $verify$;
    COMMIT;`);
   requireTrue(Array.isArray(result)&&result.at(-1)?.command==='COMMIT','renewal_outcome_unverified');
   uncertain=false;
   return {kind:'RENEWED_STOPPED',digest,history:event.history,snapshot:event.snapshot,
       observed:Number(event.observed_ms),executionEnabled:false,ordersSubmitted:false,consentIssued:false} as const;
 }catch(error){
   if(uncertain&&error instanceof Error&&error.message==='signed_scope_expired'&&'code' in error&&error.code==='P0001'){
     await client.query('ROLLBACK');
     throw Error('renewal_precommit_refused');
   }
   if(uncertain)throw Error('renewal_commit_unconfirmed_read_back_before_retry');
   if(client.getTransactionStatus()==='T'||client.getTransactionStatus()==='E')await client.query('ROLLBACK');
   // Return only a safe fixed category, never a database exception, credential or receipt detail.
   const message=error instanceof Error?error.message:'';
   if(/^(outcome_not_proven|observer_login_unverified|signed_flatness_required|already_claimed_or_expired|managed_operator_required|renewal_predecessor_not_eligible|explicit_operator_approval_required|independent_signed_flatness_required|challenge_already_issued|concurrent_renewal|stale_scoped_renewal|signed_history_drift|signed_scope_expired|unexpected_reconciliation_delta)$/.test(message))throw Error(message);
   throw Error('renewal_transaction_refused');
 }
}

import {waitForObservation} from './renewal-delivery.review';
export {waitForObservation};

// Accept only an already-issued challenge in the authenticated operator's
// separately approved scope. Never set an approval, return financial fields,
// or retry an uncertain commit. Persist the challenge reference securely
// before this call. A different session must confirm the durable result.
export async function finishReviewedHandoff(db:Client,proposal:Plan,input:Pin,plan:string,nonce:string){
 const pin=Object.freeze({...input}),p=Object.freeze({...proposal});
 requireTrue(/^[a-f0-9]{64}$/.test(plan)&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce),'invalid_review_action');
 await waitForObservation(db,pin,plan,nonce);
 const result=await reviewStoppedRenewal(db,p,pin,'consume',nonce);
 requireTrue(result.kind==='RENEWED_STOPPED'&&result.digest===plan&&result.executionEnabled===false&&
   result.consentIssued===false&&result.ordersSubmitted===false,'renewal_commit_unconfirmed_read_back_before_retry');
 return {kind:'READBACK_REQUIRED',authority:'NONE'} as const;
}

/**
 * Operator-only preview on the already authenticated managed connection.
 * Check both catalog identities before requesting independent plan approval.
 * This cannot issue, consume or acknowledge a challenge. The existing
 * transaction revalidates the roles again at challenge and consumption.
 */
export async function previewConnectedHandoff(client:Client,proposal:Plan,input:Pin){
 const pin=Object.freeze({...input}),plan=Object.freeze({...proposal});
 await channel(client,pin,false);
 try{
   await guard(client);
   const bound=await client.query(loginSql(2),[pin.login,ids(pin)]);
   requireTrue(bound.rowCount===1,'observer_login_unverified');
   await client.query('ROLLBACK');
 }catch(error){
   if(client.getTransactionStatus()==='T'||client.getTransactionStatus()==='E')await client.query('ROLLBACK');
   throw error;
 }
 return reviewStoppedRenewal(client,plan,pin,'preview');
}
