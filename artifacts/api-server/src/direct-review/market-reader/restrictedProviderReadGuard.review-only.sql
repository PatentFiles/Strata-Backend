CREATE FUNCTION private.read_reader_provider_post_guard_v1(
 p_ref text,p_pub text,p_issuer text,p_release text,p_subaccount integer
) RETURNS TABLE(owner_id uuid,account_id text,session_digest text,valid_until timestamptz,
  exchange_index integer,ticker text,order_fingerprint text)
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $f$
 SELECT p.owner_id,p.account_id,p.session_digest,p.valid_until,p.exchange_index,g.ticker,g.order_fingerprint
 FROM private.strata_reader_provider_one_post_v1 p
 JOIN private.strata_reader_enrollment_grants_v1 g ON g.reference=p.request_ref AND g.owner_id=p.owner_id
   AND g.account_id=p.account_id AND g.session_digest=p.session_digest AND g.release_sha=p.release_sha
   AND g.subaccount=p.subaccount AND g.exchange_index=p.exchange_index
 JOIN public.v13_production_account a ON a.id=g.account_id AND a.owner_user_id=g.owner_id
   AND a.subaccount=g.subaccount AND a.exchange_index=g.exchange_index AND a.key_fingerprint=g.order_fingerprint
 WHERE session_user='strata_private_market_reader_runtime_v1'
   AND current_user='strata_reader_post_gate_definer_v1'
   AND p.request_ref=p_ref AND p.key_fingerprint=p_pub AND p.issuer_binding=p_issuer
   AND p.release_sha=p_release AND p.subaccount=p_subaccount AND p.key_fingerprint<>a.key_fingerprint
   AND p.revoked_at IS NULL AND p.outcome_unknown_at IS NULL AND p.valid_until>clock_timestamp()
   AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.orders_disabled
   AND g.consumed_at IS NOT NULL AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp()
 $f$;
ALTER FUNCTION private.read_reader_provider_post_guard_v1(text,text,text,text,integer)
 OWNER TO strata_reader_post_gate_definer_v1;
REVOKE ALL ON FUNCTION private.read_reader_provider_post_guard_v1(text,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.read_reader_provider_post_guard_v1(text,text,text,text,integer)
 TO strata_private_market_reader_runtime_v1;

-- Reconciliation observes an already consumed enrollment. Never relax the
-- pre-POST predicate above or return a credential reference or secret.
CREATE ROLE strata_reader_reconcile_definer_v1 NOLOGIN NOINHERIT NOSUPERUSER
 NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA private TO strata_reader_reconcile_definer_v1;
GRANT SELECT (id,owner_user_id,subaccount,exchange_index,key_fingerprint,kalshi_connection_id)
 ON public.v13_production_account TO strata_reader_reconcile_definer_v1;
GRANT SELECT (id,user_id,provider) ON public.financial_accounts TO strata_reader_reconcile_definer_v1;
GRANT SELECT (id,financial_account_id) ON private.provider_connections TO strata_reader_reconcile_definer_v1;
GRANT SELECT (owner_user_id,financial_account_id,provider_connection_id,role,revoked_at,verified_at,verification_reason,key_fingerprint)
 ON private.kalshi_connection_credentials TO strata_reader_reconcile_definer_v1;
GRANT SELECT ON private.strata_reader_enrollment_grants_v1,private.strata_reader_provider_one_post_v1
 TO strata_reader_reconcile_definer_v1;
CREATE POLICY reader_reconcile_enrollment_v1 ON private.strata_reader_enrollment_grants_v1
 FOR SELECT TO strata_reader_reconcile_definer_v1 USING
 (purpose='KALSHI_MARKET_READER_ENROLLMENT' AND orders_disabled AND consumed_at IS NOT NULL AND revoked_at IS NULL);
CREATE POLICY reader_reconcile_post_v1 ON private.strata_reader_provider_one_post_v1
 FOR SELECT TO strata_reader_reconcile_definer_v1 USING (outcome_unknown_at IS NOT NULL AND revoked_at IS NULL);

CREATE FUNCTION private.read_reader_reconciliation_guard_v1(
 p_ref text,p_owner uuid,p_session text,p_release text,p_ticker text,p_issuer text,p_session_until timestamptz
) RETURNS TABLE(account_id text,subaccount integer,exchange_index integer,order_fingerprint text,
 public_fingerprint text,revision text)
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $f$
 SELECT g.account_id,g.subaccount,g.exchange_index,g.order_fingerprint,p.key_fingerprint,
   pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
     g.xmin::text,p.xmin::text,fa.id,pc.id,extract(epoch from c.verified_at),
     extract(epoch from g.consumed_at),extract(epoch from p.outcome_unknown_at))::text,'UTF8')),'hex')
 FROM private.strata_reader_enrollment_grants_v1 g
 JOIN private.strata_reader_provider_one_post_v1 p ON p.request_ref=g.reference
  AND p.owner_id=g.owner_id AND p.account_id=g.account_id AND p.session_digest=g.session_digest
  AND p.release_sha=g.release_sha AND p.subaccount=g.subaccount AND p.exchange_index=g.exchange_index
 JOIN public.v13_production_account a ON a.id=g.account_id AND a.owner_user_id=g.owner_id
  AND a.subaccount=g.subaccount AND a.exchange_index=g.exchange_index AND a.key_fingerprint=g.order_fingerprint
 JOIN public.financial_accounts fa ON fa.id=a.kalshi_connection_id AND fa.user_id=g.owner_id AND fa.provider='kalshi'
 JOIN private.provider_connections pc ON pc.financial_account_id=fa.id
 JOIN private.kalshi_connection_credentials c ON c.owner_user_id=g.owner_id AND c.financial_account_id=fa.id
  AND c.provider_connection_id=pc.id AND c.role='restricted_execution' AND c.revoked_at IS NULL
  AND c.verified_at IS NOT NULL AND c.verification_reason='credential_verified'
 WHERE session_user='strata_private_market_reader_runtime_v1'
   AND current_user='strata_reader_reconcile_definer_v1'
   AND g.reference=p_ref AND g.owner_id=p_owner AND g.session_digest=p_session
   AND g.release_sha=p_release AND g.ticker=p_ticker AND p.issuer_binding=p_issuer
   AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.orders_disabled
   AND g.revoked_at IS NULL AND p.revoked_at IS NULL AND g.consumed_at IS NOT NULL
   AND g.consumed_at<=p.outcome_unknown_at AND p.outcome_unknown_at<=clock_timestamp()
   AND g.expires_at>clock_timestamp() AND p.valid_until>clock_timestamp() AND p_session_until>clock_timestamp()
   -- A second active credential must not disappear behind the fingerprint filter.
   AND 1=(SELECT pg_catalog.count(*) FROM private.kalshi_connection_credentials candidate
           WHERE candidate.owner_user_id=g.owner_id AND candidate.financial_account_id=fa.id
             AND candidate.role='restricted_execution' AND candidate.revoked_at IS NULL)
   AND c.key_fingerprint=g.order_fingerprint AND c.verified_at<=g.consumed_at
   AND p.key_fingerprint<>g.order_fingerprint
 LIMIT 2
 $f$;
ALTER FUNCTION private.read_reader_reconciliation_guard_v1(text,uuid,text,text,text,text,timestamptz)
 OWNER TO strata_reader_reconcile_definer_v1;
REVOKE ALL ON FUNCTION private.read_reader_reconciliation_guard_v1(text,uuid,text,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.read_reader_reconciliation_guard_v1(text,uuid,text,text,text,text,timestamptz)
 TO strata_private_market_reader_runtime_v1;
