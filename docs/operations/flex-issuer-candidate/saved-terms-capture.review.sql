-- Independent review only. Empty, inaccessible contract, no grants, login,
-- enable switch or installer. No approval or execution authority is produced.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='10s';
CREATE SCHEMA strata_saved_terms_capture;
REVOKE ALL ON SCHEMA strata_saved_terms_capture FROM PUBLIC;
-- Populated independently by a future reviewed release custodian only.
-- A runtime variable, the browser and an API query are not release evidence.
CREATE TABLE strata_saved_terms_capture.release_witness (
  custody uuid PRIMARY KEY REFERENCES private.strata_direct_review_custody_v1(id),
  revision text NOT NULL CHECK (revision ~ '^[0-9a-f]{40}$'),
  tree text NOT NULL CHECK (tree ~ '^[0-9a-f]{40}$'),
  backend_digest text NOT NULL CHECK (backend_digest ~ '^[0-9a-f]{64}$'),
  service_binding jsonb NOT NULL,
  valid_before timestamptz NOT NULL CHECK(isfinite(valid_before)),
  CHECK ((service_binding->>'issuerRevision'=revision
    AND service_binding->>'issuerSourceDigest' ~ '^[0-9a-f]{64}$'
    AND service_binding->>'authIssuer' ~ '^https://[a-z0-9.-]+/auth/v1$'
    AND service_binding->>'mode'='OWNER_ONLY') IS TRUE)
);
ALTER TABLE strata_saved_terms_capture.release_witness ENABLE ROW LEVEL SECURITY;
ALTER TABLE strata_saved_terms_capture.release_witness FORCE ROW LEVEL SECURITY;
REVOKE ALL ON strata_saved_terms_capture.release_witness FROM PUBLIC;
CREATE TRIGGER immutable_release BEFORE UPDATE OR DELETE OR TRUNCATE ON strata_saved_terms_capture.release_witness
  FOR EACH STATEMENT EXECUTE FUNCTION private.strata_refuse_saved_terms_edit_v1();

-- A provisional SAVE is untrusted until rechecked in a separate private owner
-- request. The submitter never chooses an active-run permission or issuer.
CREATE FUNCTION strata_saved_terms_capture.capture(text,uuid,integer,bigint,text,text,text,text,text,text,text,text,text,text,bigint,jsonb,uuid,jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $capture$
DECLARE observed jsonb;
BEGIN
 IF (session_user='strata_saved_terms_submit_v1' AND current_user='strata_saved_terms_writer_v1'
  AND current_setting('transaction_isolation')='serializable'
  AND current_setting('transaction_read_only')='off'
  AND current_setting('session_replication_role')='origin'
  AND $1 ~ '^strata-account-[0-9a-f]{24}$' AND $2 IS NOT NULL
  AND $3 BETWEEN 500 AND 4500 AND $4 BETWEEN 2 AND 2147483646
  AND $5='strata-cash-all-in-allocation-100pct-v1' AND $7 ~ '^[a-f0-9]{64}$'
  AND $9 ~ '^[a-f0-9]{64}$' AND $14 ~ '^[a-f0-9]{64}$'
  AND $15>extract(epoch from clock_timestamp())*1000 AND $15<=253402300799999
  AND $16->>'reason'='stake_or_risk_envelope_changed_requires_requalification'
  AND $17 IS NOT NULL AND $18 IS NOT NULL) IS NOT TRUE THEN RETURN NULL; END IF;
WITH locked AS MATERIALIZED (
        SELECT a.owner_user_id, a.id, a.owner_control_epoch, p.id policy_id, p.policy_hash,
          to_jsonb(p) AS locked_policy,
          a.fee_artifact_digest, a.key_fingerprint, s.configured_stake_cents, s.revision,
          s.risk_preset_id, s.risk_preset_revision, s.risk_capital_cents,
          w.financial_account_id, w.provider_connection_id, w.fencing_token,
          c.id custody_id, c.service_binding->>'issuerRevision' sha,
          c.service_binding->>'issuerSourceDigest' issuer_source,
          c.configured_at, least(c.valid_until,h.valid_before) AS valid_until, v.id::text audit_id, v.digest audit_digest
        FROM public.v13_production_account a
        JOIN public.strata_configured_stake s ON s.execution_account_id=a.id
        JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
        JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
          AND w.owner_user_id=a.owner_user_id AND w.financial_account_id=a.kalshi_connection_id
          AND w.credential_fingerprint=a.key_fingerprint
        JOIN private.strata_direct_review_custody_v1 c ON c.account_id=a.id
          AND c.owner_user_id=a.owner_user_id AND c.financial_account_id=w.financial_account_id
          AND c.provider_connection_id=w.provider_connection_id AND c.execution_fingerprint=a.key_fingerprint
        JOIN strata_saved_terms_capture.release_witness h ON h.custody=c.id AND c.id=$17
          AND h.revision=$10 AND h.tree=$12 AND h.backend_digest=$13
          AND h.service_binding=$18 AND h.service_binding=c.service_binding
        JOIN private.kalshi_connection_credentials e ON e.owner_user_id=a.owner_user_id
          AND e.financial_account_id=w.financial_account_id AND e.provider_connection_id=w.provider_connection_id
          AND e.role='restricted_execution' AND e.revoked_at IS NULL AND e.verified_at<=clock_timestamp()
          AND e.verification_reason='credential_verified' AND e.key_fingerprint=c.execution_fingerprint
        JOIN private.kalshi_connection_credentials k ON k.owner_user_id=a.owner_user_id
          AND k.financial_account_id=w.financial_account_id AND k.provider_connection_id=w.provider_connection_id
          AND k.role='verification' AND k.revoked_at IS NULL AND k.verified_at<=clock_timestamp()
          AND k.verification_reason='credential_verified' AND k.key_fingerprint=c.verification_fingerprint
          AND k.key_fingerprint<>e.key_fingerprint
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
          AND p.max_open_positions=1 AND p.require_full_depth AND p.approved_at<=clock_timestamp()
          AND NOT EXISTS (SELECT FROM private.strata_owner_arm_attempt r WHERE r.execution_account_id=a.id
            AND r.control_epoch>=a.owner_control_epoch AND r.state IN ('PREPARING','READY','STARTING','STARTED'))
          AND NOT EXISTS (SELECT FROM public.v13_production_position x WHERE x.account_id=a.id
            AND (x.quantity_hundredths IS DISTINCT FROM 0 OR x.basis_micros IS DISTINCT FROM 0))
          AND (SELECT count(*) FROM private.kalshi_connection_credentials z
            WHERE z.financial_account_id=w.financial_account_id AND z.owner_user_id=a.owner_user_id
              AND z.revoked_at IS NULL AND z.role IN ('restricted_execution','verification'))=2
        FOR SHARE OF c,e,k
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
  'deadline',floor(extract(epoch from valid_before)*1000),
  'matched',save_xid=pg_current_xact_id() AND valid_before>clock_timestamp()
   AND execution_account_id=$1 AND owner_user_id=$2 AND stake_cents=$3 AND policy_id=$6
   AND policy_hash=$7 AND audit_id=$8 AND audit_digest=$9 AND configured_stake_revision=$4
   AND release_sha=$10 AND release_tree=$12 AND backend_source_digest=$13 AND owner_session_digest=$14
   AND custody_id=$17 AND issuer_source_digest=$18->>'issuerSourceDigest') INTO STRICT observed;
 IF observed->>'matched' IS DISTINCT FROM 'true' OR observed->>'execution_authority' IS DISTINCT FROM 'false'
 THEN RAISE EXCEPTION 'capture_mismatch'; END IF;
 RETURN observed;
END $capture$;
REVOKE ALL ON FUNCTION strata_saved_terms_capture.capture FROM PUBLIC;
DO $deny$
BEGIN
 IF EXISTS (SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
   WHERE n.nspname='strata_saved_terms_capture' AND a.grantee<>n.nspowner)
 OR EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   WHERE p.pronamespace='strata_saved_terms_capture'::regnamespace AND a.grantee<>p.proowner)
 OR EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
   WHERE c.relnamespace='strata_saved_terms_capture'::regnamespace AND c.relkind='r' AND a.grantee<>c.relowner)
 THEN RAISE EXCEPTION 'capture_contract_not_closed'; END IF;
END
$deny$;
COMMIT;
