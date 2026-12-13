-- Source for direct-review-plan.mjs schema. No login, password or customer data.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0));
DO $install$
DECLARE
  service_oid oid:=to_regrole('strata_direct_review_service');
  writer_oid oid:=to_regrole('strata_direct_review_writer');
  gate_oid oid:=to_regprocedure('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)');
  relation text;
  initial boolean;
BEGIN
  IF current_user<>'postgres' OR session_user<>current_user OR current_setting('server_version_num')::int/10000<>17
    OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
    OR current_setting('session_replication_role')<>'origin' THEN RAISE EXCEPTION 'managed_pg17_owner_required'; END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN (
       'public.v13_production_account'::regclass,'private.kalshi_connection_credentials'::regclass,
       'private.strata_direct_rounding_authority'::regclass)
       AND relrowsecurity AND relowner=current_user::regrole)<>3
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='private.strata_runtime_auth_user_v1'::regclass
       AND tgname='strata_runtime_auth_user_no_mutation_v1' AND tgenabled IN ('A','O'))
    OR (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON t.tgfoid=p.oid
       WHERE t.tgrelid='private.strata_direct_rounding_authority'::regclass AND t.tgenabled IN ('A','O')
         AND NOT p.prosecdef AND (t.tgname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')) IN (
         ('serialize_direct_rounding_authority','3f205fbd55a308a0f23970ec688e8cc9449e98b9aadfcd378a3925ffa616e01a'),
         ('reject_direct_rounding_truncate','8ac57501aaf472eb21585ad7fb812b6de67a09bbcecb5c742986edfff529fd30')))<>2
    THEN RAISE EXCEPTION 'owner_review_base_schema_mismatch'; END IF;
  initial:=service_oid IS NULL AND writer_oid IS NULL AND gate_oid IS NULL
    AND to_regclass('private.strata_direct_rounding_review_audit') IS NULL
    AND to_regclass('private.strata_direct_review_custody_v1') IS NULL;
  IF initial THEN
    CREATE ROLE strata_direct_review_service NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
    CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
    GRANT USAGE ON SCHEMA private TO strata_direct_review_service,strata_direct_review_writer;
    -- Only an uncommitted transfer can use this SET edge and schema CREATE.
    GRANT strata_direct_review_writer TO postgres WITH SET TRUE, INHERIT FALSE;
    GRANT CREATE ON SCHEMA private TO strata_direct_review_writer;
    EXECUTE $owner_schema$
-- Review-only audit storage for the isolated approval component. No grants,
-- startup changes, human attestations or application migrations.
CREATE TABLE private.strata_direct_rounding_review_audit (
  account_id text NOT NULL,
  scope_generation bigint NOT NULL CHECK (scope_generation > 0),
  review_record_digest text NOT NULL UNIQUE CHECK (review_record_digest ~ '^[a-f0-9]{64}$'),
  review_bytes text NOT NULL CHECK (octet_length(review_bytes) BETWEEN 1 AND 8192),
  PRIMARY KEY (account_id,scope_generation),
  CHECK (encode(sha256(convert_to(review_bytes,'UTF8')),'hex')=review_record_digest),
  FOREIGN KEY (account_id,scope_generation)
    REFERENCES private.strata_direct_rounding_authority(account_id,scope_generation)
    DEFERRABLE INITIALLY DEFERRED
);
ALTER TABLE private.strata_direct_rounding_review_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_direct_rounding_review_audit FROM PUBLIC, anon, authenticated;


SET LOCAL lock_timeout='2s';
ALTER TABLE private.strata_direct_rounding_authority
  ADD COLUMN review_provenance text,
  ADD CONSTRAINT direct_owner_provenance_v1 CHECK (review_provenance IS NULL OR (
    (review_provenance='OWNER_APPROVED' AND state IN ('APPROVED','REVOKED') OR
     review_provenance='OWNER_REVOKED' AND state='REVOKED')
    AND reviewed_by_user_id=owner_user_id AND review_record_digest ~ '^[a-f0-9]{64}$'
    AND documentation_policy_digest='95b4cb9a320bff1799deef0f14b629b99568b960e0500c0111297ada20736d21'
  ) IS TRUE);
-- Existing immutable authority fields remain protected by the original
-- serialization trigger. Make the new provenance immutable as well.
CREATE FUNCTION private.protect_direct_review_provenance_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $immutable$
BEGIN
  IF NEW.review_provenance IS DISTINCT FROM OLD.review_provenance THEN
    RAISE EXCEPTION 'direct_review_provenance_immutable';
  END IF;
  RETURN NEW;
END
$immutable$;
REVOKE ALL ON FUNCTION private.protect_direct_review_provenance_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER protect_direct_review_provenance_v1 BEFORE UPDATE OF review_provenance
  ON private.strata_direct_rounding_authority FOR EACH ROW
  EXECUTE FUNCTION private.protect_direct_review_provenance_v1();
CREATE TABLE private.strata_direct_review_custody_v1 (
  id uuid PRIMARY KEY,
  service_binding jsonb NOT NULL CHECK (jsonb_typeof(service_binding)='object'),
  -- Versioned historical event and semantic policy from directRoundingReviewEvidence.ts.
  -- A custody administrator cannot select a different receipt by changing a row.
  CONSTRAINT direct_review_evidence_v1 CHECK ((
    service_binding->>'mode'='OWNER_ONLY' AND service_binding->'diagnostic'='{"deploymentId":"d45975d8-79b5-4a96-b6c5-f4d7a81d5d48","diagnosticSha":"1d3acdb4841aff475346d48d22d2701377e40c80","observedAtMs":1797036809539,"keyMetadataDigest":"9d15dcda5d27d1afed5ee31ed322dde4f3f2ebba66d365505aca7f898ca71741","balanceResponseDigest":"71b7a0ea3c4bb64afa4f479943669330a6aaa0dc6b00ac191122415fde9c3a1d","receiptDigest":"6afb18765c65cef4513072f5cbb929e607850b56d8f889c1e831c21429f75e33"}'::jsonb
    AND service_binding->>'documentationPolicyDigest'='95b4cb9a320bff1799deef0f14b629b99568b960e0500c0111297ada20736d21'
  ) IS TRUE),
  account_id text NOT NULL,
  owner_user_id uuid NOT NULL,
  financial_account_id uuid NOT NULL,
  provider_connection_id uuid NOT NULL,
  execution_fingerprint text NOT NULL CHECK (execution_fingerprint ~ '^[a-f0-9]{64}$'),
  verification_fingerprint text NOT NULL CHECK (verification_fingerprint ~ '^[a-f0-9]{64}$'
    AND verification_fingerprint<>execution_fingerprint),
  configured_at timestamptz NOT NULL CHECK (isfinite(configured_at)),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>configured_at),
  revoked_at timestamptz
);
ALTER TABLE private.strata_direct_review_custody_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_direct_review_custody_v1 FROM PUBLIC,anon,authenticated;
CREATE UNIQUE INDEX direct_custody_one_window ON private.strata_direct_review_custody_v1(account_id)
  WHERE revoked_at IS NULL;

-- Sole callable surface for the dedicated service. p_subject is taken from
-- its verified AAL2 session. No PUBLIC execute, client grants or dynamic SQL.
-- The owner must be the constrained NOLOGIN role, never the migration owner.
CREATE FUNCTION private.strata_direct_review_gate_v1(
  p_custody uuid, p_binding jsonb, p_subject uuid, p_account text, p_decision text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog SET row_security=on AS $gate$
DECLARE
  c private.strata_direct_review_custody_v1%ROWTYPE;
  prior private.strata_direct_rounding_authority%ROWTYPE;
  actor uuid;
  pairing record;
  scope jsonb;
  decision jsonb;
  review_hash text;
  preview_hash text;
  result jsonb;
  diagnostic jsonb;
  original_receipt text;
  issued timestamptz;
  expiry timestamptz;
  issue boolean := p_decision IS NOT NULL;
  revoking boolean;
  provenance text;
  generation bigint;
  preview_until timestamptz;
BEGIN
  IF session_user<>'strata_direct_review_service' OR current_user<>'strata_direct_review_writer'
     OR current_setting('transaction_isolation')<>'read committed'
     OR current_setting('session_replication_role')<>'origin'
     OR p_custody IS NULL OR p_binding->>'mode' IS DISTINCT FROM 'OWNER_ONLY'
     THEN RETURN NULL; END IF;
  IF issue THEN
    IF p_subject IS NULL OR p_account IS NULL OR octet_length(p_decision) NOT BETWEEN 1 AND 8192
       OR current_setting('transaction_read_only')<>'off' THEN RETURN NULL; END IF;
    -- Do not allow a caller to lock unrelated accounts. Lock ordering matches
    -- final execution. All mutable authority is reread in subsequent statements.
    PERFORM 1 FROM public.v13_production_account a
      JOIN private.strata_direct_review_custody_v1 w
        ON w.account_id=a.id AND w.owner_user_id=a.owner_user_id
      WHERE w.id=p_custody AND a.id=p_account AND w.owner_user_id=p_subject
        AND w.service_binding=p_binding AND w.revoked_at IS NULL AND w.valid_until>clock_timestamp()
      FOR UPDATE OF a;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody FOR SHARE;
  ELSE
    SELECT * INTO c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody;
  END IF;
  IF c.id IS NULL OR c.service_binding IS DISTINCT FROM p_binding OR c.revoked_at IS NOT NULL
     OR c.configured_at>clock_timestamp() OR c.valid_until<=clock_timestamp()
     OR (p_subject IS NULL)<>(p_account IS NULL)
     OR (p_subject IS NOT NULL AND (p_subject<>c.owner_user_id OR p_account<>c.account_id)) THEN
    RETURN NULL;
  END IF;

  -- These share locks are available only through restricted column-level
  -- locks and the established immutable Auth bridge. No credential contents.
  IF issue THEN
    PERFORM 1 FROM private.strata_runtime_auth_user_v1 u
      WHERE u.id=c.owner_user_id AND u.email_confirmed_at IS NOT NULL
        AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()) FOR SHARE OF u;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM 1 FROM private.kalshi_connection_credentials k
      WHERE k.financial_account_id=c.financial_account_id AND k.owner_user_id=c.owner_user_id
        AND k.role IN ('verification','restricted_execution') AND k.revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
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
    THEN RETURN NULL; END IF;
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
    IS NOT TRUE THEN RETURN NULL; END IF;
  SELECT * INTO prior FROM private.strata_direct_rounding_authority
    WHERE account_id=c.account_id ORDER BY scope_generation DESC LIMIT 1;
  generation:=coalesce(prior.scope_generation,0)+1;
  IF generation NOT BETWEEN 1 AND 9007199254740991
    OR (prior.scope_generation IS NOT NULL AND (
      prior.owner_user_id<>c.owner_user_id OR prior.state NOT IN ('APPROVED','REVOKED')
      OR (prior.state='APPROVED')<>(prior.revoked_at IS NULL) OR prior.review_record_digest IS NULL
      OR prior.review_record_digest !~ '^[a-f0-9]{64}$'))
    THEN RETURN NULL; END IF;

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
  -- Use one canonical representation for preview and confirmation. The
  -- confirmation recomputes it from the locked rows, never from request JSON.
  preview_hash:=encode(sha256(convert_to(scope::text,'UTF8')),'hex');
  IF NOT issue THEN
    -- Only the service sees this result. The public projection omits keys,
    -- fingerprints, assignment IDs and provider metadata.
    RETURN jsonb_build_object('evidence',scope,'previewDigest',preview_hash,'ms',floor(extract(epoch FROM clock_timestamp())*1000));
  END IF;

  decision:=p_decision::jsonb;
  issued:=to_timestamp((decision->>'issuedAtMs')::bigint/1000.0);
  expiry:=to_timestamp((decision->>'expiresAtMs')::bigint/1000.0);
  provenance:=decision->>'provenance';
  revoking:=provenance='OWNER_REVOKED';
  IF (decision->>'kind'='DIRECT_ACCOUNT_OWNER_DECISION_V1'
      AND (provenance='OWNER_APPROVED'
          AND decision->>'confirmation'='I_APPROVE_DIRECT_ROUNDING_FOR_MY_COMMISSIONED_ACCOUNT_V1'
          AND expiry>clock_timestamp() AND expiry<=issued+interval '2 hours' AND expiry<=c.valid_until
        OR revoking AND decision->>'confirmation'='I_REVOKE_MY_DIRECT_ROUNDING_APPROVAL_V1'
          AND expiry=issued AND prior.state='APPROVED' AND prior.review_provenance='OWNER_APPROVED'
          AND prior.reviewed_by_user_id=actor)
      AND p_subject=actor AND preview_until>clock_timestamp()
      AND decision->'evidence'=scope AND decision->>'previewDigest'=preview_hash
      AND jsonb_typeof(decision->'issuedAtMs')='number' AND jsonb_typeof(decision->'expiresAtMs')='number'
      AND jsonb_typeof(decision->'generation')='number'
      AND (decision-ARRAY['kind','provenance','confirmation','evidence','previewDigest','generation','issuedAtMs','expiresAtMs'])='{}'::jsonb
      AND (decision->>'generation')::bigint=generation
      AND issued>=c.configured_at AND issued BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp()
      AND p_binding->>'documentationPolicyDigest' ~ '^[a-f0-9]{64}$'
      AND p_binding->'diagnostic'->>'receiptDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN NULL; END IF;

  review_hash:=encode(sha256(convert_to(p_decision,'UTF8')),'hex');
  INSERT INTO private.strata_direct_rounding_review_audit
    (account_id,scope_generation,review_record_digest,review_bytes)
    VALUES (c.account_id,generation,review_hash,p_decision);
  IF prior.state='APPROVED' THEN
    UPDATE private.strata_direct_rounding_authority SET state='REVOKED',revoked_at=clock_timestamp()
      WHERE account_id=c.account_id AND owner_user_id=c.owner_user_id
      AND scope_generation=prior.scope_generation AND state='APPROVED' AND revoked_at IS NULL
      AND review_record_digest=prior.review_record_digest;
    IF NOT FOUND THEN RAISE EXCEPTION 'direct_review_generation_changed'; END IF;
  END IF;
  INSERT INTO private.strata_direct_rounding_authority
    (account_id,owner_user_id,scope_generation,documentation_policy_digest,execution_fingerprint,
     verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at,
     review_provenance,revoked_at)
    VALUES (c.account_id,c.owner_user_id,generation,p_binding->>'documentationPolicyDigest',
      pairing.execution,pairing.verification,CASE WHEN revoking THEN 'REVOKED' ELSE 'APPROVED' END,
      review_hash,actor,issued,expiry,provenance,CASE WHEN revoking THEN issued END);
  SELECT jsonb_build_object('accountId',account_id,'generation',scope_generation,
      'expiresAtMs',floor(extract(epoch FROM expires_at)*1000),'reviewDigest',review_record_digest,
      'provenance',review_provenance)
    INTO STRICT result FROM private.strata_direct_rounding_authority
    WHERE account_id=c.account_id AND owner_user_id=c.owner_user_id AND scope_generation=generation
      AND documentation_policy_digest=p_binding->>'documentationPolicyDigest'
      AND execution_fingerprint=pairing.execution AND verification_fingerprint=pairing.verification
      AND review_record_digest=review_hash AND reviewed_by_user_id=actor AND review_provenance=provenance
      AND issued_at=issued AND expires_at=expiry AND preview_until>clock_timestamp()
      AND ((NOT revoking AND state='APPROVED' AND revoked_at IS NULL AND expires_at>clock_timestamp())
        OR (revoking AND state='REVOKED' AND revoked_at=issued));
  RETURN result;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  -- The exception block also rolls back any preceding writes on readback failure.
  RETURN NULL;
END
$gate$;
REVOKE ALL ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) FROM PUBLIC,anon,authenticated;
ALTER FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) OWNER TO strata_direct_review_writer;

    $owner_schema$;
    REVOKE CREATE ON SCHEMA private FROM strata_direct_review_writer;
    SET LOCAL ROLE strata_direct_review_writer;
    GRANT EXECUTE ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) TO strata_direct_review_service;
    RESET ROLE;
    REVOKE strata_direct_review_writer FROM postgres;
    IF NOT has_schema_privilege('strata_direct_review_writer','public','USAGE') THEN
      GRANT USAGE ON SCHEMA public TO strata_direct_review_writer;
    END IF;
    GRANT SELECT(id,email_confirmed_at,banned_until),UPDATE(id)
      ON private.strata_runtime_auth_user_v1 TO strata_direct_review_writer;
    GRANT SELECT(id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index),
      UPDATE(id) ON public.v13_production_account TO strata_direct_review_writer;
    GRANT SELECT(owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason),
      UPDATE(id) ON private.kalshi_connection_credentials TO strata_direct_review_writer;
    GRANT SELECT,UPDATE(id) ON private.strata_direct_review_custody_v1 TO strata_direct_review_writer;
    GRANT SELECT,UPDATE(state,revoked_at),INSERT(account_id,scope_generation,owner_user_id,
      documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,
      reviewed_by_user_id,issued_at,expires_at,review_provenance,revoked_at)
      ON private.strata_direct_rounding_authority TO strata_direct_review_writer;
    GRANT INSERT ON private.strata_direct_rounding_review_audit TO strata_direct_review_writer;
    FOREACH relation IN ARRAY ARRAY['public.v13_production_account','private.kalshi_connection_credentials',
       'private.strata_direct_review_custody_v1'] LOOP
      EXECUTE format('CREATE POLICY direct_owner_select_v1 ON %s FOR SELECT TO strata_direct_review_writer USING(true)',relation);
      EXECUTE format('CREATE POLICY direct_owner_lock_v1 ON %s FOR UPDATE TO strata_direct_review_writer USING(true) WITH CHECK(false)',relation);
      EXECUTE format('CREATE POLICY direct_owner_no_edit_v1 ON %s AS RESTRICTIVE FOR UPDATE TO strata_direct_review_writer USING(true) WITH CHECK(false)',relation);
    END LOOP;
    CREATE POLICY direct_owner_history_v1 ON private.strata_direct_rounding_authority
      FOR SELECT TO strata_direct_review_writer USING(true);
    CREATE POLICY direct_owner_record_v1 ON private.strata_direct_rounding_authority
      FOR INSERT TO strata_direct_review_writer WITH CHECK (
       reviewed_by_user_id=owner_user_id AND ((state='APPROVED' AND review_provenance='OWNER_APPROVED')
         OR (state='REVOKED' AND review_provenance='OWNER_REVOKED' AND revoked_at IS NOT NULL)));
    CREATE POLICY direct_owner_retire_v1 ON private.strata_direct_rounding_authority
      FOR UPDATE TO strata_direct_review_writer USING(state='APPROVED' AND review_provenance='OWNER_APPROVED'
        AND reviewed_by_user_id=owner_user_id) WITH CHECK(state='REVOKED' AND revoked_at IS NOT NULL);
    CREATE POLICY direct_owner_audit_v1 ON private.strata_direct_rounding_review_audit
      FOR INSERT TO strata_direct_review_writer WITH CHECK (
        review_bytes::jsonb->>'kind'='DIRECT_ACCOUNT_OWNER_DECISION_V1'
        AND review_bytes::jsonb->>'provenance' IN ('OWNER_APPROVED','OWNER_REVOKED'));
    COMMENT ON FUNCTION private.protect_direct_review_provenance_v1() IS 'strata-owner-plan:aabe03765ba0348584925bb79b3a841503b5478b036d730901c7b812834299bd';
    service_oid:='strata_direct_review_service'::regrole;
    writer_oid:='strata_direct_review_writer'::regrole;
    gate_oid:='private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure;
  END IF;
  -- Never repair a pre-existing role, adopt a partial deployment, change an
  -- installed password, or grant permissions to make a second pass succeed.
  IF service_oid IS NULL OR writer_oid IS NULL OR gate_oid IS NULL
    OR obj_description(to_regprocedure('private.protect_direct_review_provenance_v1()'),'pg_proc')
         IS DISTINCT FROM 'strata-owner-plan:aabe03765ba0348584925bb79b3a841503b5478b036d730901c7b812834299bd'
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=gate_oid AND proowner=writer_oid AND prosecdef
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='4a4eb5808e9e9e1997181b0d92852b935db5f7acbce990b29a39ea550028427a'
      AND has_function_privilege(service_oid,oid,'EXECUTE'))
    OR EXISTS(SELECT 1 FROM pg_roles WHERE oid IN (writer_oid,service_oid)
       AND (rolsuper OR rolinherit OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
         OR (oid=writer_oid AND rolcanlogin) OR has_schema_privilege(oid,'private','CREATE')))
    OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE member IN (writer_oid,service_oid)
        OR (roleid IN (writer_oid,service_oid) AND NOT (member=current_user::regrole AND grantor=10
          AND admin_option AND NOT inherit_option AND NOT set_option)))
    OR EXISTS(SELECT 1 FROM pg_roles r WHERE NOT rolsuper AND pg_has_role(r.oid,'strata_api_runtime','MEMBER')
      AND NOT (r.rolname='postgres' AND r.rolcreaterole
        AND NOT pg_has_role(r.oid,'strata_api_runtime','SET') AND NOT pg_has_role(r.oid,'strata_api_runtime','USAGE')
        AND EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid AND m.roleid='strata_api_runtime'::regrole
          AND m.grantor=10 AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option))
      AND (has_function_privilege(r.oid,gate_oid,'EXECUTE') OR EXISTS(
        SELECT 1 FROM pg_class c WHERE c.oid IN ('private.strata_direct_rounding_authority'::regclass,
          'private.strata_direct_rounding_review_audit'::regclass,'private.strata_direct_review_custody_v1'::regclass)
        AND (has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))))
    OR (SELECT count(*) FROM pg_policy WHERE writer_oid=ANY(polroles)
        AND polname IN ('direct_owner_select_v1','direct_owner_lock_v1','direct_owner_no_edit_v1',
          'direct_owner_history_v1','direct_owner_record_v1','direct_owner_retire_v1','direct_owner_audit_v1'))<>13
    THEN RAISE EXCEPTION 'owner_review_installation_drift'; END IF;
END
$install$;
COMMIT;
