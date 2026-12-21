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
