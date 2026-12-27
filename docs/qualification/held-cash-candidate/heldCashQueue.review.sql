-- Run in the same stopped SERIALIZABLE installation, immediately after heldMigration().
-- One empty wake-up per authenticated request. No server secret, bearer token or raw
-- session is placed in the request. NOTIFY is neither a credential nor evidence.
SET LOCAL search_path=pg_catalog;
DO $pre$
BEGIN
 IF (session_user='postgres' AND current_user=session_user AND current_setting('role')='none'
   AND current_setting('transaction_isolation')='serializable' AND current_setting('server_version_num')::int/10000=17
   AND current_setting('session_replication_role')='origin' AND NOT pg_is_in_recovery()
   AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
   AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolsuper AND rolname='supabase_admin')
   AND EXISTS(SELECT FROM pg_roles r WHERE r.oid=35527::oid AND r.rolname='strata_api_login_20261125'
       AND r.rolcanlogin AND r.rolinherit AND pg_has_role(r.oid,'strata_api_runtime','USAGE')
       AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
       AND NOT has_schema_privilege(r.oid,'private','CREATE')
       AND NOT has_any_column_privilege(r.oid,'private.strata_direct_review_custody_v1','INSERT,UPDATE'))
   AND NOT pg_has_role(session_user,'strata_direct_review_writer','SET')
   AND NOT pg_has_role(session_user,'strata_direct_review_writer','USAGE')
   AND NOT has_schema_privilege('strata_direct_review_writer','private','CREATE')
   AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure
     AND proowner='strata_champion_policy_writer'::regrole AND prosecdef
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='0b0bc1a74e4f9fbcb6ae2e0b5667789e35b6c510b0ac49b0dd9ea9e1588395c8')
   AND EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure
     AND proowner='strata_direct_review_writer'::regrole AND prosecdef
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f')
   AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='private'::regnamespace AND proname='strata_held_cash_queue_v1')
   AND pg_try_advisory_xact_lock(72521347))
   IS NOT TRUE THEN RAISE EXCEPTION 'cash_queue_installation_refused'; END IF;
END $pre$;

CREATE TABLE private.strata_held_cash_request_v1(
 nonce uuid PRIMARY KEY,custody uuid NOT NULL REFERENCES private.strata_direct_review_custody_v1(id),
 subject uuid NOT NULL,account text NOT NULL CHECK(account ~ '^strata-account-[a-f0-9]{24}$'),
 issuer_sha text NOT NULL CHECK(issuer_sha ~ '^[0-9a-f]{40}$'),
 issuer_source text NOT NULL CHECK(issuer_source ~ '^[0-9a-f]{64}$'),
 fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 session_digest text NOT NULL CHECK(session_digest ~ '^[0-9a-f]{64}$'),
 phase text NOT NULL, prior_revision bigint, prior_digest text,
 request_ms bigint NOT NULL,deadline_ms bigint NOT NULL CHECK(deadline_ms-request_ms BETWEEN 1 AND 15000),
 CHECK((phase='preview' AND prior_revision IS NULL AND prior_digest IS NULL) OR
  (phase='confirm' AND prior_revision IS NOT NULL AND prior_revision>0 AND prior_digest IS NOT NULL AND prior_digest ~ '^[a-f0-9]{64}$'))
);
CREATE INDEX strata_held_cash_request_lifetime_v1 ON private.strata_held_cash_request_v1(deadline_ms);
CREATE TABLE private.strata_held_cash_claim_v1(
 nonce uuid PRIMARY KEY REFERENCES private.strata_held_cash_request_v1(nonce),
 deployment uuid NOT NULL
);
CREATE TABLE private.strata_held_cash_reply_v1(
 nonce uuid PRIMARY KEY REFERENCES private.strata_held_cash_claim_v1(nonce),
 prior_revision bigint NOT NULL CHECK(prior_revision>0), account_revision bigint NOT NULL CHECK(account_revision=prior_revision+1),
 observed_ms bigint NOT NULL, cash_digest text NOT NULL CHECK(cash_digest ~ '^[0-9a-f]{64}$'),
 cash_micros bigint NOT NULL CHECK(cash_micros>=0)
);
CREATE FUNCTION private.strata_retain_held_cash_v1() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $retain$
BEGIN RAISE EXCEPTION 'held_cash_receipts_immutable'; END $retain$;
REVOKE ALL ON FUNCTION private.strata_retain_held_cash_v1() FROM PUBLIC;
DO $acl$
DECLARE rel text; grantee_name text;
BEGIN
 FOREACH rel IN ARRAY ARRAY['strata_held_cash_request_v1','strata_held_cash_claim_v1','strata_held_cash_reply_v1'] LOOP
   EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('REVOKE ALL ON TABLE private.%I FROM PUBLIC',rel);
   FOR grantee_name IN SELECT DISTINCT r.rolname FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    JOIN pg_roles r ON r.oid=a.grantee WHERE c.relnamespace='private'::regnamespace AND c.relname=rel AND r.oid<>c.relowner
   LOOP EXECUTE format('REVOKE ALL ON TABLE private.%I FROM %I',rel,grantee_name); END LOOP;
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON private.%I
      FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retain_held_cash_v1()',rel);
 END LOOP;
END $acl$;
CREATE POLICY issuer_request_create ON private.strata_held_cash_request_v1 FOR INSERT TO strata_direct_review_writer
 WITH CHECK(session_user='strata_direct_review_service' AND current_user='strata_direct_review_writer');
CREATE POLICY issuer_request_read ON private.strata_held_cash_request_v1 FOR SELECT TO strata_direct_review_writer
 USING(session_user='strata_direct_review_service' AND current_user='strata_direct_review_writer'
   AND floor(extract(epoch FROM clock_timestamp())*1000) BETWEEN request_ms AND deadline_ms-1);
CREATE POLICY issuer_reply_read ON private.strata_held_cash_reply_v1 FOR SELECT TO strata_direct_review_writer
 USING(session_user='strata_direct_review_service' AND current_user='strata_direct_review_writer'
    AND floor(extract(epoch FROM clock_timestamp())*1000)-observed_ms BETWEEN 0 AND 4999);
CREATE POLICY reader_request_read ON private.strata_held_cash_request_v1 FOR SELECT TO strata_api_login_20261125
 USING(session_user='strata_api_login_20261125' AND current_user=session_user AND current_setting('role')='none'
   AND session_user::regrole::oid=35527::oid AND current_setting('session_replication_role')='origin'
   AND floor(extract(epoch FROM clock_timestamp())*1000) BETWEEN request_ms AND deadline_ms-1);
CREATE POLICY reader_claim_create ON private.strata_held_cash_claim_v1 FOR INSERT TO strata_api_login_20261125
 WITH CHECK(current_setting('application_name')='strata-cash:'||deployment::text AND
   EXISTS(SELECT FROM private.strata_held_cash_request_v1 q WHERE q.nonce=strata_held_cash_claim_v1.nonce));
CREATE POLICY reader_claim_read ON private.strata_held_cash_claim_v1 FOR SELECT TO strata_api_login_20261125
 USING(EXISTS(SELECT FROM private.strata_held_cash_request_v1 q WHERE q.nonce=strata_held_cash_claim_v1.nonce));
-- Confirm that the reader already committed this exact signed cash projection.
-- Never let a guessed balance, an older preview or an uncommitted receipt pass.
CREATE POLICY reader_reply_create ON private.strata_held_cash_reply_v1 FOR INSERT TO strata_api_login_20261125
 WITH CHECK(floor(extract(epoch FROM clock_timestamp())*1000)-observed_ms BETWEEN 0 AND 4999
  AND EXISTS(SELECT FROM private.strata_held_cash_request_v1 q
   JOIN private.strata_held_cash_claim_v1 k USING(nonce)
   JOIN public.v13_production_account a ON a.id=q.account AND a.owner_user_id=q.subject AND a.key_fingerprint=q.fingerprint
   JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=q.account AND w.owner_user_id=q.subject
   WHERE q.nonce=strata_held_cash_reply_v1.nonce AND current_setting('application_name')='strata-cash:'||k.deployment::text
    AND q.request_ms<=strata_held_cash_reply_v1.observed_ms AND a.kill_switch AND NOT a.execution_enabled
    AND a.blocked_reason IS NULL AND a.reserved_micros=0 AND a.cash_precision_verified
    AND a.revision=strata_held_cash_reply_v1.account_revision AND a.cash_micros=strata_held_cash_reply_v1.cash_micros
    AND a.evidence_digest=strata_held_cash_reply_v1.cash_digest
    AND floor(extract(epoch FROM a.reconciled_at)*1000)=strata_held_cash_reply_v1.observed_ms
    AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
    AND (q.phase='preview' OR (q.prior_revision=strata_held_cash_reply_v1.prior_revision
      AND q.prior_digest<>strata_held_cash_reply_v1.cash_digest))));
GRANT SELECT(nonce,custody,subject,account,issuer_sha,issuer_source,fingerprint,session_digest,phase,prior_revision,prior_digest,request_ms,deadline_ms),INSERT(nonce,custody,subject,account,issuer_sha,issuer_source,fingerprint,session_digest,phase,prior_revision,prior_digest,request_ms,deadline_ms)
 ON private.strata_held_cash_request_v1 TO strata_direct_review_writer;
GRANT SELECT(nonce,prior_revision,account_revision,observed_ms,cash_digest,cash_micros) ON private.strata_held_cash_reply_v1 TO strata_direct_review_writer;
GRANT SELECT(nonce,custody,subject,account,issuer_sha,issuer_source,fingerprint,phase,prior_revision,prior_digest,request_ms,deadline_ms) ON private.strata_held_cash_request_v1 TO strata_api_login_20261125;
GRANT SELECT(nonce,deployment),INSERT(nonce,deployment) ON private.strata_held_cash_claim_v1 TO strata_api_login_20261125;
GRANT INSERT(nonce,prior_revision,account_revision,observed_ms,cash_digest,cash_micros) ON private.strata_held_cash_reply_v1 TO strata_api_login_20261125;

-- Temporary ownership transition confined to this installation transaction.
GRANT strata_direct_review_writer TO postgres WITH SET TRUE, INHERIT FALSE;
GRANT CREATE ON SCHEMA private TO strata_direct_review_writer;
SET LOCAL ROLE strata_direct_review_writer;
CREATE FUNCTION private.strata_held_cash_queue_v1(p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_input jsonb)
 RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog SET row_security=on
 AS $cash$DECLARE
 t timestamptz:=clock_timestamp(); ms bigint:=floor(extract(epoch FROM t)*1000);
 slot private.strata_direct_review_custody_v1%ROWTYPE;
 n uuid:=(p_input->>'nonce')::uuid; session_hash text:=p_input->>'sessionDigest';
 action text:=p_input->>'action'; until_ms bigint;
 q private.strata_held_cash_request_v1%ROWTYPE;
 r private.strata_held_cash_reply_v1%ROWTYPE;
BEGIN
 IF (session_user='strata_direct_review_service' AND current_user='strata_direct_review_writer'
   AND current_setting('role')='none' AND current_setting('session_replication_role')='origin'
   AND current_setting('transaction_isolation')='read committed' AND current_setting('row_security')='on'
   AND NOT pg_is_in_recovery() AND p_binding->>'mode'='OWNER_ONLY'
   AND p_binding->>'serviceId'='264f8ac0-fceb-44ce-89ca-febcf35ba30b'
   AND p_binding->>'projectId'='e254aec8-5b93-4938-b344-1020d5f854b4'
   AND p_binding->>'environmentId'='76dec66a-693b-41b3-9a28-70278bad6a8f'
   AND session_hash ~ '^[0-9a-f]{64}$' AND n IS NOT NULL AND action IN ('preview','confirm','read'))
   IS NOT TRUE THEN RAISE EXCEPTION 'cash_queue_scope_refused'; END IF;
 SELECT c.* INTO STRICT slot FROM private.strata_direct_review_custody_v1 c
 JOIN public.v13_production_account a ON a.id=c.account_id AND a.owner_user_id=c.owner_user_id
    AND a.key_fingerprint=c.execution_fingerprint AND a.commissioned AND a.kill_switch AND NOT a.execution_enabled
    AND a.blocked_reason IS NULL AND a.subaccount=1 AND a.exchange_index=2
    AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
 JOIN private.strata_runtime_auth_user_v1 u ON u.id=a.owner_user_id
    AND u.email_confirmed_at IS NOT NULL AND (u.banned_until IS NULL OR u.banned_until<=t)
 WHERE c.id=p_custody AND c.account_id=p_account AND c.owner_user_id=p_subject
   AND c.service_binding=p_binding AND c.configured_at<=t AND c.revoked_at IS NULL AND c.valid_until>t;
 IF action='read' THEN
   IF p_input<>jsonb_build_object('nonce',n,'action',action,'sessionDigest',session_hash)
   THEN RAISE EXCEPTION 'cash_queue_input_refused'; END IF;
   SELECT * INTO STRICT q FROM private.strata_held_cash_request_v1
     WHERE nonce=n AND custody=p_custody AND subject=p_subject AND account=p_account
       AND session_digest=session_hash AND issuer_sha=p_binding->>'issuerRevision'
       AND issuer_source=p_binding->>'issuerSourceDigest' AND deadline_ms>ms;
   SELECT * INTO r FROM private.strata_held_cash_reply_v1 WHERE nonce=n;
   IF NOT FOUND THEN RETURN jsonb_build_object('pending',true); END IF;
   IF (r.observed_ms BETWEEN q.request_ms AND ms AND ms-r.observed_ms<5000
     AND r.account_revision=r.prior_revision+1 AND (q.phase='preview' OR
       (r.prior_revision=q.prior_revision AND r.cash_digest<>q.prior_digest))) IS NOT TRUE
   THEN RAISE EXCEPTION 'cash_queue_response_refused'; END IF;
   RETURN jsonb_build_object('nonce',n,'owner',p_subject,'account',p_account,'sha',q.issuer_sha,
    'priorRevision',r.prior_revision::text,'accountRevision',r.account_revision::text,
    'signedAt',r.observed_ms,'signedCashDigest',r.cash_digest,'cashMicros',r.cash_micros::text,
    'reservedMicros','0','flat',true);
 END IF;
 IF (p_input=jsonb_build_object('nonce',n,'action',action,'sessionDigest',session_hash,
    'requestedAt',(p_input->>'requestedAt')::bigint,'deadline',(p_input->>'deadline')::bigint,
    'priorRevision',p_input->>'priorRevision','priorDigest',p_input->>'priorDigest')
    AND (p_input->>'requestedAt')::bigint BETWEEN ms-3000 AND ms
    AND (p_input->>'deadline')::bigint BETWEEN ms+1 AND (p_input->>'requestedAt')::bigint+15000)
   IS NOT TRUE THEN RAISE EXCEPTION 'cash_queue_input_refused'; END IF;
 until_ms:=least((p_input->>'deadline')::bigint,floor(extract(epoch FROM slot.valid_until)*1000)::bigint);
 IF until_ms<=ms OR NOT pg_try_advisory_xact_lock(hashtextextended('held-cash:'||p_account,0))
 THEN RAISE EXCEPTION 'cash_queue_busy'; END IF;
 IF EXISTS(SELECT FROM private.strata_held_cash_request_v1 a
   WHERE a.account=p_account AND a.deadline_ms>ms AND NOT EXISTS(
    SELECT FROM private.strata_held_cash_reply_v1 b WHERE b.nonce=a.nonce))
 THEN RAISE EXCEPTION 'cash_queue_busy'; END IF;
 INSERT INTO private.strata_held_cash_request_v1(nonce,custody,subject,account,issuer_sha,issuer_source,
   fingerprint,session_digest,phase,prior_revision,prior_digest,request_ms,deadline_ms)
 VALUES(n,p_custody,p_subject,p_account,p_binding->>'issuerRevision',p_binding->>'issuerSourceDigest',
   slot.execution_fingerprint,session_hash,action,(p_input->>'priorRevision')::bigint,
   p_input->>'priorDigest',(p_input->>'requestedAt')::bigint,until_ms);
 PERFORM pg_notify('strata_held_cash_v1','');
 RETURN jsonb_build_object('pending',true,'nonce',n,'deadline',until_ms);
END$cash$;
REVOKE ALL ON FUNCTION private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb) TO strata_direct_review_service;
RESET ROLE;
REVOKE CREATE ON SCHEMA private FROM strata_direct_review_writer;
REVOKE strata_direct_review_writer FROM postgres;
DO $verify$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid='private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure
   AND p.proowner='strata_direct_review_writer'::regrole AND p.prosecdef
   AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='7147cc7aad17402eb5c772a1457f60c69d95a5e085098188ef5a1cbd8dd1c059'
   AND has_function_privilege('strata_direct_review_service',p.oid,'EXECUTE')
   AND NOT EXISTS(SELECT FROM aclexplode(p.proacl) a WHERE a.grantee NOT IN
      (p.proowner,'strata_direct_review_service'::regrole)))
 OR EXISTS(SELECT FROM pg_roles WHERE NOT rolsuper AND rolname NOT IN ('strata_direct_review_writer','strata_direct_review_service')
     AND has_function_privilege(oid,'private.strata_held_cash_queue_v1(uuid,jsonb,uuid,text,jsonb)','EXECUTE'))
 OR pg_has_role(session_user,'strata_direct_review_writer','SET')
 OR pg_has_role(session_user,'strata_direct_review_writer','USAGE')
 OR has_schema_privilege('strata_direct_review_writer','private','CREATE')
 THEN RAISE EXCEPTION 'held_cash_transport_unverified'; END IF;
END $verify$;
