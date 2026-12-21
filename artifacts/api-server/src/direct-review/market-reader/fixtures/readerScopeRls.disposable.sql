-- Disposable qualification only. No startup migration, role creation, membership,
-- bypass, table grants, signing privilege, or order-account writes.
-- Run after the five reader guard candidates. Reject mixed or partial installs.
BEGIN;
DO $guard$
BEGIN
 IF current_database() !~ '^v13_disposable_[0-9]+$' OR current_user<>'v13_test'
    OR (SELECT count(*) FROM pg_catalog.pg_class c WHERE c.oid IN (
     'public.v13_production_account'::regclass, 'public.financial_accounts'::regclass,
     'private.provider_connections'::regclass, 'private.kalshi_connection_credentials'::regclass
    ) AND c.relrowsecurity) <> 4
    OR (SELECT count(*) FROM pg_catalog.pg_roles r WHERE r.rolname IN (
      'strata_reader_probe_gate_definer_v1','strata_reader_enroll_gate_definer_v1',
      'strata_reader_post_gate_definer_v1','strata_reader_reconcile_definer_v1'
    ) AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolinherit OR
        r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m
        WHERE m.member=r.oid OR m.roleid=r.oid)) <> 4
 THEN RAISE EXCEPTION 'reader_disposable_isolated_rls_required'; END IF;
END $guard$;

-- Role-specific filters complement the fixed-function owner, AAL2 session,
-- build, ticker, expiry and one-use checks. The three FOR SHARE functions
-- also need UPDATE visibility. No new row passes their WITH CHECK.
CREATE POLICY reader_probe_account_read_v1 ON public.v13_production_account
 FOR SELECT TO strata_reader_probe_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_probe_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_probe_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_PROBE' AND g.consumed_at IS NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
 ));

CREATE POLICY reader_probe_account_lock_v1 ON public.v13_production_account
 FOR UPDATE TO strata_reader_probe_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_probe_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_probe_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_PROBE' AND g.consumed_at IS NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
 )) WITH CHECK (false);

CREATE POLICY reader_enroll_account_read_v1 ON public.v13_production_account
 FOR SELECT TO strata_reader_enroll_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_enroll_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.consumed_at IS NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
 ));

CREATE POLICY reader_enroll_account_lock_v1 ON public.v13_production_account
 FOR UPDATE TO strata_reader_enroll_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_enroll_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.consumed_at IS NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
 )) WITH CHECK (false);

CREATE POLICY reader_post_account_read_v1 ON public.v13_production_account
 FOR SELECT TO strata_reader_post_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_post_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.consumed_at IS NOT NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM private.strata_reader_provider_one_post_v1 p
       WHERE p.request_ref=g.reference AND p.owner_id=g.owner_id AND p.account_id=g.account_id
         AND p.session_digest=g.session_digest AND p.release_sha=g.release_sha
         AND p.subaccount=g.subaccount AND p.exchange_index=g.exchange_index
         AND p.key_fingerprint<>g.order_fingerprint AND p.revoked_at IS NULL
         AND p.valid_until>pg_catalog.clock_timestamp() AND p.outcome_unknown_at IS NULL
     )
 ));

CREATE POLICY reader_post_account_lock_v1 ON public.v13_production_account
 FOR UPDATE TO strata_reader_post_gate_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_post_gate_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.consumed_at IS NOT NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM private.strata_reader_provider_one_post_v1 p
       WHERE p.request_ref=g.reference AND p.owner_id=g.owner_id AND p.account_id=g.account_id
         AND p.session_digest=g.session_digest AND p.release_sha=g.release_sha
         AND p.subaccount=g.subaccount AND p.exchange_index=g.exchange_index
         AND p.key_fingerprint<>g.order_fingerprint AND p.revoked_at IS NULL
         AND p.valid_until>pg_catalog.clock_timestamp() AND p.outcome_unknown_at IS NULL
     )
 )) WITH CHECK (false);

CREATE POLICY reader_reconcile_account_read_v1 ON public.v13_production_account
 FOR SELECT TO strata_reader_reconcile_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
 AND current_user='strata_reader_reconcile_definer_v1'
 AND EXISTS (
   SELECT 1 FROM private.strata_reader_enrollment_grants_v1 g
   WHERE g.account_id=v13_production_account.id AND g.owner_id=v13_production_account.owner_user_id
     AND g.subaccount=v13_production_account.subaccount AND g.exchange_index=v13_production_account.exchange_index
     AND g.order_fingerprint=v13_production_account.key_fingerprint AND g.orders_disabled
     AND g.purpose='KALSHI_MARKET_READER_ENROLLMENT' AND g.consumed_at IS NOT NULL
     AND g.revoked_at IS NULL AND g.expires_at>pg_catalog.clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM private.strata_reader_provider_one_post_v1 p
       WHERE p.request_ref=g.reference AND p.owner_id=g.owner_id AND p.account_id=g.account_id
         AND p.session_digest=g.session_digest AND p.release_sha=g.release_sha
         AND p.subaccount=g.subaccount AND p.exchange_index=g.exchange_index
         AND p.key_fingerprint<>g.order_fingerprint AND p.revoked_at IS NULL
         AND p.valid_until>pg_catalog.clock_timestamp() AND p.outcome_unknown_at IS NOT NULL
     )
 ));

-- Reconciliation uses only the existing column-limited NOLOGIN definer.
-- Retain visibility of every active restricted credential for this owner/funding
-- link, including non-matching fingerprints, so ambiguous links fail closed.
CREATE POLICY reader_reconcile_funding_read_v1 ON public.financial_accounts
 FOR SELECT TO strata_reader_reconcile_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
  AND current_user='strata_reader_reconcile_definer_v1' AND provider='kalshi'
  AND EXISTS (SELECT 1 FROM public.v13_production_account a
     WHERE a.kalshi_connection_id=financial_accounts.id AND a.owner_user_id=financial_accounts.user_id));

CREATE POLICY reader_reconcile_provider_read_v1 ON private.provider_connections
 FOR SELECT TO strata_reader_reconcile_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
  AND current_user='strata_reader_reconcile_definer_v1' AND financial_account_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM public.v13_production_account a
     WHERE a.kalshi_connection_id=provider_connections.financial_account_id));

CREATE POLICY reader_reconcile_credential_read_v1 ON private.kalshi_connection_credentials
 FOR SELECT TO strata_reader_reconcile_definer_v1
 USING (session_user='strata_private_market_reader_runtime_v1'
  AND current_user='strata_reader_reconcile_definer_v1' AND role='restricted_execution' AND revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM public.v13_production_account a
     WHERE a.kalshi_connection_id=kalshi_connection_credentials.financial_account_id
       AND a.owner_user_id=kalshi_connection_credentials.owner_user_id));

COMMIT;
