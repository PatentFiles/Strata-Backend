import {type Pool,type PoolClient} from "@workspace/db";
import {digest} from "../v13-production/types";
import {OWNED_SELF_SERVICE_SCOPE_SQL} from "./ownerSelfServiceEligibility";
import {OWNER_SIGNED_PROOF_ACCOUNT_SQL} from "./ownerSignedExchangeReleaseProof";
import {readNeverPostedReleaseHistory} from "./neverPostedReleaseHistory";
import {runtimeAuthSql} from "./runtimeAuthRelation";

export const confirmations = {
 PIN:"DISABLE_MY_STOPPED_ACCOUNT_FOR_MAINTENANCE_V1",
 RELEASE:"REMOVE_MY_PIN_KEEP_EXECUTION_DISABLED_V1",
} as const;
export type Action=keyof typeof confirmations;
export type Window={build:string; target:string; action:Action};
export class MaintenanceRefusal extends Error {}
export function check(ok:unknown,reason:string):asserts ok {
 if(!ok)throw new MaintenanceRefusal(reason);
}

// Require confirmed subject, unique provider, all verified keys, approved
// policy, configured stake and conserved cash. Bind versions as well as
// values, including the historical holder ID retained by a released lease.
const scopeSql=`WITH enrolled AS (${OWNED_SELF_SERVICE_SCOPE_SQL}),
 held AS (${OWNER_SIGNED_PROOF_ACCOUNT_SQL})
 SELECT gate.window_id::text,a.id,a.key_fingerprint,a.revision::text,a.owner_control_epoch::text AS epoch,
  a.cash_micros::text,a.execution_enabled,a.kill_switch,a.owner_held_policy,a.fee_artifact_digest,
  e.policy_hash,e.configured_stake_cents,s.xmin::text AS stake_revision,
  h.hold_revision,h.fee_policy_version,w.fencing_token::text AS fence,
  v.key_fingerprint AS verification_key,v.xmin::text AS verification_version,
  v.provider_connection_id::text AS connection,v.id::text AS verification_id,
  extract(epoch FROM v.verified_at)::text AS verification_time,
  k.id::text AS execution_id,extract(epoch FROM k.verified_at)::text AS execution_time,
  m.request_id::text AS previous,m.action AS last_action,m.target_sha AS last_target,m.release_sha AS last_release
 FROM enrolled e JOIN held h ON h.id=e.account_id
 JOIN public.v13_production_account a ON a.id=e.account_id
 JOIN private.strata_maintenance_flat_v1 f ON f.account_id=a.id
 JOIN (SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n DESC LIMIT 1) gate
   ON gate.phase=$2 AND gate.target_sha=$3 AND (gate.bridge_sha=$4 OR ($2='RELEASE' AND gate.target_sha=$4))
 JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN private.kalshi_connection_credentials k ON k.owner_user_id=a.owner_user_id AND k.financial_account_id=a.kalshi_connection_id
  AND k.role='restricted_execution' AND k.key_fingerprint=a.key_fingerprint AND k.revoked_at IS NULL
 JOIN private.kalshi_connection_credentials v ON v.owner_user_id=a.owner_user_id AND v.financial_account_id=a.kalshi_connection_id
  AND v.provider_connection_id=k.provider_connection_id AND v.role='verification' AND v.revoked_at IS NULL
  AND v.key_fingerprint<>k.key_fingerprint
 LEFT JOIN LATERAL (SELECT * FROM private.strata_owner_maintenance_v1 m WHERE m.execution_account_id=a.id
    AND m.owner_user_id=a.owner_user_id ORDER BY m.epoch DESC LIMIT 1) m ON true
 WHERE current_user=session_user AND pg_has_role(session_user,'strata_api_runtime','USAGE')
  AND NOT EXISTS(SELECT FROM pg_roles p WHERE pg_has_role(session_user,p.oid,'SET')
      AND (p.rolsuper OR p.rolbypassrls OR p.rolcreaterole OR p.rolreplication
           OR p.rolname IN ('strata_direct_review_service','strata_direct_review_writer','strata_champion_policy_writer')))
  AND a.owner_user_id=$1::uuid AND a.commissioned AND a.blocked_reason IS NULL AND h.diagnostic_held
  AND e.active_count=4 AND e.role_count=4 AND e.key_count=4 AND e.secret_count=4 AND e.verified_count=4
  AND e.restricted_count=1 AND e.conserved AND a.cash_precision_verified AND a.cash_micros>=0 AND a.reserved_micros=0
  AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
  AND w.financial_account_id=k.financial_account_id AND w.provider_connection_id=k.provider_connection_id
  AND w.credential_fingerprint=k.key_fingerprint AND w.vault_secret_id=k.vault_secret_id
  AND NOT EXISTS(SELECT FROM public.v13_production_position WHERE account_id=a.id
     AND (quantity_hundredths IS DISTINCT FROM 0 OR basis_micros IS DISTINCT FROM 0))
  AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt WHERE execution_account_id=a.id
     AND control_epoch=a.owner_control_epoch AND state IN ('PREPARING','READY','STARTING','STARTED'))
  AND NOT EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE execution_account_id=a.id
     AND state IN ('prepared','attempted','pending','uncertain'))
  AND NOT EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE execution_account_id=a.id
     AND state IS DISTINCT FROM 'completed')
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE execution_account_id=a.id
     AND state IN ('prepared','attempted','uncertain'))
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE execution_account_id=a.id
     AND state IN ('prepared','attempted','uncertain'))
  AND NOT EXISTS(SELECT FROM private.kalshi_owner_topups WHERE execution_account_id=a.id AND state='active')
 LIMIT 2`;

export async function loadScope(db:Pool|PoolClient,owner:string,window:Window,lock=false){
 if(lock){
  const a=await db.query(`SELECT id FROM public.v13_production_account
    WHERE owner_user_id=$1::uuid AND subaccount=1 AND exchange_index=2 FOR UPDATE`,[owner]);
  check(a.rows.length===1,"maintenance_account_ambiguous");
  const account=a.rows[0].id;
  await db.query("SELECT 1 FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1 FOR UPDATE",[account]);
  await db.query("SELECT request_id FROM private.strata_owner_arm_attempt WHERE execution_account_id=$1 AND state IN ('PREPARING','READY','STARTING','STARTED') FOR SHARE",[account]);
  await db.query("SELECT pg_advisory_xact_lock_shared(72521348)");
  await db.query(runtimeAuthSql("SELECT 1 FROM auth.users WHERE id=$1::uuid FOR SHARE"),[owner]);
  await db.query("SELECT 1 FROM private.kalshi_connection_credentials WHERE owner_user_id=$1::uuid AND revoked_at IS NULL ORDER BY id FOR SHARE",[owner]);
  await db.query("SELECT 1 FROM public.v13_live_money_policy WHERE execution_account_id=$1 AND state='APPROVED' FOR SHARE",[account]);
  await db.query("SELECT 1 FROM public.strata_configured_stake WHERE execution_account_id=$1 FOR SHARE",[account]);
 }
 const r=await db.query(scopeSql,[owner,window.action,window.target,window.build]);
 check(r.rows.length===1,"maintenance_stopped_flat_scope_required");
 const row=r.rows[0];
 if(window.action==="PIN")check(row.last_action!=="PIN","maintenance_already_pinned");
 else check(row.last_action==="PIN"&&row.last_target===window.target&&
   [row.last_release,row.last_target].includes(window.build)&&row.kill_switch===true&&row.execution_enabled===false,
   "maintenance_pin_scope_changed");
 const history=await readNeverPostedReleaseHistory(db,row.id,lock,{expiredExitOwnerId:owner});
 const historyDigest=history.historyDigest;
 return {row,historyDigest,scope:digest({owner,window,row,historyDigest})};
}
