-- psql 17 on a dedicated empty PG17 cluster. No external sockets, provider
-- access, secrets, owner operations or order transport. Requires Unix socket.
\set ON_ERROR_STOP on
\getenv disabled STRATA_OFFLINE_ORDERS_DISABLED
\getenv live LIVE_EXECUTION_ENABLED
\getenv production V13_PRODUCTION_EXECUTION_ENABLED
\getenv forward FORWARD_TEST_PRODUCTION_WORKER_ENABLED
SELECT 1/((:'disabled'='true' AND :'live'='false' AND :'production'='false' AND :'forward'='false')::int);
DO $$
BEGIN
 IF current_database() !~ '^v13_disposable_[0-9]+$' OR current_user<>'v13_test'
 OR session_user<>current_user OR inet_server_addr() IS NOT NULL
 OR current_setting('listen_addresses')<>'' OR current_setting('server_version_num')::int/10000<>17
 OR to_regnamespace('private') IS NOT NULL THEN RAISE EXCEPTION 'host_disposable_required'; END IF;
END $$;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
\ir ../../../lib/strata/fixtures/ownerUnknownRecoveryPlatform.sql
\ir ../../../../../../lib/db/drizzle/0000_reviewed_release_schema.sql
\ir ../../../../../../lib/db/drizzle/0004_c52_entry_policy_and_configured_stake.sql
\ir ../../../../../../lib/db/drizzle/0009_v13_user_scoped_execution.sql
\ir ../../../../../../lib/db/drizzle/0012_kalshi_connection_credentials.sql
\ir ../reader-probe-grants.review-only.sql
\ir ../providerOnePost.review-only.sql
\ir ../restrictedReaderProbeGate.review-only.sql
\ir ../restrictedEnrollAndPostGates.review-only.sql
\ir ../restrictedProviderReadGuard.review-only.sql
\ir readerScopeRls.disposable.sql
\ir ../restrictedHostEvidence.review-only.sql

-- Run only in this empty synthetic cluster. No writer, vault reader or
-- issuer permissions are granted to the real restricted login in the fixture.
DO $$
DECLARE runtime name:='strata_private_market_reader_runtime_v1';
        definer name:='strata_reader_host_definer_v1'; rel regclass;
BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=definer AND
    (rolcanlogin OR rolsuper OR rolinherit OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
   OR EXISTS (SELECT 1 FROM pg_auth_members WHERE roleid=definer::regrole OR member=definer::regrole)
   OR has_column_privilege(definer,'private.kalshi_connection_credentials','vault_secret_id','SELECT')
   OR has_column_privilege(definer,'private.provider_connections','vault_secret_id','SELECT')
 THEN RAISE EXCEPTION 'host_not_restricted'; END IF;
 FOREACH rel IN ARRAY ARRAY[
   'private.strata_reader_host_issuer_v1'::regclass,'private.strata_reader_host_intent_v1'::regclass,
   'private.strata_reader_host_association_v1'::regclass,'private.strata_reader_host_target_v1'::regclass,
   'private.strata_reader_provider_one_post_v1'::regclass,'private.strata_reader_enrollment_grants_v1'::regclass,
   'private.strata_reader_probe_grants_v1'::regclass]
 LOOP
   IF NOT (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid=rel)
     OR has_table_privilege(runtime,rel,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR has_any_column_privilege(runtime,rel,'SELECT,UPDATE,INSERT,REFERENCES')
     OR has_any_column_privilege(definer,rel,'UPDATE,INSERT,REFERENCES')
     OR has_table_privilege(definer,rel,'UPDATE,INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   THEN RAISE EXCEPTION 'role_or_rls_drift'; END IF;
 END LOOP;
 IF has_function_privilege('authenticated','private.read_reader_host_issuer_v1(text,text)','EXECUTE')
    OR has_function_privilege('service_role',
       'private.read_reader_host_evidence_v1(text,uuid,text,text,text,text,timestamptz,text,text)','EXECUTE')
    OR has_function_privilege(runtime,'private.guard_reader_host_claim_v1()','EXECUTE')
 THEN RAISE EXCEPTION 'excess_access'; END IF;
END $$;

\connect - strata_private_market_reader_runtime_v1
SELECT 1/(count(*)=0)::int FROM private.read_reader_host_issuer_v1(repeat('c',64),repeat('e',40));
\connect - v13_test
INSERT INTO private.strata_reader_host_issuer_v1 VALUES
 (repeat('c',64),repeat('e',40),repeat('6',64),repeat('7',64),repeat('8',64),
  now()-interval '3s',now()+interval '3min',NULL);
DO $$
DECLARE id uuid; fa uuid; pc uuid; acc text; ref text;
BEGIN
 FOR i IN 1..4 LOOP
   id:=md5('local-reader-owner-'||i)::uuid;
   fa:=gen_random_uuid(); pc:=gen_random_uuid(); acc:='fixture-'||i;
   ref:=encode(sha256(convert_to('["'||id::text||'","'||acc||'"]','UTF8')),'hex');
   INSERT INTO auth.users(id) VALUES(id);
   INSERT INTO public.financial_accounts(id,user_id,provider) VALUES(fa,id,'kalshi');
   INSERT INTO private.provider_connections(id,financial_account_id) VALUES(pc,fa);
   WITH v AS (INSERT INTO vault.secrets DEFAULT VALUES RETURNING vault.secrets.id AS secret_id)
   INSERT INTO private.kalshi_connection_credentials(owner_user_id,financial_account_id,provider_connection_id,
       role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
     SELECT id,fa,pc,'restricted_execution',v.secret_id,repeat('a',64),now()-interval '4s','credential_verified' FROM v;
   INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,
       exchange_index,key_fingerprint,cash_micros,initial_cash_micros)
     VALUES(acc,id,fa,1,2,repeat('a',64),0,0);
   INSERT INTO private.strata_reader_enrollment_grants_v1 VALUES
     (ref,id,acc,repeat('b',64),repeat('e',40),'KXBTC15M-TESTX-00',1,2,repeat('a',64),
      'KALSHI_MARKET_READER_ENROLLMENT',true,now()+interval '3min',NULL,NULL);
   INSERT INTO private.strata_reader_probe_grants_v1 VALUES
     (ref,id,acc,repeat('b',64),repeat('e',40),'KXBTC15M-TESTX-00',1,2,repeat('a',64),
      'KALSHI_MARKET_READER_PROBE',true,now()+interval '3min',NULL,NULL);
 END LOOP;
END $$;

\connect - strata_private_market_reader_runtime_v1
BEGIN READ ONLY;
DO $$
DECLARE o uuid:=md5('local-reader-owner-1')::uuid;
 ref text:=encode(sha256(convert_to('["'||o::text||'","fixture-1"]','UTF8')),'hex');
 s text:=repeat('b',64); r text:=repeat('e',40); t text:='KXBTC15M-TESTX-00';
 issuer text:=repeat('c',64); until_at timestamptz:=now()+interval '1min'; x record;
BEGIN
 SELECT * INTO STRICT x FROM private.read_reader_host_issuer_v1(issuer,r);
 IF x.provisioning_fingerprint<>repeat('7',64) OR x.provisioning_id_digest<>repeat('8',64)
    OR EXISTS (SELECT 1 FROM private.read_reader_host_issuer_v1(issuer,repeat('d',40)))
 THEN RAISE EXCEPTION 'issuer_drift'; END IF;
 SELECT * INTO STRICT x FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,until_at,'stage',NULL);
 IF x.account_id<>'fixture-1' OR x.subaccount<>1 OR x.exchange_index<>2
   OR x.expires_at<>until_at OR x.order_fingerprint<>repeat('a',64)
   OR num_nonnulls(x.public_fingerprint,x.intent_digest,x.venue_key_ref,x.review_digest,x.target_digest)<>0
 THEN RAISE EXCEPTION 'stage_shape'; END IF;
 IF EXISTS (SELECT 1 FROM (VALUES
   (ref,md5('local-reader-owner-2')::uuid,s,r,t,issuer,until_at,'stage',NULL::text),
   (ref,o,repeat('8',64),r,t,issuer,until_at,'stage',NULL),
   (ref,o,s,repeat('d',40),t,issuer,until_at,'stage',NULL),
   (ref,o,s,r,'KXBTC15M-TESTY-00',issuer,until_at,'stage',NULL),
   (ref,o,s,r,t,repeat('5',64),until_at,'stage',NULL),
   (ref,o,s,r,t,issuer,now(),'stage',NULL),
   (ref,o,s,r,t,issuer,until_at,'stage',repeat('1',64)),
   (repeat('f',64),o,s,r,t,issuer,until_at,'stage',NULL),
   (ref,o,s,r,t,issuer,until_at,'enroll',NULL)
 ) v(a,b,c,d,e,f,g,h,i)
 CROSS JOIN LATERAL private.read_reader_host_evidence_v1(v.a,v.b,v.c,v.d,v.e,v.f,v.g,v.h,v.i))
 THEN RAISE EXCEPTION 'invalid_stage'; END IF;
END $$;
COMMIT;
\echo PASS empty issuer, role restrictions, exact stage and nine invalid scopes

\connect - v13_test
INSERT INTO private.strata_reader_provider_one_post_v1
 SELECT reference,repeat(right(account_id,1),64),repeat('c',64),owner_id,account_id,
   session_digest,release_sha,subaccount,exchange_index,expires_at,NULL,NULL
 FROM private.strata_reader_enrollment_grants_v1;
INSERT INTO private.strata_reader_host_intent_v1
 SELECT reference,repeat('c',64),release_sha,owner_id,account_id,session_digest,ticker,
   subaccount,exchange_index,order_fingerprint,repeat(right(account_id,1),64),
   encode(sha256(convert_to('intent-'||account_id,'UTF8')),'hex'),now(),expires_at,NULL,
   'SCOUT','314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
   floor(extract(epoch FROM now()))::bigint*1000 + CASE WHEN account_id='fixture-3' THEN 60000 ELSE -60000 END,
   floor(extract(epoch FROM now()))::bigint*1000 + CASE WHEN account_id='fixture-3' THEN 960000 ELSE 840000 END,
   25000,'YES',5200,27
 FROM private.strata_reader_enrollment_grants_v1 WHERE account_id<>'fixture-2';

\connect - strata_private_market_reader_runtime_v1
DO $$
DECLARE o uuid; ref text; fp text; x record; s text:=repeat('b',64); r text:=repeat('e',40);
 t text:='KXBTC15M-TESTX-00'; issuer text:=repeat('c',64); u timestamptz:=now()+interval '1min';
BEGIN
 FOR i IN 1..4 LOOP
   o:=md5('local-reader-owner-'||i)::uuid;
   ref:=encode(sha256(convert_to('["'||o::text||'","fixture-'||i||'"]','UTF8')),'hex');
   fp:=repeat(i::text,64);
   IF EXISTS(SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'stage',NULL))
   THEN RAISE EXCEPTION 'stage_replay'; END IF;
   IF (SELECT count(*) FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'enroll',NULL))
      <>(CASE WHEN i IN (2,3) THEN 0 ELSE 1 END)
   THEN RAISE EXCEPTION 'intent_cardinality'; END IF;
   -- Exercise the original SQL directly to verify the trigger cannot be
   -- skipped by omitting the host-side read (fixture 2 has no host intent).
   IF i IN (2,3) THEN
     BEGIN
       PERFORM * FROM private.consume_reader_enrollment_guard_v1(ref,o,s,r,t,u);
       RAISE EXCEPTION 'absent_or_future_terms_consumed';
     EXCEPTION WHEN raise_exception THEN
       IF SQLERRM<>'reader_grant_refused' THEN RAISE; END IF;
     END;
   ELSE
     SELECT * INTO STRICT x FROM private.consume_reader_enrollment_guard_v1(ref,o,s,r,t,u);
     SELECT * INTO STRICT x FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'post',fp);
     IF x.public_fingerprint<>fp OR x.venue_key_ref IS NOT NULL OR
        EXISTS(SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'post',repeat('d',64)))
     THEN RAISE EXCEPTION 'post_binding'; END IF;
   END IF;
 END LOOP;
END $$;
\connect - v13_test
SELECT 1/((count(*)=2 AND bool_and(consumed_at IS NULL))::int)
 FROM private.strata_reader_enrollment_grants_v1 WHERE account_id IN ('fixture-2','fixture-3');
UPDATE private.strata_reader_host_intent_v1 SET revoked_at=clock_timestamp() WHERE account_id='fixture-4';
\connect - strata_private_market_reader_runtime_v1
DO $$
DECLARE i int; o uuid; ref text; fp text; x record; won boolean; issuer text:=repeat('c',64);
BEGIN
 FOREACH i IN ARRAY ARRAY[4,1] LOOP
   o:=md5('local-reader-owner-'||i)::uuid;
   ref:=encode(sha256(convert_to('["'||o::text||'","fixture-'||i||'"]','UTF8')),'hex');
   fp:=repeat(i::text,64);
   SELECT * INTO STRICT x FROM private.read_reader_provider_post_guard_v1(ref,fp,issuer,repeat('e',40),1);
   BEGIN
     won:=private.consume_reader_provider_post_guard_v1(ref,o,x.account_id,x.session_digest,repeat('e',40),
       x.ticker,1,2,x.order_fingerprint,fp,issuer,now()+interval '60s',x.valid_until);
     IF i<>1 OR won IS DISTINCT FROM true THEN RAISE EXCEPTION 'claim_unexpected'; END IF;
   EXCEPTION WHEN raise_exception THEN
     IF i=1 OR SQLERRM<>'reader_host_claim_refused' THEN RAISE; END IF;
   END;
 END LOOP;
 IF private.consume_reader_provider_post_guard_v1(ref,o,x.account_id,x.session_digest,repeat('e',40),
   x.ticker,1,2,x.order_fingerprint,fp,issuer,now()+interval '60s',x.valid_until) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'double_claim'; END IF;
 IF EXISTS (SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,x.session_digest,repeat('e',40),
   x.ticker,issuer,now()+interval '60s','reconcile',fp)) THEN RAISE EXCEPTION 'inferred_association'; END IF;
END $$;
\echo PASS stage replay refused, absent and revoked intents blocked, exact claim once, no inferred association

\connect - v13_test
INSERT INTO private.strata_reader_host_association_v1
 SELECT request_ref,intent_digest,public_fingerprint,'synthetic-public-id',repeat('d',64),now(),valid_until,NULL
 FROM private.strata_reader_host_intent_v1 WHERE account_id='fixture-1';
DO $$
BEGIN
 BEGIN
  INSERT INTO private.strata_reader_host_target_v1
   SELECT request_ref,intent_digest,repeat('d',64),ticker,exchange_index,open_ms,close_ms,
    25000,'YES',5200,27,repeat('f',64),now(),valid_until,NULL
   FROM private.strata_reader_host_intent_v1 WHERE account_id='fixture-3';
  RAISE EXCEPTION 'cross_association_allowed';
 EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
\connect - strata_private_market_reader_runtime_v1
DO $$
DECLARE o uuid:=md5('local-reader-owner-1')::uuid;
 ref text:=encode(sha256(convert_to('["'||o::text||'","fixture-1"]','UTF8')),'hex');
 x record;
BEGIN
 SELECT * INTO STRICT x FROM private.read_reader_host_evidence_v1(ref,o,repeat('b',64),repeat('e',40),
  'KXBTC15M-TESTX-00',repeat('c',64),now()+interval '60s','reconcile',repeat('1',64));
 IF x.venue_key_ref IS DISTINCT FROM 'synthetic-public-id' OR x.review_digest IS DISTINCT FROM repeat('d',64)
    OR x.target_digest IS NOT NULL OR EXISTS (
      SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,repeat('b',64),repeat('e',40),
       'KXBTC15M-TESTX-00',repeat('c',64),now()+interval '60s','probe',repeat('1',64)))
 THEN RAISE EXCEPTION 'reconcile_or_missing_target'; END IF;
END $$;

\connect - v13_test
INSERT INTO private.strata_reader_host_target_v1
 SELECT request_ref,intent_digest,repeat('d',64),ticker,exchange_index,
  open_ms,close_ms,
  25000,'YES',5200,27,repeat('f',64),now(),valid_until,NULL
 FROM private.strata_reader_host_intent_v1 WHERE account_id='fixture-1';
DO $$
BEGIN
 BEGIN
   UPDATE private.strata_reader_host_target_v1 SET limit_ticks=5400;
   RAISE EXCEPTION 'rewritten_target';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'reader_host_evidence_immutable' THEN RAISE; END IF;
 END;
 BEGIN
   DELETE FROM private.strata_reader_host_association_v1;
   RAISE EXCEPTION 'lost_association';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'reader_host_evidence_immutable' THEN RAISE; END IF;
 END;
END $$;
\connect - strata_private_market_reader_runtime_v1
DO $$
DECLARE o uuid:=md5('local-reader-owner-1')::uuid;
 ref text:=encode(sha256(convert_to('["'||o::text||'","fixture-1"]','UTF8')),'hex');
 x record; fp text:=repeat('1',64); s text:=repeat('b',64); r text:=repeat('e',40);
 t text:='KXBTC15M-TESTX-00'; issuer text:=repeat('c',64); u timestamptz:=now()+interval '60s';
BEGIN
 SELECT * INTO STRICT x FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'probe',fp);
 IF x.target_digest IS DISTINCT FROM repeat('f',64) OR x.close_ms-x.open_ms<>900000
    OR x.strike<>25000 OR x.limit_ticks<>5200 OR x.side<>'YES' OR x.contracts<>27
    OR EXISTS (SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'probe_current',fp))
 THEN RAISE EXCEPTION 'target_or_early_current'; END IF;
 PERFORM * FROM private.consume_reader_probe_guard_v1(ref,o,s,r,t,u);
 SELECT * INTO STRICT x FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'probe_current',fp);
 IF EXISTS (SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'probe',fp))
    OR EXISTS (SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,s,r,t,issuer,u,'invented',fp))
    OR EXISTS (SELECT 1 FROM private.consume_reader_probe_guard_v1(ref,o,s,r,t,u))
 THEN RAISE EXCEPTION 'probe_replay'; END IF;
END $$;
\connect - v13_test
UPDATE private.strata_reader_host_association_v1 SET revoked_at=clock_timestamp();
DO $$
BEGIN
 BEGIN
   UPDATE private.strata_reader_host_association_v1 SET revoked_at=NULL;
   RAISE EXCEPTION 'revocation_undone';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'reader_host_evidence_immutable' THEN RAISE; END IF;
 END;
END $$;
\connect - strata_private_market_reader_runtime_v1
DO $$
DECLARE o uuid:=md5('local-reader-owner-1')::uuid;
 ref text:=encode(sha256(convert_to('["'||o::text||'","fixture-1"]','UTF8')),'hex');
BEGIN
 IF EXISTS(SELECT 1 FROM private.read_reader_host_evidence_v1(ref,o,repeat('b',64),repeat('e',40),
    'KXBTC15M-TESTX-00',repeat('c',64),now()+interval '60s','probe_current',repeat('1',64)))
 THEN RAISE EXCEPTION 'revoked_after_admit'; END IF;
END $$;
\connect - v13_test
SELECT 1/((count(*) FILTER (WHERE outcome_unknown_at IS NOT NULL)=1
           AND count(*) FILTER (WHERE account_id='fixture-1' AND outcome_unknown_at IS NOT NULL)=1)::int)
 FROM private.strata_reader_provider_one_post_v1;
SELECT 1/(count(*)=0)::int FROM public.v13_production_intent;
\echo PASS association and target checks, probe once, current only after admission, irreversibility and no orders
