-- Operator-reviewed PG17 installation for the read-only direction comparison.
-- Run only through a verified operator connection in a stopped window.
-- No login, password, issuer decision, history change, worker or execution grant.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='5s';
SET LOCAL createrole_self_grant='';
DO $operator$
BEGIN
  IF (current_user='postgres' AND session_user=current_user AND current_setting('role')='none'
      AND current_database()='postgres' AND current_setting('server_version_num')::int/10000=17
      AND NOT pg_is_in_recovery() AND current_setting('session_replication_role')='origin'
      AND current_setting('row_security')='on' AND current_setting('transaction_isolation')='read committed'
      AND EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
      AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
      AND pg_try_advisory_xact_lock(72521347)) IS NOT TRUE
      THEN RAISE EXCEPTION 'direction_operator_required'; END IF;
END $operator$;
-- Fail immediately on another operation. Lock the backing relations of the
-- flatness view too so pending writes cannot race the stopped-state check.
LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,
 private.strata_owner_arm_attempt,private.strata_champion_direction_choice,
 private.strata_champion_direction_review,public.v13_live_money_policy,
 public.strata_configured_stake,private.strata_class_review_v2,
 private.strata_direct_review_custody_v1,private.strata_direct_rounding_authority,
 private.strata_owner_bot_selection,private.kalshi_connection_credentials
 IN EXCLUSIVE MODE NOWAIT;
LOCK TABLE private.strata_maintenance_flat_v1 IN SHARE MODE NOWAIT;
DO $scope$
BEGIN
  IF (to_regrole('strata_direction_probe') IS NULL AND to_regrole('strata_direction_snapshot') IS NULL
    AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='private'::regnamespace AND proname='strata_direction_probe_v2')
    AND (SELECT count(*)=12 AND bool_and(relkind='r' AND relowner=current_user::regrole
        AND relrowsecurity AND NOT relforcerowsecurity
        AND NOT EXISTS(SELECT FROM pg_policy y WHERE y.polrelid=c.oid AND 0=ANY(y.polroles) AND y.polcmd IN ('r','*')))
      FROM pg_class c WHERE oid IN ('private.strata_champion_direction_choice'::regclass,
        'private.strata_owner_arm_attempt'::regclass,'private.strata_champion_direction_review'::regclass,
        'public.v13_production_account'::regclass,'private.kalshi_account_worker_lease'::regclass,
        'public.v13_live_money_policy'::regclass,'public.strata_configured_stake'::regclass,
        'private.strata_class_review_v2'::regclass,'private.strata_direct_review_custody_v1'::regclass,
        'private.strata_direct_rounding_authority'::regclass,'private.strata_owner_bot_selection'::regclass,
        'private.kalshi_connection_credentials'::regclass))
    AND (SELECT count(*)=3 FROM pg_class c JOIN (VALUES
      ('private.strata_current_class_v2'::regclass,'283f821890d90cebd15302c33a40c7c1623b1908626fc4c660aca2c83b5b93b6'),
      ('private.strata_maintenance_flat_v1'::regclass,'ac34b917e2785e174f548591e43577253c18b9f0755750509011adfe1d4a90d1'),
      ('private.strata_runtime_auth_user_v1'::regclass,'cc5cbfd9d37adc2f89d3f771538b4daf15d930aa4942573151020f3f45840292')
     ) expected(view_id,h) ON c.oid=expected.view_id
      WHERE c.relkind='v' AND c.relowner=current_user::regrole
        AND c.reloptions @> ARRAY['security_barrier=true']
        AND NOT coalesce('security_invoker=true'=ANY(c.reloptions),false)
        AND encode(sha256(convert_to(pg_get_viewdef(c.oid,false),'UTF8')),'hex')=expected.h)
   ) IS NOT TRUE THEN RAISE EXCEPTION 'direction_catalog_ineligible'; END IF;
END $scope$;
DO $stopped$
BEGIN
  IF NOT EXISTS(SELECT FROM public.v13_production_account)
     OR EXISTS(SELECT FROM public.v13_production_account a
        WHERE a.owner_control_epoch IS NULL OR a.blocked_reason IS NOT NULL OR a.reserved_micros IS DISTINCT FROM 0
         OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
         OR NOT ((a.execution_enabled IS FALSE AND a.kill_switch IS TRUE)
              OR (a.execution_enabled IS TRUE AND a.kill_switch IS FALSE AND a.commissioned IS TRUE
               AND a.cash_precision_verified IS TRUE AND a.owner_control_epoch>0
               AND 1=(SELECT count(*) FROM private.kalshi_account_worker_lease w
                 WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
                  AND w.released_at IS NOT NULL AND w.fencing_token>0
                  AND w.financial_account_id=a.kalshi_connection_id AND w.credential_fingerprint=a.key_fingerprint)))
         OR EXISTS(SELECT FROM private.strata_owner_arm_attempt t WHERE t.execution_account_id=a.id
              AND (t.control_epoch IS NULL OR t.control_epoch>a.owner_control_epoch
                OR (t.control_epoch=a.owner_control_epoch AND (t.state IS NULL OR t.state IN ('PREPARING','READY','STARTING','STARTED'))))))
     OR EXISTS(SELECT FROM private.kalshi_account_worker_lease w WHERE w.state IS DISTINCT FROM 'released'
        OR w.arm_requested IS DISTINCT FROM false OR w.account_kill IS DISTINCT FROM false
        OR NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id))
  THEN RAISE EXCEPTION 'direction_stopped_flat_required'; END IF;
END $stopped$;
CREATE ROLE strata_direction_snapshot NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
CREATE ROLE strata_direction_probe NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL CONNECTION LIMIT 2;
GRANT USAGE ON SCHEMA private TO strata_direction_probe,strata_direction_snapshot;
GRANT USAGE ON SCHEMA public TO strata_direction_snapshot;
  GRANT SELECT (execution_account_id,owner_user_id,mode,direction_revision,review_id,evidence_digest,execution_authority,confirmed_at) ON private.strata_champion_direction_choice TO strata_direction_snapshot;
  GRANT SELECT (account_id) ON private.strata_maintenance_flat_v1 TO strata_direction_snapshot;
  GRANT SELECT (execution_account_id,control_epoch,state) ON private.strata_owner_arm_attempt TO strata_direction_snapshot;
  GRANT SELECT (scoped_review,expires_at,created_at,session_digest,execution_account_id,owner_user_id,mode,direction_revision,review_id) ON private.strata_champion_direction_review TO strata_direction_snapshot;
  GRANT SELECT (owner_user_id,id,owner_control_epoch,key_fingerprint,subaccount,exchange_index,commissioned,blocked_reason,policy_id,execution_enabled,kill_switch,cash_precision_verified,reserved_micros,cash_micros,owner_held_policy,kalshi_connection_id) ON public.v13_production_account TO strata_direction_snapshot;
  GRANT SELECT (state,arm_requested,account_kill,execution_account_id,owner_user_id,credential_fingerprint) ON private.kalshi_account_worker_lease TO strata_direction_snapshot;
  GRANT SELECT (id,policy_hash,execution_account_id,state,approved_by,created_by,strategy_parameter_set_id,strategy_parameter_hash,entry_limit_source,max_open_positions,require_full_depth,entry_time_in_force,max_quote_age_ms,max_fee_evidence_age_ms,max_entry_stake_cents,max_entry_all_in_cents,capital_limit_cents,max_daily_loss_cents,max_total_loss_cents,approved_at,supersedes_policy_id,fee_policy_version,fee_formula_version,fee_source_url) ON public.v13_live_money_policy TO strata_direction_snapshot;
  GRANT SELECT (revision,configured_stake_cents,execution_account_id,risk_preset_id,risk_preset_revision,risk_capital_cents) ON public.strata_configured_stake TO strata_direction_snapshot;
  GRANT SELECT (release_sha,decision,owner_id,account_id,policy_id,policy_hash,confirmed_at,predecessor,evidence) ON private.strata_class_review_v2 TO strata_direction_snapshot;
  GRANT SELECT (decision,policy_id) ON private.strata_current_class_v2 TO strata_direction_snapshot;
  GRANT SELECT (id,owner_user_id,account_id,service_binding,configured_at,revoked_at,valid_until,execution_fingerprint,verification_fingerprint,financial_account_id,provider_connection_id) ON private.strata_direct_review_custody_v1 TO strata_direction_snapshot;
  GRANT SELECT (account_id,state,revoked_at,run_binding,owner_user_id,scope_generation,review_record_digest) ON private.strata_direct_rounding_authority TO strata_direction_snapshot;
  GRANT SELECT (execution_account_id,owner_user_id,bot_id,policy_hash,release_sha,bot_fingerprint,revision) ON private.strata_owner_bot_selection TO strata_direction_snapshot;
  GRANT SELECT (id,email_confirmed_at,banned_until) ON private.strata_runtime_auth_user_v1 TO strata_direction_snapshot;
  GRANT SELECT (owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,verified_at,revoked_at,verification_reason) ON private.kalshi_connection_credentials TO strata_direction_snapshot;
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_champion_direction_choice FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_owner_arm_attempt FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_champion_direction_review FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON public.v13_production_account FOR SELECT TO strata_direction_snapshot
    USING (id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.kalshi_account_worker_lease FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON public.v13_live_money_policy FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON public.strata_configured_stake FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_class_review_v2 FOR SELECT TO strata_direction_snapshot
    USING (account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_direct_review_custody_v1 FOR SELECT TO strata_direction_snapshot
    USING (account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_direct_rounding_authority FOR SELECT TO strata_direction_snapshot
    USING (account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.strata_owner_bot_selection FOR SELECT TO strata_direction_snapshot
    USING (execution_account_id=current_setting('strata.dx_account',true));
  CREATE POLICY direction_snapshot_read_v2 ON private.kalshi_connection_credentials FOR SELECT TO strata_direction_snapshot
    USING (owner_user_id=current_setting('strata.dx_owner',true)::uuid);

CREATE FUNCTION private.strata_direction_probe_v2(p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,
      p_session text,p_review text,p_expected jsonb,p_inner text,p_observed bigint,p_session_end bigint,
      p_review_start bigint,p_review_end bigint)
      RETURNS boolean LANGUAGE plpgsql STABLE STRICT SECURITY DEFINER
      SET search_path=pg_catalog SET row_security=on AS $check$-- Isolated comparison of one documented custody replacement only. This cannot issue a grant.
-- The original policy ID, evidence and source stay tied to the prior release.
-- An identical or ambiguous pair is rejected, as are all unlinked releases.
-- Review body only. Returns a single match bit, never an authorization.
-- STABLE, SECURITY DEFINER, pg_catalog only, row_security=on. Loaded by the
-- socket-only test under an isolated role pair. No V1 access or write paths.
DECLARE
  terms jsonb;
  conditions jsonb;
  cutoff bigint;
  v jsonb;
  e jsonb;
  now_ms bigint;
  receipt text;
BEGIN
  IF (session_user='strata_direction_probe' AND current_user='strata_direction_snapshot'
    AND current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='read committed'
    AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
    AND current_setting('search_path')='pg_catalog' AND p_binding->>'mode'='OWNER_ONLY'
    AND p_binding->>'issuerRevision' ~ '^[a-f0-9]{40}$' AND p_binding->>'issuerSourceDigest' ~ '^[a-f0-9]{64}$'
    AND p_subject IS NOT NULL AND p_account IS NOT NULL AND p_custody IS NOT NULL
    AND p_session ~ '^[a-f0-9]{64}$' AND p_review ~ '^[a-f0-9]{64}$') IS NOT TRUE
    THEN RETURN false; END IF;

  now_ms:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  IF (p_expected->>'executionAuthority'='NONE'
      AND p_expected->>'owner'=p_subject::text AND p_expected->>'account'=p_account
      AND p_expected->>'reviewId'=p_review AND p_inner~'^[0-9a-f]{64}$'
      AND p_review_start>0 AND p_review_start<=now_ms
      AND p_session_end>now_ms AND p_review_end=least(p_review_start+60000,p_session_end)
      AND p_review_end>now_ms AND p_observed>0 AND p_observed<=now_ms
      AND now_ms<p_observed+5000) IS NOT TRUE THEN RETURN false; END IF;
  receipt:=encode(sha256(convert_to(format(
    '["STOPPED_DIRECTION_CONFIRMATION_V2","%s","%s",%s,%s,%s,%s,"%s"]',
    p_inner,p_session,p_session_end,p_observed,p_review_start,p_review_end,p_review),'UTF8')),'hex');
  IF receipt IS DISTINCT FROM p_expected->>'confirmation' THEN RETURN false; END IF;

  -- A hidden conflicting row can make a NOT EXISTS predicate look true.
  -- Require the exact account-scoped read policy on each base table. Reject
  -- additional rules for the role, including PUBLIC and restrictive policies.
  IF EXISTS (
    WITH required(rel,expr) AS (VALUES
    ('private.strata_champion_direction_choice'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_owner_arm_attempt'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_champion_direction_review'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('public.v13_production_account'::regclass,$x$(id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.kalshi_account_worker_lease'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('public.v13_live_money_policy'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('public.strata_configured_stake'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_class_review_v2'::regclass,$x$(account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_direct_review_custody_v1'::regclass,$x$(account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_direct_rounding_authority'::regclass,$x$(account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.strata_owner_bot_selection'::regclass,$x$(execution_account_id = current_setting('strata.dx_account'::text, true))$x$),
    ('private.kalshi_connection_credentials'::regclass,$x$(owner_user_id = (current_setting('strata.dx_owner'::text, true))::uuid)$x$)
    )
    SELECT FROM required x JOIN pg_class t ON t.oid=x.rel
    WHERE t.relkind<>'r' OR NOT t.relrowsecurity OR NOT row_security_active(t.oid)
       OR 1<>(SELECT count(*) FROM pg_policy p WHERE p.polrelid=t.oid AND p.polcmd IN ('r','*')
               AND (0=ANY(p.polroles) OR current_user::regrole=ANY(p.polroles)))
       OR NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=t.oid AND p.polcmd='r'
           AND p.polpermissive AND p.polroles=ARRAY[current_user::regrole::oid]
           AND p.polname='direction_snapshot_read_v2' AND pg_get_expr(p.polqual,p.polrelid)=x.expr)
  ) THEN RETURN false; END IF;

  -- These settings narrow reads; they authenticate nothing. A caller's GUCs
  -- are overwritten before reading any application relation. No role membership.
  PERFORM set_config('strata.dx_owner',p_subject::text,true),set_config('strata.dx_account',p_account,true);
  DECLARE
    c record;
    actor uuid;
    prior record;
    pairing record;
    diagnostic jsonb;
    original_receipt text;
    generation bigint;
    preview_until timestamptz;
    scope jsonb;
  BEGIN
    SELECT id,owner_user_id,account_id,service_binding,configured_at,revoked_at,valid_until,execution_fingerprint,verification_fingerprint,financial_account_id,provider_connection_id
    INTO STRICT c FROM private.strata_direct_review_custody_v1
    WHERE id=p_custody AND owner_user_id=p_subject AND account_id=p_account
      AND service_binding=p_binding AND revoked_at IS NULL
      AND configured_at<=clock_timestamp() AND valid_until>clock_timestamp();
    -- Same read-only custody checks as the reviewed V1 preview. Do not call
    -- its existing definer, change its identity check, or accept a decision.
  SELECT u.id INTO STRICT actor FROM private.strata_runtime_auth_user_v1 u
    WHERE u.id=c.owner_user_id AND u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp());
  SELECT e.key_fingerprint AS execution, v.key_fingerprint AS verification,
         e.provider_connection_id AS ep, v.provider_connection_id AS vp, a.key_fingerprint AS commissioned,
         e.verified_at AS execution_verified, v.verified_at AS verification_verified
    INTO STRICT pairing FROM public.v13_production_account a
    JOIN private.kalshi_connection_credentials e
      ON e.owner_user_id=a.owner_user_id AND e.financial_account_id=a.kalshi_connection_id
     AND e.role='restricted_execution' AND e.revoked_at IS NULL AND e.verified_at<=clock_timestamp()
     AND e.verification_reason='credential_verified'
    JOIN private.kalshi_connection_credentials v
      ON v.owner_user_id=a.owner_user_id AND v.financial_account_id=a.kalshi_connection_id
     AND v.role='verification' AND v.revoked_at IS NULL AND v.verified_at<=clock_timestamp()
     AND v.verification_reason='credential_verified'
    WHERE a.id=c.account_id AND a.owner_user_id=c.owner_user_id AND a.commissioned
      AND a.kalshi_connection_id=c.financial_account_id AND a.subaccount=1 AND a.exchange_index=2;
  IF pairing.execution IS DISTINCT FROM c.execution_fingerprint
    OR pairing.commissioned IS DISTINCT FROM c.execution_fingerprint
    OR pairing.verification IS DISTINCT FROM c.verification_fingerprint
    OR pairing.ep IS DISTINCT FROM c.provider_connection_id OR pairing.vp IS DISTINCT FROM c.provider_connection_id
    OR c.account_id<>'strata-account-'||left(encode(sha256(convert_to(
      'strata:v13:'||c.provider_connection_id::text||':1:2','UTF8')),'hex'),24)
    THEN RETURN false; END IF;
  -- Recompute the V1 digest in the producer's field order, independently
  -- of the service. A document or digest pasted into a request has no role.
  diagnostic:=c.service_binding->'diagnostic';
  original_receipt:=format(
    '{"kind":"DIRECT_SCOPE_REVIEW_ONLY_V1","executionAuthority":"NONE","accountId":%s,"subaccount":1,"exchangeIndex":2,"executionFingerprint":%s,"verificationFingerprint":%s,"observedAtMs":%s,"ok":true,"balanceResponseDigest":%s,"keyMetadataDigest":%s}',
    to_json(c.account_id),to_json(pairing.execution),to_json(pairing.verification),
    (diagnostic->>'observedAtMs')::bigint,to_json(diagnostic->>'balanceResponseDigest'),to_json(diagnostic->>'keyMetadataDigest'));
  IF (encode(sha256(convert_to(original_receipt,'UTF8')),'hex')=diagnostic->>'receiptDigest'
    AND diagnostic->>'keyMetadataDigest' ~ '^[a-f0-9]{64}$'
    AND diagnostic->>'balanceResponseDigest' ~ '^[a-f0-9]{64}$'
    AND (diagnostic->>'observedAtMs')::bigint BETWEEN 1 AND floor(extract(epoch FROM c.configured_at)*1000))
    IS NOT TRUE THEN RETURN false; END IF;
  SELECT scope_generation,state,owner_user_id,revoked_at,review_record_digest INTO prior FROM private.strata_direct_rounding_authority
    WHERE account_id=c.account_id ORDER BY scope_generation DESC LIMIT 1;
  generation:=coalesce(prior.scope_generation,0)+1;
  IF generation NOT BETWEEN 1 AND 9007199254740991
    OR (prior.scope_generation IS NOT NULL AND (
      prior.owner_user_id<>c.owner_user_id OR prior.state NOT IN ('APPROVED','REVOKED')
      OR (prior.state='APPROVED')<>(prior.revoked_at IS NULL) OR prior.review_record_digest IS NULL
      OR prior.review_record_digest !~ '^[a-f0-9]{64}$'))
    THEN RETURN false; END IF;

  -- The server, never a submitted timestamp, determines the preview window.
  -- A boundary crossing forces another preview and an explicit decision.
  preview_until:=least(c.valid_until,date_bin(interval '2 minutes',clock_timestamp(),
    '2000-01-01 00:00:00+00'::timestamptz)+interval '2 minutes');
  scope:=jsonb_build_object(
    'kind','DIRECT_ACCOUNT_OWNER_PREVIEW_V1','custodyId',c.id,
    'previewUntilMs',floor(extract(epoch FROM preview_until)*1000),
    'configuredAt',extract(epoch FROM c.configured_at),
    'executionVerifiedAt',extract(epoch FROM pairing.execution_verified),
    'verificationVerifiedAt',extract(epoch FROM pairing.verification_verified),
    'serviceBinding',c.service_binding,'owner',actor,'accountId',c.account_id,
    'subaccount',1,'exchangeIndex',2,'connection',c.financial_account_id,'provider',c.provider_connection_id,
    'executionFingerprint',pairing.execution,'verificationFingerprint',pairing.verification,
    'previousGeneration',coalesce(prior.scope_generation,0),'previousState',coalesce(prior.state,'NONE'),
    'previousDigest',prior.review_record_digest,'evidenceValidUntilMs',floor(extract(epoch FROM c.valid_until)*1000));

    v:=jsonb_build_object('evidence',scope,'ms',floor(extract(epoch FROM clock_timestamp())*1000));
  END;
  e:=v->'evidence';
  IF (e->>'kind'='DIRECT_ACCOUNT_OWNER_PREVIEW_V1' AND e->'serviceBinding'=p_binding
      AND e->>'owner'=p_subject::text AND e->>'accountId'=p_account
      AND e->>'custodyId'=p_custody::text AND e->>'executionFingerprint'<>e->>'verificationFingerprint'
      AND e->>'executionFingerprint' ~ '^[a-f0-9]{64}$' AND e->>'verificationFingerprint' ~ '^[a-f0-9]{64}$'
      AND e->>'subaccount'='1' AND e->>'exchangeIndex'='2'
      AND (v->>'ms')::bigint < (e->>'previewUntilMs')::bigint
      AND (v->>'ms')::bigint < (e->>'evidenceValidUntilMs')::bigint) IS NOT TRUE THEN RETURN false; END IF;
  cutoff:=least((e->>'previewUntilMs')::bigint,(e->>'evidenceValidUntilMs')::bigint,(v->>'ms')::bigint+5000);
WITH latest AS MATERIALIZED (
  SELECT c.execution_account_id,c.owner_user_id,c.mode,c.direction_revision,c.review_id,
         c.evidence_digest,c.execution_authority,c.confirmed_at
    FROM private.strata_champion_direction_choice c
   WHERE c.execution_account_id=p_account
   ORDER BY c.direction_revision DESC LIMIT 1
)
SELECT jsonb_build_object(
  'kind','STOPPED_CHAMPION_DIRECTION_INPUT_V1','executionAuthority','NONE',
  'owner',a.owner_user_id,'account',a.id,'release',p_binding->>'issuerRevision','epoch',a.owner_control_epoch::text,
  'credential',a.key_fingerprint,'selectionRevision',r.scoped_review#>'{preview,terms,selectionRevision}',
  'policyId',p.id,'predecessor',p.policy_hash,'classDecision',cr.decision,
  'stakeRevision',s.revision,'allInCents',s.configured_stake_cents,
  'mode','CHAMPION_'||c.mode||'_OWNER_V1','directionRevision',c.direction_revision,
  'reviewId',c.review_id,'confirmation',c.evidence_digest
), jsonb_build_object(
  'heldRelease',cr.release_sha,'owner',a.owner_user_id,
  'released',w0.state='released' AND NOT w0.arm_requested AND NOT w0.account_kill,
  'flat',EXISTS(SELECT FROM private.strata_maintenance_flat_v1 z WHERE z.account_id=a.id),
  'reviewRevoked',live.decision IS DISTINCT FROM cr.decision,
  'activeRun',EXISTS(SELECT FROM private.strata_owner_arm_attempt t WHERE t.execution_account_id=a.id
    AND (t.control_epoch>a.owner_control_epoch OR (t.control_epoch=a.owner_control_epoch
         AND t.state IN ('PREPARING','READY','STARTING','STARTED')))),
  'validBefore',least(cutoff,floor(extract(epoch FROM r.expires_at)*1000)::bigint))
 INTO STRICT terms, conditions
FROM latest c
JOIN private.strata_champion_direction_review r
  USING (execution_account_id,owner_user_id,mode,direction_revision,review_id)
JOIN public.v13_production_account a
  ON a.id=c.execution_account_id AND a.owner_user_id=c.owner_user_id
 AND a.subaccount=1 AND a.exchange_index=2 AND a.commissioned AND a.blocked_reason IS NULL
 AND a.key_fingerprint=(e->>'executionFingerprint') AND a.owner_control_epoch>0
JOIN private.kalshi_account_worker_lease w0 ON w0.execution_account_id=a.id
  AND w0.owner_user_id=p_subject AND w0.credential_fingerprint=a.key_fingerprint
JOIN public.v13_live_money_policy p
  ON p.id=a.policy_id AND p.execution_account_id=a.id AND p.state='APPROVED'
 AND p.approved_by=a.owner_user_id::text AND p.created_by=p.approved_by
 AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
 AND p.strategy_parameter_hash='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
 AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
 AND p.max_open_positions=1 AND p.require_full_depth AND p.entry_time_in_force='IOC'
 AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000
JOIN public.strata_configured_stake s
  ON s.execution_account_id=a.id AND s.risk_preset_id='strata-cash-all-in-no-loss-v1'
 AND s.risk_preset_revision=1 AND s.configured_stake_cents BETWEEN 500 AND 2500000 AND s.revision>=2
 AND s.configured_stake_cents=s.risk_capital_cents AND p.max_entry_stake_cents=s.configured_stake_cents
 AND p.max_entry_all_in_cents=s.configured_stake_cents AND p.capital_limit_cents=s.configured_stake_cents
 AND p.max_daily_loss_cents=s.configured_stake_cents AND p.max_total_loss_cents=s.configured_stake_cents
JOIN private.strata_class_review_v2 cr
  ON cr.owner_id=a.owner_user_id AND cr.account_id=a.id AND cr.policy_id=p.id
 AND cr.release_sha ~ '^[0-9a-f]{40}$' AND cr.release_sha<>(p_binding->>'issuerRevision') AND cr.policy_hash=p.policy_hash AND cr.confirmed_at=p.approved_at
 AND cr.predecessor=p.supersedes_policy_id AND cr.policy_id='class-v2-'||cr.release_sha||'-'||cr.decision
 AND cr.decision=encode(sha256(convert_to(cr.evidence::text,'UTF8')),'hex')
 AND cr.evidence @> jsonb_build_object('account',a.id,'owner',a.owner_user_id,'sha',cr.release_sha,
   'execution',a.key_fingerprint,'aal','aal2','action','approve',
   'hold','HOLD_TO_SETTLEMENT_V1','stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
   'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
   'entryCents',s.configured_stake_cents,'allInCents',s.configured_stake_cents,
   'capitalCents',s.configured_stake_cents,'stakeRevision',s.revision)
JOIN private.strata_current_class_v2 live ON live.policy_id=p.id AND live.decision=cr.decision
JOIN private.strata_direct_review_custody_v1 origin
  ON origin.id::text=cr.evidence->>'custody' AND origin.account_id=a.id AND origin.owner_user_id=a.owner_user_id
 AND origin.service_binding->>'issuerRevision'=cr.release_sha
 AND origin.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
 AND origin.service_binding->>'issuerSourceDigest'=cr.evidence->>'source'
 AND origin.configured_at<=cr.confirmed_at AND cr.confirmed_at<origin.valid_until
 AND origin.valid_until<=origin.revoked_at
JOIN private.strata_direct_review_custody_v1 k
  ON k.id=p_custody AND k.id<>origin.id AND k.account_id=a.id AND k.owner_user_id=a.owner_user_id
 AND k.service_binding=p_binding AND k.revoked_at IS NULL
 AND k.service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
 AND k.configured_at < k.valid_until AND origin.configured_at < origin.valid_until
 AND k.configured_at=origin.revoked_at AND k.configured_at<=r.created_at AND k.valid_until>clock_timestamp()
 AND k.execution_fingerprint=a.key_fingerprint AND k.verification_fingerprint=e->>'verificationFingerprint'
 AND k.financial_account_id=origin.financial_account_id AND k.provider_connection_id=origin.provider_connection_id
 AND k.execution_fingerprint=origin.execution_fingerprint AND k.verification_fingerprint=origin.verification_fingerprint
 AND k.service_binding-ARRAY['issuerRevision','issuerSourceDigest']=
     origin.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
 AND NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1 extra
     WHERE extra.account_id=a.id AND extra.id NOT IN (origin.id,k.id)
       AND (extra.revoked_at IS NULL OR extra.revoked_at>origin.configured_at OR extra.configured_at>=origin.configured_at))
WHERE c.owner_user_id=p_subject AND c.execution_authority IS FALSE
  AND r.expires_at=to_timestamp(p_review_end::double precision/1000)
  AND (r.scoped_review->>'reviewedAt')::bigint=p_review_start
  AND c.confirmed_at>=to_timestamp(p_observed::double precision/1000)
  AND c.confirmed_at<to_timestamp(least(p_observed+5000,p_session_end,p_review_end)::double precision/1000) AND c.confirmed_at>=r.created_at AND c.confirmed_at<r.expires_at
  AND c.confirmed_at<=clock_timestamp() AND r.scoped_review @> jsonb_build_object(
    'executionAuthority','NONE','binding',c.review_id,
    'preview',jsonb_build_object('executionAuthority','NONE','terms',jsonb_build_object(
    'next','CHAMPION_'||c.mode||'_OWNER_V1','revision',c.direction_revision,
    'selectedOn',p_binding->>'issuerRevision','classDecision',cr.decision,'predecessor',p.policy_hash,
    'parameterHash',p.strategy_parameter_hash,'stakeCents',s.configured_stake_cents,
    'stakeRevision',s.revision,'allInCents',s.configured_stake_cents,'capitalCents',s.configured_stake_cents,
    'scoutTicks',5200,'confirmTicks',5300,'hold','HOLD_TO_SETTLEMENT_V1',
    'mapping',CASE c.mode WHEN 'ORIGINAL' THEN 'UP → YES, DOWN → NO'
                        WHEN 'REVERSED' THEN 'UP → NO, DOWN → YES' END)))
  AND c.review_id=p_review AND r.session_digest=p_session
  AND clock_timestamp()<r.expires_at
  AND c.confirmed_at >= to_timestamp((e->>'configuredAt')::double precision)
  AND (a.execution_enabled AND NOT a.kill_switch OR NOT a.execution_enabled AND a.kill_switch)
  AND a.cash_precision_verified AND a.reserved_micros=0 AND a.cash_micros>=s.configured_stake_cents::bigint*10000
  AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
    'accountId',a.id,'policyId',a.policy_id,'policyHash',p.policy_hash)
  AND cr.evidence @> jsonb_build_object('custody',origin.id,'source',origin.service_binding->>'issuerSourceDigest',
    'verification',e->>'verificationFingerprint','confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',
    'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
    'feeVersion',p.fee_policy_version,'formula',p.fee_formula_version,
    'quoteMs',p.max_quote_age_ms,'feeMs',p.max_fee_evidence_age_ms,'scoutMicros',520000,'confirmMicros',530000,
    'brtiMs',3000,'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL)
  AND p.fee_policy_version='owner_attested_historical_terms_v1'
  AND p.fee_source_url='strata-durable-owner-fee://'||(cr.evidence->>'successorModel')
  AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority d WHERE d.account_id=a.id
    AND d.state='APPROVED' AND d.revoked_at IS NULL AND
    (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))
  AND CASE WHEN r.scoped_review#>>'{preview,terms,selectionRevision}'='0' THEN
    NOT EXISTS(SELECT FROM private.strata_owner_bot_selection b WHERE b.execution_account_id=a.id)
  ELSE (SELECT count(*)=1 AND bool_and((b.owner_user_id=p_subject AND b.bot_id=p.strategy_parameter_set_id
    AND b.policy_hash=p.policy_hash AND b.release_sha=(p_binding->>'issuerRevision') AND b.bot_fingerprint=p.strategy_parameter_hash
    AND b.revision::text=r.scoped_review#>>'{preview,terms,selectionRevision}') IS TRUE)
    FROM private.strata_owner_bot_selection b WHERE b.execution_account_id=a.id) END;
  IF (conditions @> '{"released":true,"flat":true,"reviewRevoked":false,"activeRun":false}'::jsonb
      AND floor(extract(epoch FROM clock_timestamp())*1000)<(conditions->>'validBefore')::bigint) IS NOT TRUE THEN RETURN false; END IF;

  now_ms:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  RETURN (terms=p_expected AND now_ms>=p_observed AND now_ms<least(cutoff,p_observed+5000,p_session_end,p_review_end)) IS TRUE;
EXCEPTION WHEN no_data_found OR too_many_rows OR insufficient_privilege THEN RETURN false;
END
$check$;
-- No inherited execute defaults, no grant option. Scope both names to this new comparison only.
REVOKE ALL ON FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) FROM PUBLIC;
DO $acl$
DECLARE grantee_name name;
BEGIN
 FOR grantee_name IN SELECT DISTINCT r.rolname FROM pg_proc f CROSS JOIN LATERAL aclexplode(f.proacl) a
    JOIN pg_roles r ON r.oid=a.grantee WHERE f.oid='private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure AND a.grantee<>f.proowner
 LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) FROM %I',grantee_name);
 END LOOP;
END $acl$;
GRANT EXECUTE ON FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) TO strata_direction_probe;
-- Only the new disabled role can own the function. Transfer and remove temporary
-- creation rights before commit. No other login obtains SET or INHERIT.
GRANT CREATE ON SCHEMA private TO strata_direction_snapshot;
GRANT strata_direction_snapshot TO postgres WITH SET TRUE, INHERIT FALSE GRANTED BY postgres;
ALTER FUNCTION private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint) OWNER TO strata_direction_snapshot;
REVOKE strata_direction_snapshot FROM postgres GRANTED BY postgres;
REVOKE CREATE ON SCHEMA private FROM strata_direction_snapshot;
DO $check$
BEGIN
 IF (NOT EXISTS (SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released'
      OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)
   AND (SELECT count(*)=2 AND bool_and(NOT (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls
      OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
   AND r.rolconfig IS NULL AND NOT has_schema_privilege(r.oid,'private','CREATE')
   AND (SELECT count(*)=1 AND bool_and(m.member='postgres'::regrole AND m.roleid=r.oid AND m.grantor=10
       AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option)
     FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid)
   AND NOT pg_has_role('postgres'::regrole,r.oid,'SET,USAGE'))
   FROM pg_roles r WHERE r.rolname IN ('strata_direction_probe','strata_direction_snapshot'))
   AND EXISTS(SELECT FROM pg_proc f WHERE f.oid='private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure
    AND f.proowner='strata_direction_snapshot'::regrole AND f.prosecdef AND f.provolatile='s' AND f.proisstrict
    AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='1fbcd2f327fd09707345e8d1e056d249ad927390a8c414db96b587b2ed089a73'
    AND has_function_privilege('strata_direction_probe',f.oid,'EXECUTE')
    AND NOT EXISTS (SELECT FROM aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
       WHERE a.grantee<>f.proowner AND (a.grantee<>'strata_direction_probe'::regrole OR a.is_grantable)))
 ) IS NOT TRUE THEN RAISE EXCEPTION 'disabled_comparison_acl_mismatch'; END IF;
END $check$;
DO $read_only$
BEGIN
 IF EXISTS(SELECT FROM pg_roles r,pg_namespace n
     WHERE r.rolname IN ('strata_direction_snapshot','strata_direction_probe')
      AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'
      AND (r.oid=n.nspowner OR has_schema_privilege(r.oid,n.oid,'CREATE')))
 OR EXISTS(SELECT FROM pg_roles r,pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE r.rolname IN ('strata_direction_snapshot','strata_direction_probe')
      AND n.nspname IN ('private','public','auth') AND c.relkind IN ('r','p','m','v','f')
      AND (c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES')
         OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
         OR (r.rolname='strata_direction_probe' AND has_any_column_privilege(r.oid,c.oid,'SELECT'))))
 OR EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN pg_roles r
     WHERE r.rolname IN ('strata_direction_snapshot','strata_direction_probe')
       AND n.nspname IN ('private','public','auth') AND p.prosecdef
       AND p.oid<>'private.strata_direction_probe_v2(uuid,jsonb,uuid,text,text,text,jsonb,text,bigint,bigint,bigint,bigint)'::regprocedure
       AND has_function_privilege(r.oid,p.oid,'EXECUTE'))
 THEN RAISE EXCEPTION 'direction_unexpected_access'; END IF;
END $read_only$;
DO $stopped$
BEGIN
  IF NOT EXISTS(SELECT FROM public.v13_production_account)
     OR EXISTS(SELECT FROM public.v13_production_account a
        WHERE a.owner_control_epoch IS NULL OR a.blocked_reason IS NOT NULL OR a.reserved_micros IS DISTINCT FROM 0
         OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
         OR NOT ((a.execution_enabled IS FALSE AND a.kill_switch IS TRUE)
              OR (a.execution_enabled IS TRUE AND a.kill_switch IS FALSE AND a.commissioned IS TRUE
               AND a.cash_precision_verified IS TRUE AND a.owner_control_epoch>0
               AND 1=(SELECT count(*) FROM private.kalshi_account_worker_lease w
                 WHERE w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
                  AND w.released_at IS NOT NULL AND w.fencing_token>0
                  AND w.financial_account_id=a.kalshi_connection_id AND w.credential_fingerprint=a.key_fingerprint)))
         OR EXISTS(SELECT FROM private.strata_owner_arm_attempt t WHERE t.execution_account_id=a.id
              AND (t.control_epoch IS NULL OR t.control_epoch>a.owner_control_epoch
                OR (t.control_epoch=a.owner_control_epoch AND (t.state IS NULL OR t.state IN ('PREPARING','READY','STARTING','STARTED'))))))
     OR EXISTS(SELECT FROM private.kalshi_account_worker_lease w WHERE w.state IS DISTINCT FROM 'released'
        OR w.arm_requested IS DISTINCT FROM false OR w.account_kill IS DISTINCT FROM false
        OR NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id))
  THEN RAISE EXCEPTION 'direction_stopped_flat_required'; END IF;
END $stopped$;
COMMIT;
