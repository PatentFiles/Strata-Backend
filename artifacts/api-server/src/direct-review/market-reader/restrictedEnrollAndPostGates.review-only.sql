-- Review-only, requires the reviewed probe roles after private table foundation.
-- No provider credentials, no broad application grants, no account mutation
-- endpoint. PostgreSQL FOR SHARE needs UPDATE privilege, confined to NOLOGIN
-- definers which cannot be assumed by the sole public-facing runtime login.
CREATE ROLE strata_reader_enroll_gate_definer_v1 NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE strata_reader_post_gate_definer_v1 NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA private TO strata_reader_enroll_gate_definer_v1,strata_reader_post_gate_definer_v1;
GRANT SELECT (id,owner_user_id,subaccount,exchange_index,key_fingerprint),
      UPDATE (id) ON public.v13_production_account TO strata_reader_enroll_gate_definer_v1,strata_reader_post_gate_definer_v1;

GRANT SELECT ON private.strata_reader_enrollment_grants_v1 TO strata_reader_enroll_gate_definer_v1,strata_reader_post_gate_definer_v1;
GRANT UPDATE (consumed_at) ON private.strata_reader_enrollment_grants_v1 TO strata_reader_enroll_gate_definer_v1,strata_reader_post_gate_definer_v1;
CREATE POLICY reader_enroll_gate_select_v1 ON private.strata_reader_enrollment_grants_v1
 FOR SELECT TO strata_reader_enroll_gate_definer_v1,strata_reader_post_gate_definer_v1
 USING (purpose='KALSHI_MARKET_READER_ENROLLMENT' AND orders_disabled);
CREATE POLICY reader_enroll_gate_consume_v1 ON private.strata_reader_enrollment_grants_v1
 FOR UPDATE TO strata_reader_enroll_gate_definer_v1
 USING (purpose='KALSHI_MARKET_READER_ENROLLMENT' AND orders_disabled AND consumed_at IS NULL)
 WITH CHECK (purpose='KALSHI_MARKET_READER_ENROLLMENT' AND orders_disabled AND consumed_at IS NOT NULL);

CREATE POLICY reader_post_gate_enroll_lock_v1 ON private.strata_reader_enrollment_grants_v1
 FOR UPDATE TO strata_reader_post_gate_definer_v1
 USING (purpose='KALSHI_MARKET_READER_ENROLLMENT' AND orders_disabled AND consumed_at IS NOT NULL)
 WITH CHECK (false);

GRANT SELECT ON private.strata_reader_provider_one_post_v1 TO strata_reader_post_gate_definer_v1;
GRANT UPDATE (outcome_unknown_at) ON private.strata_reader_provider_one_post_v1 TO strata_reader_post_gate_definer_v1;
CREATE POLICY reader_post_gate_select_v1 ON private.strata_reader_provider_one_post_v1
 FOR SELECT TO strata_reader_post_gate_definer_v1 USING (true);
CREATE POLICY reader_post_gate_unknown_v1 ON private.strata_reader_provider_one_post_v1
 FOR UPDATE TO strata_reader_post_gate_definer_v1
 USING (outcome_unknown_at IS NULL)
 WITH CHECK (outcome_unknown_at IS NOT NULL);

CREATE FUNCTION private.consume_reader_enrollment_guard_v1(
 p_ref text, p_owner uuid, p_session text, p_release text, p_ticker text, p_session_until timestamptz
) RETURNS TABLE(owner_id uuid,account_id text,subaccount integer,exchange_index integer,order_fingerprint text)
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $f$
 WITH locked AS MATERIALIZED (
   SELECT a.id,a.owner_user_id,a.subaccount,a.exchange_index,a.key_fingerprint
   FROM public.v13_production_account a
   JOIN private.strata_reader_enrollment_grants_v1 g ON g.account_id=a.id AND g.owner_id=a.owner_user_id
   WHERE session_user='strata_private_market_reader_runtime_v1'
     AND current_user='strata_reader_enroll_gate_definer_v1'
     AND g.reference=p_ref AND g.owner_id=p_owner AND g.session_digest=p_session
     AND g.release_sha=p_release AND g.ticker=p_ticker AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT'
     AND g.subaccount=a.subaccount AND g.exchange_index=a.exchange_index AND g.order_fingerprint=a.key_fingerprint
   FOR SHARE OF a FOR UPDATE OF g
 )
 UPDATE private.strata_reader_enrollment_grants_v1 g SET consumed_at=pg_catalog.clock_timestamp()
 FROM locked
 WHERE g.reference=p_ref AND g.owner_id=p_owner AND g.session_digest=p_session AND g.release_sha=p_release
   AND g.ticker=p_ticker AND g.account_id=locked.id AND g.owner_id=locked.owner_user_id
   AND g.subaccount=locked.subaccount AND g.exchange_index=locked.exchange_index AND g.order_fingerprint=locked.key_fingerprint
   AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.orders_disabled
   AND g.revoked_at IS NULL AND g.consumed_at IS NULL
   AND g.expires_at>pg_catalog.clock_timestamp() AND p_session_until>pg_catalog.clock_timestamp()
 RETURNING g.owner_id,g.account_id,g.subaccount,g.exchange_index,g.order_fingerprint
 $f$;
ALTER FUNCTION private.consume_reader_enrollment_guard_v1(text,uuid,text,text,text,timestamptz)
 OWNER TO strata_reader_enroll_gate_definer_v1;
REVOKE ALL ON FUNCTION private.consume_reader_enrollment_guard_v1(text,uuid,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.consume_reader_enrollment_guard_v1(text,uuid,text,text,text,timestamptz)
 TO strata_private_market_reader_runtime_v1;

CREATE FUNCTION private.consume_reader_provider_post_guard_v1(
 p_ref text,p_owner uuid,p_account text,p_session text,p_release text,p_ticker text,
 p_subaccount integer,p_exchange integer,p_order_fingerprint text,p_public_key_fingerprint text,p_issuer_binding text,
 p_session_until timestamptz,p_post_until timestamptz
) RETURNS boolean
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $f$
 WITH account_locked AS MATERIALIZED (
   SELECT a.id,a.owner_user_id,a.subaccount,a.exchange_index,a.key_fingerprint
   FROM public.v13_production_account a
   WHERE session_user='strata_private_market_reader_runtime_v1'
     AND current_user='strata_reader_post_gate_definer_v1'
     AND a.id=p_account AND a.owner_user_id=p_owner AND a.subaccount=p_subaccount
     AND a.exchange_index=p_exchange AND a.key_fingerprint=p_order_fingerprint
   FOR SHARE OF a
 ), locked AS MATERIALIZED (
   SELECT a.* FROM account_locked a
   JOIN private.strata_reader_enrollment_grants_v1 g ON g.account_id=a.id AND g.owner_id=a.owner_user_id
   WHERE g.reference=p_ref AND g.session_digest=p_session AND g.release_sha=p_release AND g.ticker=p_ticker
     AND g.subaccount=a.subaccount AND g.exchange_index=a.exchange_index AND g.order_fingerprint=a.key_fingerprint
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.orders_disabled
     AND g.consumed_at IS NOT NULL AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
   FOR SHARE OF g
 ), consumed AS (
   UPDATE private.strata_reader_provider_one_post_v1 p
     SET outcome_unknown_at=pg_catalog.clock_timestamp()
   FROM locked
   WHERE p.request_ref=p_ref AND p.owner_id=p_owner AND p.account_id=p_account
     AND p.session_digest=p_session AND p.release_sha=p_release
     AND p.subaccount=p_subaccount AND p.exchange_index=p_exchange
     AND p.key_fingerprint=p_public_key_fingerprint AND p.issuer_binding=p_issuer_binding
     AND p.owner_id=locked.owner_user_id AND p.account_id=locked.id
     AND p.subaccount=locked.subaccount AND p.exchange_index=locked.exchange_index
     AND locked.key_fingerprint=p_order_fingerprint AND p.key_fingerprint<>locked.key_fingerprint
     AND p.revoked_at IS NULL AND p.outcome_unknown_at IS NULL
     AND p.valid_until=p_post_until AND p.valid_until>pg_catalog.clock_timestamp()
     AND p_session_until>pg_catalog.clock_timestamp()
   RETURNING 1
 ) SELECT EXISTS(SELECT 1 FROM consumed)
 $f$;
ALTER FUNCTION private.consume_reader_provider_post_guard_v1(text,uuid,text,text,text,text,integer,integer,text,text,text,timestamptz,timestamptz)
 OWNER TO strata_reader_post_gate_definer_v1;
REVOKE ALL ON FUNCTION private.consume_reader_provider_post_guard_v1(text,uuid,text,text,text,text,integer,integer,text,text,text,timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.consume_reader_provider_post_guard_v1(text,uuid,text,text,text,text,integer,integer,text,text,text,timestamptz,timestamptz)
 TO strata_private_market_reader_runtime_v1;
