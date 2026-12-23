-- Review only. Not an installer. No roles, grants, callable login or authority.
-- Requires saved-terms-evidence.review.sql. The source of the evidence must be a
-- separately reviewed original SAVE. This transaction never creates or amends one.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='10s';
CREATE SCHEMA strata_saved_terms_review;
REVOKE ALL ON SCHEMA strata_saved_terms_review FROM PUBLIC;
CREATE TABLE strata_saved_terms_review.attested (
  nonce uuid PRIMARY KEY REFERENCES private.strata_owner_saved_terms_v1(nonce),
  preview_digest text UNIQUE NOT NULL CHECK (preview_digest ~ '^[a-f0-9]{64}$'),
  save_xid xid8 NOT NULL, attested_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  checked_at timestamptz NOT NULL, valid_before timestamptz NOT NULL,
  execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE),
  CHECK (save_xid < attested_xid AND isfinite(checked_at) AND isfinite(valid_before)
    AND checked_at < valid_before)
);
ALTER TABLE strata_saved_terms_review.attested ENABLE ROW LEVEL SECURITY;
ALTER TABLE strata_saved_terms_review.attested FORCE ROW LEVEL SECURITY;
REVOKE ALL ON strata_saved_terms_review.attested FROM PUBLIC;
CREATE TRIGGER no_edit BEFORE UPDATE OR DELETE OR TRUNCATE ON strata_saved_terms_review.attested
  FOR EACH STATEMENT EXECUTE FUNCTION private.strata_refuse_saved_terms_edit_v1();

-- The narrow AAL2 adapter provides the authenticated subject and session, never
-- a browser-provided policy, slot or binding. NULL p_confirm previews only.
CREATE FUNCTION strata_saved_terms_review.review(
  p_owner uuid,p_account text,p_revision bigint,p_session text,p_end_ms bigint,
  p_custody uuid,p_sha text,p_tree text,p_backend text,p_binding jsonb,p_confirm text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog SET row_security=on AS $inspect$
DECLARE x record; receipt record; checked timestamptz; expires timestamptz;
BEGIN
  IF (session_user='strata_saved_terms_reader_v1' AND current_user='strata_saved_terms_sealer_v1'
    AND current_setting('transaction_isolation')='serializable'
    AND current_setting('session_replication_role')='origin'
    AND current_setting('transaction_read_only')='off'
    AND p_owner IS NOT NULL AND p_account ~ '^strata-account-[a-f0-9]{24}$'
    AND p_revision BETWEEN 2 AND 2147483646 AND p_session ~ '^[a-f0-9]{64}$'
    AND p_end_ms > extract(epoch FROM clock_timestamp())*1000 AND p_end_ms<=253402300799999
    AND p_custody IS NOT NULL AND p_sha ~ '^[a-f0-9]{40}$' AND p_tree ~ '^[a-f0-9]{40}$'
    AND p_backend ~ '^[a-f0-9]{64}$' AND p_binding->>'issuerRevision'=p_sha
    AND p_binding->>'mode'='OWNER_ONLY' AND p_binding->>'authIssuer' ~ '^https://[a-z0-9.-]+/auth/v1$'
    AND (p_confirm IS NULL OR p_confirm ~ '^[a-f0-9]{64}$')) IS NOT TRUE THEN RETURN NULL; END IF;

  -- Lock the exact stopped owner before the stake, policy, audit, lease and issuer slot.
  PERFORM 1 FROM public.v13_production_account a
    WHERE a.id=p_account AND a.owner_user_id=p_owner AND a.subaccount=1 AND a.exchange_index=2
      AND a.commissioned AND a.cash_precision_verified AND a.blocked_reason IS NULL
      AND NOT a.kill_switch AND NOT a.execution_enabled AND a.reserved_micros=0
    FOR SHARE OF a;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT t.nonce,t.save_xid,t.saved_at,t.valid_before,c.valid_until,t.stake_cents,
    to_jsonb(p) AS policy,v.payload AS audit,v.digest AS audit_digest,
    encode(sha256(convert_to(jsonb_build_array('SAVED_TERMS_REVIEW_V1',to_jsonb(t),
      p_end_ms,to_jsonb(p),v.payload,v.digest,c.service_binding,c.verification_fingerprint,
      c.configured_at,c.valid_until,w.fencing_token)::text,'UTF8')),'hex') AS preview
  INTO STRICT x
  FROM private.strata_owner_saved_terms_v1 t
  JOIN public.v13_production_account a ON a.id=t.execution_account_id AND a.owner_user_id=t.owner_user_id
  JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
  JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
  JOIN public.v13_production_observation v ON v.id=t.audit_id AND v.account_id=a.id
  JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
  JOIN private.strata_direct_review_custody_v1 c ON c.id=t.custody_id AND c.account_id=a.id
  WHERE t.owner_user_id=p_owner AND t.execution_account_id=p_account
    AND t.configured_stake_revision=p_revision AND t.owner_session_digest=p_session
    AND t.execution_authority IS FALSE AND t.release_sha=p_sha
    AND t.release_tree=p_tree AND t.backend_source_digest=p_backend
    AND t.control_epoch=a.owner_control_epoch AND t.signer_fingerprint=a.key_fingerprint
    AND t.fee_artifact_digest=a.fee_artifact_digest AND t.stake_cents=s.configured_stake_cents
    AND a.cash_micros>=t.stake_cents::bigint*10000 AND s.revision=p_revision
    AND s.risk_capital_cents=t.risk_capital_cents AND s.risk_preset_id=t.risk_preset_id
    AND s.risk_preset_revision=t.risk_preset_revision
    -- Never backfill. Reject a rewritten, too old or unresolved original transaction.
    AND t.xmin=t.save_xid::xid AND s.xmin=t.xmin AND v.xmin=t.xmin
    AND pg_current_xact_id()::text::numeric-t.save_xid::text::numeric BETWEEN 1 AND 2147483647
    AND pg_xact_status(t.save_xid)='committed'
    AND v.kind='OWNER_STAKE_RELEASE_INVALIDATED' AND v.digest=t.audit_digest
    AND v.payload->>'ownerId'=p_owner::text AND v.payload->>'accountId'=p_account
    AND v.payload->>'policyId'=p.id AND v.payload->'stakeCents'=to_jsonb(t.stake_cents)
    AND p.id=t.policy_id AND p.policy_hash=t.policy_hash AND p.state='APPROVED'
    AND p.created_by=p_owner::text AND p.approved_by=p_owner::text
    AND p.max_entry_stake_cents=t.stake_cents AND p.max_entry_all_in_cents=t.stake_cents
    AND p.capital_limit_cents=t.stake_cents AND p.require_full_depth AND p.entry_time_in_force='IOC'
    AND p.max_open_positions=1 AND w.fencing_token=t.lease_token AND w.state='released'
    AND NOT w.arm_requested AND NOT w.account_kill AND w.credential_fingerprint=t.signer_fingerprint
    AND w.provider_connection_id=t.provider_connection_id AND w.financial_account_id=t.financial_account_id
    AND w.financial_account_id=a.kalshi_connection_id AND c.id=p_custody AND c.owner_user_id=p_owner
    AND c.financial_account_id=t.financial_account_id AND c.provider_connection_id=t.provider_connection_id
    AND c.execution_fingerprint=t.signer_fingerprint AND c.verification_fingerprint<>c.execution_fingerprint
    AND c.verification_fingerprint ~ '^[0-9a-f]{64}$' AND c.service_binding=p_binding
    AND c.service_binding->>'issuerSourceDigest'=t.issuer_source_digest AND c.revoked_at IS NULL
    AND isfinite(c.configured_at) AND c.configured_at<=t.saved_at AND isfinite(c.valid_until)
    AND NOT EXISTS (SELECT FROM strata_saved_terms_review.attested r WHERE r.nonce=t.nonce)
  FOR SHARE OF s,p,v,w,c;
  checked:=clock_timestamp();
  expires:=least(x.valid_before,x.valid_until,to_timestamp(p_end_ms/1000.0));
  IF checked<x.saved_at OR checked>=expires OR x.preview IS NULL THEN RETURN NULL; END IF;
  IF p_confirm IS NOT NULL THEN
    IF p_confirm IS DISTINCT FROM x.preview THEN RETURN NULL; END IF;
    INSERT INTO strata_saved_terms_review.attested(nonce,save_xid,preview_digest,checked_at,valid_before)
      VALUES(x.nonce,x.save_xid,x.preview,checked,expires) RETURNING * INTO STRICT receipt;
    IF receipt.execution_authority IS DISTINCT FROM false OR receipt.nonce<>x.nonce
      OR receipt.preview_digest<>x.preview OR receipt.save_xid<>x.save_xid
      OR receipt.attested_xid<>pg_current_xact_id() OR receipt.checked_at<>checked
      OR receipt.valid_before<>expires OR clock_timestamp()>=expires
    THEN RAISE EXCEPTION 'saved_terms_review_rejected'; END IF;
  END IF;
  RETURN jsonb_build_object('execution_authority',false,'recorded',p_confirm IS NOT NULL,
    'digest',x.preview,'cents',x.stake_cents,'revision',p_revision,'policy',x.policy,
    'audit',x.audit,'auditDigest',x.audit_digest,'deadline',floor(extract(epoch FROM expires)*1000));
EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
END $inspect$;
REVOKE ALL ON FUNCTION strata_saved_terms_review.review FROM PUBLIC;
-- Fail if provider defaults exposed the schema, function, or table.
DO $deny$
BEGIN
  IF EXISTS (
    SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
     WHERE n.nspname='strata_saved_terms_review' AND a.grantee<>n.nspowner
  ) OR EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
     WHERE p.pronamespace='strata_saved_terms_review'::regnamespace AND a.grantee<>p.proowner
  ) OR EXISTS (
    SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
     WHERE c.relnamespace='strata_saved_terms_review'::regnamespace AND c.relkind='r' AND a.grantee<>c.relowner
  ) THEN RAISE EXCEPTION 'unexpected_saved_terms_acl'; END IF;
END
$deny$;
COMMIT;
