import type { Pool, PoolClient } from "pg";
import type { IssuerScope } from "../../../artifacts/api-server/src/direct-review/config";
import { authenticatedArmSession } from "../../../artifacts/api-server/src/lib/strata/supabaseAuth";
import { inspectHeldTermsV2 } from "./inspectHeldTermsV2";
import {
  isAccount,
  isDigest,
  isUser,
} from "../../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence";

// No listener, bearer permission, START, policy change, queue, registry edit or grant.
// The credential-free caller supplies an internal confirm result, never request JSON.
// A production host must also pass its full approved role and release attestation.
const source =
  "ca0213de1e14ffcb82624429b1a1a39284b9835ec9d1c8614c68a340533b6433";
const deny = () => Error("direction_private_check_unavailable");
const pinned = async (c: PoolClient) => {
  const q = await c.query(
    `WITH service AS (
   SELECT oid FROM pg_roles WHERE rolname=session_user AND rolcanlogin AND NOT rolinherit
    AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 ), writer AS (
   SELECT oid FROM pg_roles WHERE rolname='strata_direction_compare_reader' AND NOT rolcanlogin
    AND NOT (rolinherit OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 ), expected(sig,body,visible) AS (VALUES
 ('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)','4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a',false),
 ('private.strata_held_direction_compare_v2(uuid,jsonb,uuid,text,text,text)',$1::text,true))
 SELECT session_user='strata_direction_compare_service' AND current_user=session_user
 AND current_setting('transaction_read_only')='on'
 AND current_setting('session_replication_role')='origin'
 AND current_setting('row_security')='on'
 AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member IN (SELECT oid FROM service UNION SELECT oid FROM writer))
 AND NOT EXISTS(SELECT FROM pg_class o JOIN pg_namespace n ON n.oid=o.relnamespace
   WHERE n.nspname IN ('private','public') AND o.relkind IN ('r','p','v','m','f') AND
   (o.relowner IN (SELECT oid FROM service UNION SELECT oid FROM writer)
     OR has_any_column_privilege(session_user,o.oid,'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_table_privilege(session_user,o.oid,'DELETE,TRUNCATE,TRIGGER')))

 AND NOT EXISTS(SELECT FROM pg_roles r JOIN pg_namespace n ON n.nspname IN ('private','public')
   WHERE r.oid IN (SELECT oid FROM service UNION SELECT oid FROM writer)
   AND (has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspowner=r.oid))
 AND NOT EXISTS(SELECT FROM pg_roles r JOIN pg_proc f ON f.prosecdef JOIN pg_namespace n ON n.oid=f.pronamespace
   WHERE r.oid IN (SELECT oid FROM service UNION SELECT oid FROM writer) AND n.nspname NOT IN ('pg_catalog','information_schema')
    AND f.oid<>'private.strata_held_direction_compare_v2(uuid,jsonb,uuid,text,text,text)'::regprocedure AND has_function_privilege(r.oid,f.oid,'EXECUTE'))
 AND NOT EXISTS(SELECT FROM writer w CROSS JOIN pg_class o JOIN pg_namespace n ON n.oid=o.relnamespace
   WHERE n.nspname IN ('private','public') AND o.relkind IN ('r','p','v','m','f')
     AND (has_table_privilege(w.oid,o.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
       OR has_any_column_privilege(w.oid,o.oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION')))
 AND NOT EXISTS(SELECT FROM writer w CROSS JOIN pg_class o JOIN pg_namespace n ON n.oid=o.relnamespace
   JOIN pg_attribute a ON a.attrelid=o.oid AND a.attnum>0 AND NOT a.attisdropped
   LEFT JOIN (VALUES
   ('private.kalshi_account_worker_lease'::regclass,ARRAY['account_kill','arm_requested','credential_fingerprint','execution_account_id','owner_user_id','state']::text[]),
   ('private.kalshi_connection_credentials'::regclass,ARRAY['financial_account_id','key_fingerprint','owner_user_id','provider_connection_id','revoked_at','role','verification_reason','verified_at']::text[]),
   ('private.strata_champion_direction_choice'::regclass,ARRAY['confirmed_at','direction_revision','evidence_digest','execution_account_id','execution_authority','mode','owner_user_id','review_id']::text[]),
   ('private.strata_champion_direction_review'::regclass,ARRAY['created_at','direction_revision','execution_account_id','expires_at','mode','owner_user_id','review_id','scoped_review','session_digest']::text[]),
   ('private.strata_class_review_v2'::regclass,ARRAY['account_id','confirmed_at','decision','evidence','owner_id','policy_hash','policy_id','predecessor','release_sha']::text[]),
   ('private.strata_current_class_v2'::regclass,ARRAY['decision','policy_id']::text[]),
   ('private.strata_direct_review_custody_v1'::regclass,ARRAY['account_id','configured_at','execution_fingerprint','financial_account_id','id','owner_user_id','provider_connection_id','revoked_at','service_binding','valid_until','verification_fingerprint']::text[]),
   ('private.strata_direct_rounding_authority'::regclass,ARRAY['account_id','owner_user_id','review_record_digest','revoked_at','run_binding','scope_generation','state']::text[]),
   ('private.strata_maintenance_flat_v1'::regclass,ARRAY['account_id']::text[]),
   ('private.strata_owner_arm_attempt'::regclass,ARRAY['control_epoch','execution_account_id','state']::text[]),
   ('private.strata_owner_bot_selection'::regclass,ARRAY['bot_fingerprint','bot_id','execution_account_id','owner_user_id','policy_hash','release_sha','revision']::text[]),
   ('private.strata_runtime_auth_user_v1'::regclass,ARRAY['banned_until','email_confirmed_at','id']::text[]),
   ('public.strata_configured_stake'::regclass,ARRAY['configured_stake_cents','execution_account_id','revision','risk_capital_cents','risk_preset_id','risk_preset_revision']::text[]),
   ('public.v13_live_money_policy'::regclass,ARRAY['approved_at','approved_by','capital_limit_cents','created_by','entry_limit_source','entry_time_in_force','execution_account_id','fee_formula_version','fee_policy_version','fee_source_url','id','max_daily_loss_cents','max_entry_all_in_cents','max_entry_stake_cents','max_fee_evidence_age_ms','max_open_positions','max_quote_age_ms','max_total_loss_cents','policy_hash','require_full_depth','state','strategy_parameter_hash','strategy_parameter_set_id','supersedes_policy_id']::text[]),
   ('public.v13_production_account'::regclass,ARRAY['blocked_reason','cash_micros','cash_precision_verified','commissioned','exchange_index','execution_enabled','id','kalshi_connection_id','key_fingerprint','kill_switch','owner_control_epoch','owner_held_policy','owner_user_id','policy_id','reserved_micros','subaccount']::text[])
   ) allowed(rel,c) ON allowed.rel=o.oid
   WHERE n.nspname IN ('private','public') AND o.relkind IN ('r','p','v','m','f')
   AND has_column_privilege(w.oid,o.oid,a.attnum,'SELECT') IS DISTINCT FROM coalesce(a.attname::text=ANY(allowed.c),false))
 AND 2=(SELECT count(*) FROM pg_class WHERE oid IN ('private.strata_champion_direction_review'::regclass,
    'private.strata_champion_direction_choice'::regclass) AND relrowsecurity)
 AND NOT has_function_privilege('strata_direct_review_service','private.strata_held_direction_compare_v2(uuid,jsonb,uuid,text,text,text)','EXECUTE')
 AND NOT has_function_privilege('strata_direct_review_writer','private.strata_held_direction_compare_v2(uuid,jsonb,uuid,text,text,text)','EXECUTE')
 AND 2=(SELECT count(*) FROM expected x JOIN pg_proc p ON p.oid=to_regprocedure(x.sig)
   CROSS JOIN writer w CROSS JOIN service s
   WHERE p.proowner=CASE WHEN x.visible THEN w.oid ELSE 'strata_direct_review_writer'::regrole END
    AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
    AND cardinality(p.proconfig)=2 AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
    AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=x.body
    AND has_function_privilege(s.oid,p.oid,'EXECUTE')=x.visible
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
       WHERE a.grantee<>p.proowner AND (NOT x.visible OR a.grantee<>s.oid OR a.is_grantable)))
 AS valid`,
    [source],
  );
  return q.rows.length === 1 && q.rows[0]?.valid === true;
};

export async function compareHeldDirectionV2(
  db: Pool,
  scope: IssuerScope,
  input: Parameters<typeof inspectHeldTermsV2>[0],
  observe?: (observedAt:number, validBefore:number)=>void,
) {
  const x = input?.request;
  const b = scope?.binding;
  if (
    process.env.STRATA_OFFLINE_ORDERS_DISABLED !== "true" ||
    process.env.NODE_ENV !== "test" ||
    !x ||
    !b ||
    scope.runMode !== true ||
    b.mode !== "OWNER_ONLY" ||
    !Object.isFrozen(scope) ||
    !Object.isFrozen(b) ||
    !isUser(scope.custodyId) ||
    !isUser(x.owner) ||
    !isAccount(x.account) ||
    !isDigest(x.reviewId) ||
    !isDigest(input.commitment) ||
    x.executionAuthority !== "NONE" ||
    b.issuerRevision !== x.release ||
    !isDigest(b.issuerSourceDigest) ||
    !isDigest(b.documentationPolicyDigest)
  )
    throw deny();
  const session = authenticatedArmSession(x.owner);
  const started = Date.now();
  const c = await db.connect();
  let discard = true;
  try {
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await c.query(
      "SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='5s'",
    );
    if (!(await pinned(c))) throw deny();
    const res = await c.query(
      `SELECT private.strata_held_direction_compare_v2($1::uuid,$2::jsonb,$3::uuid,$4::text,$5::text,$6::text) AS result`,
      [
        scope.custodyId,
        JSON.stringify(b),
        x.owner,
        x.account,
        session.digest,
        x.reviewId,
      ],
    );
    const v = res.rows[0]?.result;
    if (
      res.rows.length !== 1 ||
      !v ||
      v.kind !== "DIRECTION_HELD_COMPARISON_ONLY_V2" ||
      v.executionAuthority !== "NONE" ||
      !v.conditions ||
      v.conditions.owner !== x.owner ||
      v.conditions.selectionRelease !== b.issuerRevision ||
      v.conditions.currentCustody !== scope.custodyId ||
      v.conditions.currentSource !== b.issuerSourceDigest ||
      !isUser(v.conditions.classCustody) ||
      v.conditions.classCustody === scope.custodyId ||
      !isDigest(v.conditions.classSource) ||
      v.conditions.heldRelease === b.issuerRevision ||
      v.conditions.validBefore !== v.validBefore ||
      !Number.isSafeInteger(v.validBefore) ||
      !Number.isSafeInteger(v.observedAt) ||
      v.validBefore <= v.observedAt ||
      v.validBefore - v.observedAt > 5000
    )
      throw deny();
    await c.query("ROLLBACK");
    discard = false;
    const live = authenticatedArmSession(x.owner),
      now = Date.now();
    if (
      live.digest !== session.digest ||
      live.expires !== session.expires ||
      now >= v.validBefore ||
      now < started ||
      now - started > 5000
    )
      throw deny();
    // These properties are mandatory filters of the pinned DB projection. Its
    // snapshot confers no permission and cannot be used as a future run check.
    const comparison=inspectHeldTermsV2(
      input,
      {
        current: v.current,
        authenticatedOwner: x.owner,
        issuerRevision: b.issuerRevision,
        classRelease: v.conditions.heldRelease,
        currentSessionMfa: live.digest === session.digest,
        reviewRevoked: v.conditions.reviewRevoked,
        released: v.conditions.released,
        flat: v.conditions.flat,
        activeRun: v.conditions.activeRun,
        custodyValidUntil: v.validBefore,
        sessionValidUntil: live.expires,
        observedAt: v.observedAt,
      },
      now,
    );
    observe?.(v.observedAt, Math.min(v.validBefore,live.expires));
    return comparison;
  } catch {
    if (discard)
      try {
        await c.query("ROLLBACK");
      } catch {}
    throw deny();
  } finally {
    c.release(discard);
  }
}
