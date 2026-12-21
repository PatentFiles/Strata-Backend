-- Independent review candidate only. Not a release migration or a wiring change.
-- Role creation/grants permitted solely in a designated disposable test database.
CREATE ROLE strata_reader_probe_gate_definer_v1 NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE strata_private_market_reader_runtime_v1 LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA private TO strata_reader_probe_gate_definer_v1,strata_private_market_reader_runtime_v1;
GRANT SELECT (id,owner_user_id,subaccount,exchange_index,key_fingerprint),
      UPDATE (id) ON TABLE public.v13_production_account TO strata_reader_probe_gate_definer_v1;
-- UPDATE(id) is needed by PostgreSQL FOR SHARE; no public general query/UPDATE
-- API reaches this NOLOGIN role and it has no memberships.
GRANT SELECT ON TABLE private.strata_reader_probe_grants_v1 TO strata_reader_probe_gate_definer_v1;
GRANT UPDATE (consumed_at) ON TABLE private.strata_reader_probe_grants_v1 TO strata_reader_probe_gate_definer_v1;
CREATE POLICY reader_probe_gate_definer_read_v1 ON private.strata_reader_probe_grants_v1
 FOR SELECT TO strata_reader_probe_gate_definer_v1 USING (purpose='KALSHI_MARKET_READER_PROBE' AND orders_disabled);
CREATE POLICY reader_probe_gate_definer_consume_v1 ON private.strata_reader_probe_grants_v1
 FOR UPDATE TO strata_reader_probe_gate_definer_v1
 USING (purpose='KALSHI_MARKET_READER_PROBE' AND orders_disabled AND consumed_at IS NULL)
 WITH CHECK (purpose='KALSHI_MARKET_READER_PROBE' AND orders_disabled AND consumed_at IS NOT NULL);
CREATE FUNCTION private.consume_reader_probe_guard_v1(
 p_ref text, p_owner uuid, p_session text, p_release text, p_ticker text, p_session_until timestamptz
) RETURNS TABLE(owner_id uuid,account_id text,subaccount integer,exchange_index integer,order_fingerprint text)
 LANGUAGE sql SECURITY DEFINER
 SET search_path = pg_catalog
 AS $sql$
 WITH locked AS MATERIALIZED (
  SELECT a.id,a.owner_user_id,a.subaccount,a.exchange_index,a.key_fingerprint
  FROM public.v13_production_account a
  JOIN private.strata_reader_probe_grants_v1 g ON g.account_id=a.id AND g.owner_id=a.owner_user_id
  WHERE session_user='strata_private_market_reader_runtime_v1'
    AND current_user='strata_reader_probe_gate_definer_v1'
    AND g.reference=p_ref AND g.owner_id=p_owner AND g.session_digest=p_session
    AND g.release_sha=p_release AND g.ticker=p_ticker AND g.orders_disabled
    AND g.purpose='KALSHI_MARKET_READER_PROBE'
    AND g.subaccount=a.subaccount AND g.exchange_index=a.exchange_index
    AND g.order_fingerprint=a.key_fingerprint
  FOR SHARE OF a FOR UPDATE OF g
 )
 UPDATE private.strata_reader_probe_grants_v1 g
 SET consumed_at=pg_catalog.clock_timestamp()
 FROM locked
 WHERE g.reference=p_ref AND g.owner_id=p_owner AND g.session_digest=p_session
   AND g.release_sha=p_release AND g.ticker=p_ticker
   AND g.account_id=locked.id AND g.owner_id=locked.owner_user_id
   AND g.subaccount=locked.subaccount AND g.exchange_index=locked.exchange_index
   AND g.order_fingerprint=locked.key_fingerprint
   AND g.purpose='KALSHI_MARKET_READER_PROBE' AND g.orders_disabled
   AND g.revoked_at IS NULL AND g.consumed_at IS NULL
   AND g.expires_at>pg_catalog.clock_timestamp() AND p_session_until>pg_catalog.clock_timestamp()
 RETURNING g.owner_id,g.account_id,g.subaccount,g.exchange_index,g.order_fingerprint
 $sql$;
ALTER FUNCTION private.consume_reader_probe_guard_v1(text,uuid,text,text,text,timestamptz)
 OWNER TO strata_reader_probe_gate_definer_v1;
REVOKE ALL ON FUNCTION private.consume_reader_probe_guard_v1(text,uuid,text,text,text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.consume_reader_probe_guard_v1(text,uuid,text,text,text,timestamptz)
 TO strata_private_market_reader_runtime_v1;
