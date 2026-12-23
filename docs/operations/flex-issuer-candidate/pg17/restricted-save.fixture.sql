-- TEST-ONLY detached SAVE inspection for a clean disposable cluster. No live migration.
-- This fixture authorizes no run. Do not install in any service.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $$ BEGIN
 IF session_user<>'fixture_setup' OR current_user<>session_user OR current_database()<>'postgres'
   OR current_setting('listen_addresses')<>'' OR inet_server_addr() IS NOT NULL
   OR inet_client_addr() IS NOT NULL OR current_setting('server_version_num')::int/10000<>17
   OR current_setting('unix_socket_directories') !~ '^/private/tmp/flex611\.[a-zA-Z0-9]{8}$'
   OR to_regnamespace('fixture_guard') IS NOT NULL OR
      (SELECT count(*) FROM public.v13_production_account)<>1 OR
      NOT EXISTS(SELECT FROM public.v13_production_account WHERE id='strata-account-'||repeat('1',24)
       AND owner_user_id='11111111-1111-4111-8111-111111111111' AND NOT execution_enabled)
 THEN RAISE EXCEPTION 'disposable_required'; END IF;
END $$;
CREATE SCHEMA fixture_guard;
REVOKE ALL ON SCHEMA fixture_guard,private,public FROM PUBLIC;
CREATE ROLE fixture_api LOGIN NOINHERIT;
CREATE ROLE fixture_direct LOGIN NOINHERIT;
CREATE ROLE fixture_stager NOLOGIN NOINHERIT;
CREATE ROLE fixture_attestor NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA fixture_guard TO fixture_api,fixture_direct,fixture_stager,fixture_attestor;
GRANT USAGE ON SCHEMA private,public TO fixture_api,fixture_stager,fixture_attestor;
-- Fixture emulates ordinary API rights needed by amendOwnedStakePolicy only.
GRANT SELECT ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation,public.v13_production_position,
 public.v13_production_intent,private.kalshi_account_worker_lease,private.strata_owner_sha_approvals TO fixture_api;
GRANT INSERT ON public.v13_live_money_policy,public.strata_configured_stake,public.v13_production_observation TO fixture_api;
GRANT UPDATE (policy_id,commissioning_digest,revision) ON public.v13_production_account TO fixture_api;
GRANT UPDATE (configured_stake_cents,revision,updated_at,risk_preset_id,risk_preset_revision,risk_capital_cents)
 ON public.strata_configured_stake TO fixture_api;
GRANT UPDATE (state) ON public.v13_live_money_policy TO fixture_api;
GRANT UPDATE (revoked_at) ON private.strata_owner_sha_approvals TO fixture_api;
GRANT UPDATE (heartbeat_at) ON private.kalshi_account_worker_lease TO fixture_api;

GRANT SELECT ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation,private.kalshi_account_worker_lease,
 private.strata_direct_review_custody_v1,private.strata_owner_saved_terms_v1 TO fixture_stager,fixture_attestor;
-- FOR SHARE requires UPDATE on one column. RLS bars any update.
ALTER TABLE private.strata_direct_review_custody_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.strata_direct_review_custody_v1 FORCE ROW LEVEL SECURITY;
CREATE POLICY read_custody ON private.strata_direct_review_custody_v1 FOR SELECT
 TO fixture_stager,fixture_attestor USING (true);
CREATE POLICY lock_custody ON private.strata_direct_review_custody_v1 FOR UPDATE
 TO fixture_stager,fixture_attestor USING (true) WITH CHECK (false);
GRANT UPDATE (id) ON private.strata_direct_review_custody_v1 TO fixture_stager,fixture_attestor;
GRANT UPDATE (id) ON public.v13_production_account,public.strata_configured_stake,
 public.v13_live_money_policy,public.v13_production_observation TO fixture_attestor;
GRANT UPDATE (execution_account_id) ON private.kalshi_account_worker_lease TO fixture_attestor;
GRANT INSERT ON private.strata_owner_saved_terms_v1 TO fixture_stager;
CREATE POLICY read_save ON private.strata_owner_saved_terms_v1 FOR SELECT TO fixture_stager,fixture_attestor USING (true);
CREATE POLICY insert_save ON private.strata_owner_saved_terms_v1 FOR INSERT TO fixture_stager
 WITH CHECK (execution_authority IS FALSE AND save_xid=pg_current_xact_id());
CREATE TABLE fixture_guard.attested (
 nonce uuid PRIMARY KEY REFERENCES private.strata_owner_saved_terms_v1(nonce),
 save_xid xid8 NOT NULL, attested_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
 preview_digest text NOT NULL UNIQUE CHECK (preview_digest ~ '^[0-9a-f]{64}$'),
 checked_at timestamptz NOT NULL, valid_before timestamptz NOT NULL,
 execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE),
 CHECK(save_xid<>attested_xid AND isfinite(checked_at) AND isfinite(valid_before) AND checked_at<valid_before)
);
ALTER TABLE fixture_guard.attested ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixture_guard.attested FORCE ROW LEVEL SECURITY;
CREATE POLICY read_proof ON fixture_guard.attested FOR SELECT TO fixture_attestor USING(true);
CREATE POLICY insert_proof ON fixture_guard.attested FOR INSERT TO fixture_attestor
 WITH CHECK(execution_authority IS FALSE AND attested_xid=pg_current_xact_id());
GRANT SELECT,INSERT ON fixture_guard.attested TO fixture_attestor;
CREATE TRIGGER no_edit BEFORE UPDATE OR DELETE OR TRUNCATE ON fixture_guard.attested FOR EACH STATEMENT
 EXECUTE FUNCTION private.strata_refuse_saved_terms_edit_v1();

-- This function is exclusively an observation of the original in-flight SAVE.
-- API-provided subjects/session values are untrusted until independent review.
CREATE FUNCTION fixture_guard.capture(text,uuid,integer,bigint,text,text,text,text,text,text,text,text,text,text,bigint,jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $capture$
DECLARE observed jsonb;
BEGIN
 IF session_user<>'fixture_api' OR current_user<>'fixture_stager' OR current_database()<>'postgres'
  OR current_setting('transaction_isolation')<>'serializable' OR current_setting('listen_addresses')<>''
  OR current_setting('session_replication_role')<>'origin' OR inet_client_addr() IS NOT NULL
  OR $10 IS DISTINCT FROM repeat('a',40) OR $11 IS DISTINCT FROM 'https://synthetic.invalid/auth/v1'
  OR $12 IS DISTINCT FROM repeat('b',40) OR $13 IS DISTINCT FROM repeat('c',64)
  OR $14 IS NULL OR $14 !~ '^[a-f0-9]{64}$' OR $15 IS NULL OR $15<=extract(epoch from clock_timestamp())*1000
 THEN RETURN NULL; END IF;
WITH locked AS MATERIALIZED (
        SELECT a.owner_user_id, a.id, a.owner_control_epoch, p.id policy_id, p.policy_hash,
          to_jsonb(p) AS locked_policy,
          a.fee_artifact_digest, a.key_fingerprint, s.configured_stake_cents, s.revision,
          s.risk_preset_id, s.risk_preset_revision, s.risk_capital_cents,
          w.financial_account_id, w.provider_connection_id, w.fencing_token,
          c.id custody_id, c.service_binding->>'issuerRevision' sha,
          c.service_binding->>'issuerSourceDigest' issuer_source,
          c.configured_at, c.valid_until, v.id::text audit_id, v.digest audit_digest
        FROM public.v13_production_account a
        JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
        JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
        JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
          AND w.owner_user_id=a.owner_user_id AND w.financial_account_id=a.kalshi_connection_id
          AND w.credential_fingerprint=a.key_fingerprint
        JOIN private.strata_direct_review_custody_v1 c ON c.account_id=a.id
          AND c.owner_user_id=a.owner_user_id AND c.financial_account_id=w.financial_account_id
          AND c.provider_connection_id=w.provider_connection_id AND c.execution_fingerprint=a.key_fingerprint
        JOIN public.v13_production_observation v ON v.account_id=a.id AND v.xmin=s.xmin
          AND v.kind='OWNER_STAKE_RELEASE_INVALIDATED' AND v.id::text=$8 AND v.digest=$9 AND v.payload=$16::jsonb
        WHERE current_setting('transaction_isolation')='serializable'
          AND current_setting('session_replication_role')='origin'
          AND a.id=$1 AND a.owner_user_id=$2::uuid AND a.subaccount=1 AND a.exchange_index=2
          AND a.commissioned AND a.cash_precision_verified AND a.blocked_reason IS NULL
          AND NOT a.kill_switch AND NOT a.execution_enabled AND a.reserved_micros=0
          AND a.cash_micros>=s.configured_stake_cents::bigint*10000
          AND s.xmin=pg_current_xact_id()::xid AND s.configured_stake_cents=$3::int
          AND s.risk_capital_cents=s.configured_stake_cents AND s.revision=$4::bigint
          AND s.risk_preset_id=$5 AND s.risk_preset_revision=1
          AND $16->>'accountId'=$1 AND $16->>'ownerId'=$2::text AND $16->>'policyId'=$6 AND $16->'stakeCents'=to_jsonb($3)
          AND p.id=$6 AND p.policy_hash=$7 AND p.state='APPROVED'
          AND p.created_by=a.owner_user_id::text AND p.approved_by=a.owner_user_id::text
          AND p.max_entry_stake_cents=s.configured_stake_cents
          AND p.max_entry_all_in_cents=s.configured_stake_cents
          AND p.capital_limit_cents=s.risk_capital_cents AND p.entry_time_in_force='IOC'
          AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
          AND c.service_binding->>'mode'='OWNER_ONLY' AND c.service_binding->>'issuerRevision'=$10
          AND c.service_binding->>'authIssuer'=$11 AND c.revoked_at IS NULL
          AND isfinite(c.configured_at) AND isfinite(c.valid_until)
        FOR SHARE OF c
      )
      INSERT INTO private.strata_owner_saved_terms_v1 (
        owner_user_id, execution_account_id, control_epoch, policy_id, policy_hash,
        fee_artifact_digest, signer_fingerprint, stake_cents, configured_stake_revision,
        risk_preset_id, risk_preset_revision, risk_capital_cents, financial_account_id,
        provider_connection_id, lease_token, custody_id, release_sha, issuer_source_digest,
        release_tree, backend_source_digest, owner_session_digest, audit_id, audit_digest, valid_before
      )
      SELECT owner_user_id, id, owner_control_epoch, policy_id, policy_hash, fee_artifact_digest,
        key_fingerprint, configured_stake_cents, revision, risk_preset_id, risk_preset_revision,
        risk_capital_cents, financial_account_id, provider_connection_id, fencing_token, custody_id,
        sha, issuer_source, $12, $13, $14, audit_id, audit_digest,
        least(valid_until,to_timestamp($15::bigint/1000.0))
      FROM locked WHERE (SELECT count(*) FROM locked)=1 AND configured_at<=clock_timestamp()
        AND clock_timestamp()<least(valid_until,to_timestamp($15::bigint/1000.0))

 RETURNING jsonb_build_object('nonce',nonce,'execution_authority',execution_authority,
  'matched',save_xid=pg_current_xact_id() AND valid_before>clock_timestamp()
   AND execution_account_id=$1 AND owner_user_id=$2 AND stake_cents=$3 AND policy_id=$6
   AND policy_hash=$7 AND audit_id=$8 AND audit_digest=$9 AND configured_stake_revision=$4
   AND release_sha=$10 AND owner_session_digest=$14) INTO STRICT observed;
 IF observed->>'matched' IS DISTINCT FROM 'true' OR observed->>'execution_authority' IS DISTINCT FROM 'false'
 THEN RAISE EXCEPTION 'capture_mismatch'; END IF;
 RETURN observed;
END $capture$;
ALTER FUNCTION fixture_guard.capture OWNER TO fixture_stager;
REVOKE ALL ON FUNCTION fixture_guard.capture FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fixture_guard.capture TO fixture_api;

-- Only the independent, non-owner-of-any-table service can examine the sealed SAVE.
-- Resolve by account and exact revision. No "latest", no caller-selected policy or slot.
CREATE FUNCTION fixture_guard.review(p_owner uuid,p_account text,p_revision bigint,p_session text,p_end_ms bigint,
 p_custody uuid,p_sha text,p_tree text,p_backend text,p_binding jsonb,p_confirm text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $review$
DECLARE x record; receipt record; checked timestamptz; expires timestamptz;
BEGIN
 IF session_user<>'fixture_direct' OR current_user<>'fixture_attestor' OR current_database()<>'postgres'
  OR current_setting('transaction_isolation')<>'serializable' OR current_setting('listen_addresses')<>''
  OR current_setting('session_replication_role')<>'origin' OR inet_client_addr() IS NOT NULL
  OR p_session IS NULL OR p_session !~ '^[0-9a-f]{64}$' OR p_end_ms IS NULL
  OR p_end_ms<=extract(epoch FROM clock_timestamp())*1000 OR p_end_ms>253402300799999
  OR p_sha IS DISTINCT FROM repeat('a',40) OR p_tree IS DISTINCT FROM repeat('b',40)
  OR p_backend IS DISTINCT FROM repeat('c',64) OR p_binding->>'issuerRevision' IS DISTINCT FROM p_sha
  OR p_binding->>'mode' IS DISTINCT FROM 'OWNER_ONLY'
  OR p_binding->>'authIssuer' IS DISTINCT FROM 'https://synthetic.invalid/auth/v1'
 THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.v13_production_account a
 WHERE a.id=p_account AND a.owner_user_id=p_owner AND a.subaccount=1 AND a.exchange_index=2
  AND a.commissioned AND a.cash_precision_verified AND a.blocked_reason IS NULL
  AND NOT a.kill_switch AND NOT a.execution_enabled AND a.reserved_micros=0 FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT st.nonce,st.save_xid,st.saved_at,st.valid_before,c.valid_until,
   st.stake_cents,st.policy_hash,to_jsonb(p) policy,v.payload audit,v.digest audit_digest,
   encode(sha256(convert_to(jsonb_build_array('INERT_SAVED_TERMS_V1',to_jsonb(st),
    st.save_xid::text,p_end_ms,to_jsonb(p),v.payload,v.digest,c.service_binding,c.valid_until,w.fencing_token)::text,
    'UTF8')),'hex') preview
 INTO STRICT x
 FROM private.strata_owner_saved_terms_v1 st
 JOIN public.v13_production_account a ON a.id=st.execution_account_id AND a.owner_user_id=st.owner_user_id
 JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
 JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
 JOIN public.v13_production_observation v ON v.account_id=a.id AND v.id=st.audit_id
 JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
 JOIN private.strata_direct_review_custody_v1 c ON c.id=st.custody_id AND c.account_id=a.id
 WHERE st.owner_user_id=p_owner AND st.execution_account_id=p_account AND st.owner_session_digest=p_session
   AND st.execution_authority IS FALSE AND st.configured_stake_revision=p_revision
   AND st.release_sha=p_sha AND st.release_tree=p_tree AND st.backend_source_digest=p_backend
   AND st.control_epoch=a.owner_control_epoch AND st.signer_fingerprint=a.key_fingerprint
   AND st.fee_artifact_digest=a.fee_artifact_digest AND st.stake_cents=s.configured_stake_cents
   AND a.cash_micros>=st.stake_cents::bigint*10000
   AND s.risk_preset_id=st.risk_preset_id AND s.risk_preset_revision=st.risk_preset_revision
   AND s.risk_capital_cents=st.risk_capital_cents AND s.revision=st.configured_stake_revision
   AND s.xmin=st.save_xid::xid AND st.xmin=s.xmin AND v.xmin=s.xmin
   AND st.save_xid<>pg_current_xact_id() AND v.kind='OWNER_STAKE_RELEASE_INVALIDATED'
   AND v.digest=st.audit_digest AND v.payload->>'ownerId'=p_owner::text
   AND v.payload->>'accountId'=a.id AND v.payload->>'policyId'=p.id
   AND v.payload->'stakeCents'=to_jsonb(st.stake_cents)
   AND p.id=st.policy_id AND p.policy_hash=st.policy_hash AND p.state='APPROVED'
   AND p.created_by=p_owner::text AND p.approved_by=p_owner::text
   AND p.max_entry_stake_cents=st.stake_cents AND p.max_entry_all_in_cents=st.stake_cents
   AND p.capital_limit_cents=st.stake_cents AND p.require_full_depth AND p.entry_time_in_force='IOC'
   AND p.max_open_positions=1
   AND w.fencing_token=st.lease_token AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
   AND w.credential_fingerprint=a.key_fingerprint AND w.provider_connection_id=st.provider_connection_id
   AND w.financial_account_id=st.financial_account_id AND w.financial_account_id=a.kalshi_connection_id
   AND c.id=p_custody AND c.owner_user_id=p_owner AND c.financial_account_id=st.financial_account_id
   AND c.provider_connection_id=st.provider_connection_id AND c.execution_fingerprint=st.signer_fingerprint
   AND c.revoked_at IS NULL AND c.service_binding=p_binding
   AND c.service_binding->>'issuerSourceDigest'=st.issuer_source_digest
   AND isfinite(c.configured_at) AND c.configured_at<=st.saved_at AND isfinite(c.valid_until)
   AND NOT EXISTS (SELECT FROM fixture_guard.attested previous WHERE previous.nonce=st.nonce)
 FOR SHARE OF s,p,v,w,c;
 checked:=clock_timestamp();
 expires:=least(x.valid_before,x.valid_until,to_timestamp(p_end_ms/1000.0));
 IF checked<x.saved_at OR checked>=expires OR x.preview IS NULL THEN RETURN NULL; END IF;
 IF p_confirm IS NOT NULL THEN
  IF p_confirm IS DISTINCT FROM x.preview THEN RETURN NULL; END IF;
  INSERT INTO fixture_guard.attested(nonce,save_xid,preview_digest,checked_at,valid_before)
   VALUES (x.nonce,x.save_xid,p_confirm,checked,expires)
   RETURNING * INTO STRICT receipt;
  IF receipt.execution_authority IS DISTINCT FROM false OR receipt.preview_digest<>x.preview OR
     receipt.nonce<>x.nonce OR receipt.save_xid<>x.save_xid OR clock_timestamp()>=expires
  THEN RAISE EXCEPTION 'confirmation_refused'; END IF;
 END IF;
 RETURN jsonb_build_object('execution_authority',false,'recorded',p_confirm IS NOT NULL,
   'digest',x.preview,'cents',x.stake_cents,'revision',p_revision,'policy',x.policy,
   'audit',x.audit,'auditDigest',x.audit_digest,'deadline',floor(extract(epoch from expires)*1000));
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END $review$;
ALTER FUNCTION fixture_guard.review OWNER TO fixture_attestor;
REVOKE ALL ON FUNCTION fixture_guard.review FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fixture_guard.review TO fixture_direct;
COMMIT;
