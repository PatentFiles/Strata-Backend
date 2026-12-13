-- Isolated review candidate. No boot migration, LOGIN, GRANT, policy allowing
-- access or inserted approval. Deploy only under a separately managed change.
-- The database custodian controls this relation. Neither service writes it.
BEGIN;
CREATE TABLE private.strata_direct_review_custody_v1 (
  id uuid PRIMARY KEY,
  approval_reference uuid NOT NULL UNIQUE,
  service_binding jsonb NOT NULL CHECK (jsonb_typeof(service_binding)='object'),
  -- Versioned historical event and semantic policy from directRoundingReviewEvidence.ts.
  -- A custody administrator cannot select a different receipt by changing a row.
  CONSTRAINT direct_review_evidence_v1 CHECK ((
    service_binding->'diagnostic'='{"deploymentId":"d45975d8-79b5-4a96-b6c5-f4d7a81d5d48","diagnosticSha":"1d3acdb4841aff475346d48d22d2701377e40c80","observedAtMs":1797036809539,"keyMetadataDigest":"9d15dcda5d27d1afed5ee31ed322dde4f3f2ebba66d365505aca7f898ca71741","balanceResponseDigest":"71b7a0ea3c4bb64afa4f479943669330a6aaa0dc6b00ac191122415fde9c3a1d","receiptDigest":"6afb18765c65cef4513072f5cbb929e607850b56d8f889c1e831c21429f75e33"}'::jsonb
    AND service_binding->>'documentationPolicyDigest'='95b4cb9a320bff1799deef0f14b629b99568b960e0500c0111297ada20736d21'
  ) IS TRUE),
  account_id text NOT NULL,
  owner_user_id uuid NOT NULL,
  reviewer_user_id uuid NOT NULL CHECK (reviewer_user_id<>owner_user_id),
  financial_account_id uuid NOT NULL,
  provider_connection_id uuid NOT NULL,
  execution_fingerprint text NOT NULL CHECK (execution_fingerprint ~ '^[a-f0-9]{64}$'),
  verification_fingerprint text NOT NULL CHECK (verification_fingerprint ~ '^[a-f0-9]{64}$'
    AND verification_fingerprint<>execution_fingerprint),
  scope_generation bigint NOT NULL CHECK (scope_generation BETWEEN 1 AND 9007199254740991),
  approved_at timestamptz NOT NULL CHECK (isfinite(approved_at)),
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until) AND valid_until>approved_at),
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
BEGIN
  IF session_user<>'strata_direct_review_service' OR current_user<>'strata_direct_review_writer'
     OR current_setting('transaction_isolation')<>'read committed'
     OR current_setting('session_replication_role')<>'origin'
     OR p_custody IS NULL OR p_binding IS NULL THEN RETURN NULL; END IF;
  IF issue THEN
    IF p_subject IS NULL OR p_account IS NULL OR octet_length(p_decision) NOT BETWEEN 1 AND 8192
       OR current_setting('transaction_read_only')<>'off' THEN RETURN NULL; END IF;
    -- Do not allow a caller to lock unrelated accounts. Lock ordering matches
    -- final execution. All mutable authority is reread in subsequent statements.
    PERFORM 1 FROM public.v13_production_account a
      JOIN private.strata_direct_review_custody_v1 w
        ON w.account_id=a.id AND w.owner_user_id=a.owner_user_id
      WHERE w.id=p_custody AND a.id=p_account AND w.reviewer_user_id=p_subject
        AND w.service_binding=p_binding AND w.revoked_at IS NULL AND w.valid_until>clock_timestamp()
      FOR UPDATE OF a;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT * INTO c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody FOR SHARE;
  ELSE
    SELECT * INTO c FROM private.strata_direct_review_custody_v1 WHERE id=p_custody;
  END IF;
  IF c.id IS NULL OR c.service_binding IS DISTINCT FROM p_binding OR c.revoked_at IS NOT NULL
     OR c.approved_at>clock_timestamp() OR c.valid_until<=clock_timestamp()
     OR (p_subject IS NULL)<>(p_account IS NULL)
     OR (p_subject IS NOT NULL AND (p_subject<>c.reviewer_user_id OR p_account<>c.account_id)) THEN
    RETURN NULL;
  END IF;

  -- These share locks are available only through restricted column-level
  -- locks and the established immutable Auth bridge. No credential contents.
  IF issue THEN
    PERFORM 1 FROM private.strata_runtime_auth_user_v1 u JOIN private.role_assignments r
      ON lower(btrim(u.email))=lower(btrim(r.email))
      WHERE u.id=c.reviewer_user_id AND u.email_confirmed_at IS NOT NULL
        AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()) AND r.role='ADMIN'
      FOR SHARE OF u,r;
    IF NOT FOUND THEN RETURN NULL; END IF;
    PERFORM 1 FROM private.kalshi_connection_credentials k
      WHERE k.financial_account_id=c.financial_account_id AND k.owner_user_id=c.owner_user_id
        AND k.role IN ('verification','restricted_execution') AND k.revoked_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
  END IF;
  SELECT u.id INTO STRICT actor FROM private.strata_runtime_auth_user_v1 u
    JOIN private.role_assignments r ON lower(btrim(u.email))=lower(btrim(r.email))
    WHERE u.id=c.reviewer_user_id AND u.email_confirmed_at IS NOT NULL
      AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp()) AND r.role='ADMIN';
  SELECT e.key_fingerprint AS execution, v.key_fingerprint AS verification,
         e.provider_connection_id AS ep, v.provider_connection_id AS vp, a.key_fingerprint AS commissioned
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
    AND (diagnostic->>'observedAtMs')::bigint BETWEEN 1 AND floor(extract(epoch FROM c.approved_at)*1000))
    IS NOT TRUE THEN RETURN NULL; END IF;
  SELECT * INTO prior FROM private.strata_direct_rounding_authority
    WHERE account_id=c.account_id ORDER BY scope_generation DESC LIMIT 1;
  IF c.scope_generation<>coalesce(prior.scope_generation,0)+1
    OR (prior.scope_generation IS NOT NULL AND (
      prior.owner_user_id<>c.owner_user_id OR prior.state NOT IN ('APPROVED','REVOKED')
      OR (prior.state='APPROVED')<>(prior.revoked_at IS NULL) OR prior.review_record_digest IS NULL
      OR prior.review_record_digest !~ '^[a-f0-9]{64}$'))
    THEN RETURN NULL; END IF;

  scope:=jsonb_build_object(
    'kind','DIRECT_ACCOUNT_REVIEW_PREVIEW_V1','custodyId',c.id,'approvalReference',c.approval_reference,
    'serviceBinding',c.service_binding,'reviewer',actor,'owner',c.owner_user_id,'accountId',c.account_id,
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
  IF (decision->>'kind'='DIRECT_ACCOUNT_REVIEW_V1'
      AND decision->>'confirmation'='I_INDEPENDENTLY_APPROVE_DIRECT_ACCOUNT_ROUNDING_UNDER_REVIEWED_DOCUMENTATION_V1'
      AND decision->'evidence'=scope AND decision->>'previewDigest'=preview_hash
      AND jsonb_typeof(decision->'issuedAtMs')='number' AND jsonb_typeof(decision->'expiresAtMs')='number'
      AND jsonb_typeof(decision->'generation')='number'
      AND (decision-ARRAY['kind','confirmation','evidence','previewDigest','generation','issuedAtMs','expiresAtMs'])='{}'::jsonb
      AND (decision->>'generation')::bigint=c.scope_generation
      AND issued>=c.approved_at AND issued BETWEEN clock_timestamp()-interval '10 seconds' AND clock_timestamp()
      AND expiry>clock_timestamp() AND expiry<=issued+interval '2 hours' AND expiry<=c.valid_until
      AND p_binding->>'documentationPolicyDigest' ~ '^[a-f0-9]{64}$'
      AND p_binding->'diagnostic'->>'receiptDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN NULL; END IF;

  review_hash:=encode(sha256(convert_to(p_decision,'UTF8')),'hex');
  INSERT INTO private.strata_direct_rounding_review_audit
    (account_id,scope_generation,review_record_digest,review_bytes)
    VALUES (c.account_id,c.scope_generation,review_hash,p_decision);
  IF prior.state='APPROVED' THEN
    UPDATE private.strata_direct_rounding_authority SET state='REVOKED',revoked_at=clock_timestamp()
      WHERE account_id=c.account_id AND owner_user_id=c.owner_user_id
      AND scope_generation=prior.scope_generation AND state='APPROVED' AND revoked_at IS NULL
      AND review_record_digest=prior.review_record_digest;
    IF NOT FOUND THEN RAISE EXCEPTION 'direct_review_generation_changed'; END IF;
  END IF;
  INSERT INTO private.strata_direct_rounding_authority
    (account_id,owner_user_id,scope_generation,documentation_policy_digest,execution_fingerprint,
     verification_fingerprint,state,review_record_digest,reviewed_by_user_id,issued_at,expires_at)
    VALUES (c.account_id,c.owner_user_id,c.scope_generation,p_binding->>'documentationPolicyDigest',
      pairing.execution,pairing.verification,'APPROVED',review_hash,actor,issued,expiry);
  SELECT jsonb_build_object('accountId',account_id,'generation',scope_generation,
      'expiresAtMs',floor(extract(epoch FROM expires_at)*1000),'reviewDigest',review_record_digest)
    INTO STRICT result FROM private.strata_direct_rounding_authority
    WHERE account_id=c.account_id AND owner_user_id=c.owner_user_id AND scope_generation=c.scope_generation
      AND documentation_policy_digest=p_binding->>'documentationPolicyDigest'
      AND execution_fingerprint=pairing.execution AND verification_fingerprint=pairing.verification
      AND state='APPROVED' AND review_record_digest=review_hash AND reviewed_by_user_id=actor
      AND issued_at=issued AND expires_at=expiry AND revoked_at IS NULL AND expires_at>clock_timestamp();
  RETURN result;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
  -- The exception block also rolls back any preceding writes on readback failure.
  RETURN NULL;
END
$gate$;
REVOKE ALL ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) FROM PUBLIC,anon,authenticated;
ALTER FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) OWNER TO strata_direct_review_writer;
COMMIT;
