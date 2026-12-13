-- The operator sets the non-secret account selector privately in this session.
-- No keys, fingerprints, owner identities or decisions are supplied to the plan.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
SELECT pg_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0));
DO $bind$
DECLARE
  target text:=current_setting('strata.direct_review_account',true);
  slot uuid:='@@SLOT@@';
  deadline timestamptz:='@@UNTIL@@';
  binding jsonb:=$binding$@@BINDING@@$binding$::jsonb;
  diagnostic jsonb:=binding->'diagnostic';
  row_data record;
  existing private.strata_direct_review_custody_v1%ROWTYPE;
  receipt text;
BEGIN
  IF current_user<>'postgres' OR current_user<>session_user OR target IS NULL
     OR target !~ '^strata-account-[0-9a-f]{24}$' OR deadline<=clock_timestamp()
     OR obj_description('private.protect_direct_review_provenance_v1()'::regprocedure,'pg_proc')
       IS DISTINCT FROM 'strata-owner-plan:@@INSTALL_DIGEST@@' THEN
    RAISE EXCEPTION 'owner_binding_input_refused'; END IF;
  SELECT a.owner_user_id AS owner,a.kalshi_connection_id AS financial,e.provider_connection_id AS provider,
     e.key_fingerprint AS execution,v.key_fingerprint AS verification INTO STRICT row_data
    FROM public.v13_production_account a JOIN private.kalshi_connection_credentials e
    ON e.owner_user_id=a.owner_user_id AND e.financial_account_id=a.kalshi_connection_id
      AND e.role='restricted_execution' AND e.verified_at<=clock_timestamp() AND e.revoked_at IS NULL
      AND e.verification_reason='credential_verified' AND a.key_fingerprint=e.key_fingerprint
    JOIN private.kalshi_connection_credentials v
    ON v.owner_user_id=a.owner_user_id AND v.financial_account_id=a.kalshi_connection_id
      AND v.role='verification' AND v.verified_at<=clock_timestamp() AND v.revoked_at IS NULL
      AND v.verification_reason='credential_verified' AND v.provider_connection_id=e.provider_connection_id
      AND v.key_fingerprint<>e.key_fingerprint
    JOIN private.strata_runtime_auth_user_v1 u ON u.id=a.owner_user_id
      AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=clock_timestamp())
    WHERE a.id=target AND a.commissioned AND a.subaccount=1 AND a.exchange_index=2
      AND a.id='strata-account-'||left(encode(sha256(convert_to('strata:v13:'||e.provider_connection_id::text||':1:2','UTF8')),'hex'),24)
    FOR SHARE OF a,e,v,u;
  receipt:=format(
    '{"kind":"DIRECT_SCOPE_REVIEW_ONLY_V1","executionAuthority":"NONE","accountId":%s,"subaccount":1,"exchangeIndex":2,"executionFingerprint":%s,"verificationFingerprint":%s,"observedAtMs":%s,"ok":true,"balanceResponseDigest":%s,"keyMetadataDigest":%s}',
    to_json(target),to_json(row_data.execution),to_json(row_data.verification),
    (diagnostic->>'observedAtMs')::bigint,to_json(diagnostic->>'balanceResponseDigest'),to_json(diagnostic->>'keyMetadataDigest'));
  IF (encode(sha256(convert_to(receipt,'UTF8')),'hex')=diagnostic->>'receiptDigest' AND
      (diagnostic->>'observedAtMs')::bigint BETWEEN 1 AND floor(extract(epoch FROM clock_timestamp())*1000))
      IS NOT TRUE THEN RAISE EXCEPTION 'owner_binding_receipt_refused'; END IF;
  SELECT * INTO existing FROM private.strata_direct_review_custody_v1 WHERE id=slot FOR UPDATE;
  IF FOUND THEN
    IF (existing.revoked_at IS NULL AND existing.service_binding=binding AND existing.account_id=target
        AND existing.owner_user_id=row_data.owner AND existing.financial_account_id=row_data.financial
        AND existing.provider_connection_id=row_data.provider AND existing.execution_fingerprint=row_data.execution
        AND existing.verification_fingerprint=row_data.verification AND existing.valid_until=deadline)
        IS NOT TRUE THEN RAISE EXCEPTION 'owner_binding_drift'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM private.strata_direct_review_custody_v1 WHERE account_id=target AND revoked_at IS NULL)
      THEN RAISE EXCEPTION 'owner_binding_conflict'; END IF;
    INSERT INTO private.strata_direct_review_custody_v1
      (id,service_binding,account_id,owner_user_id,financial_account_id,provider_connection_id,
       execution_fingerprint,verification_fingerprint,configured_at,valid_until)
      VALUES(slot,binding,target,row_data.owner,row_data.financial,row_data.provider,
        row_data.execution,row_data.verification,clock_timestamp(),deadline);
  END IF;
EXCEPTION WHEN no_data_found OR too_many_rows THEN RAISE EXCEPTION 'owner_binding_scope_refused';
END
$bind$;
COMMIT;
