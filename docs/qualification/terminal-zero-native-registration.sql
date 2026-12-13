-- Review candidate only. No grants, boot migration, activation or review-row conversion.
-- Apply separately only after independent review of the exact worker release.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='10s';
-- Preserve the V1 identity check verbatim as one arm. Refuse schema drift,
-- including an installation missing the original price-refusal guards.
DO $schema$
DECLARE key_check name;
BEGIN
  IF to_regprocedure('private.strata_price_retry_scope_valid(text,jsonb)') IS NULL OR
     NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.strata_direct_entry_source'::regclass
       AND tgname='strata_direct_price_source_guard' AND tgenabled IN ('O','A')) THEN
    RAISE EXCEPTION 'native_recross_requires_guarded_first_source';
  END IF;
  SELECT conname INTO STRICT key_check FROM pg_constraint
    WHERE conrelid='public.strata_direct_entry_source'::regclass AND contype='c' AND convalidated
    AND pg_get_expr(conbin,conrelid)='(crossing_key = (market_ticker || '':first''::text))';
  EXECUTE format('ALTER TABLE public.strata_direct_entry_source DROP CONSTRAINT %I',key_check);
END
$schema$;
ALTER TABLE public.strata_direct_entry_source ADD CONSTRAINT strata_direct_crossing_identity CHECK (
  (crossing_key=market_ticker||':first' AND NOT (evidence_bytes::jsonb->'source' ? 'native_zero')) OR
  (crossing_key=market_ticker||':brti-zero:1' AND entry_generation=1 AND
    (evidence_bytes::jsonb#>>'{source,native_zero,kind}'='NATIVE_BRTI_ZERO_V1') IS TRUE)
);
CREATE UNIQUE INDEX strata_one_native_zero_per_market ON public.strata_direct_entry_source(account_id,market_ticker)
  WHERE crossing_key=market_ticker||':brti-zero:1';

CREATE FUNCTION private.strata_native_zero_source_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
DECLARE e jsonb; s jsonb; z jsonb; pin jsonb;
BEGIN
  IF NEW.crossing_key=NEW.market_ticker||':first' THEN RETURN NEW; END IF;
  e:=NEW.evidence_bytes::jsonb; s:=e->'source'; z:=s->'native_zero'; pin:=s->'worker_pin';
  -- Same lock order as worker PREPARE. This function confers no authority.
  PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
  IF NOT FOUND OR (NEW.crossing_key=NEW.market_ticker||':brti-zero:1' AND NEW.entry_generation=1
    AND e->>'environment'='LIVE_OBSERVATION' AND e->>'evaluation'=NEW.id AND e->>'account'=NEW.account_id
    AND NOT e?'priceRetryProtocol' AND NOT s?'price_retry_of' AND NOT s?'bot_strategy_id'
    AND s->>'crossing_key'=NEW.crossing_key AND s->>'id'=NEW.id AND s->>'market_ticker'=NEW.market_ticker
    AND s->>'account_id'=NEW.account_id AND s->>'fresh_cross'='true' AND s->>'qualifying_trigger'='true'
    AND z->>'kind'='NATIVE_BRTI_ZERO_V1' AND z->>'beforeId'<>z->>'currentId'
    AND z#>>'{previous,generation}'=s#>>'{brti,generation}' AND z#>>'{previous,continuity}'=s#>>'{brti,continuity}'
    AND z#>>'{previous,sid}'=s#>>'{brti,sid}' AND (z#>>'{previous,seq}')::bigint<(s#>>'{brti,seq}')::bigint
    AND NEW.observed_at<=clock_timestamp() AND NEW.oldest_source_at>=clock_timestamp()-interval '5 seconds'
    AND NEW.closes_at>clock_timestamp() AND private.strata_price_retry_scope_valid(NEW.account_id,pin)
  ) IS NOT TRUE THEN RAISE EXCEPTION 'native_recross_source_unverified'; END IF;
  PERFORM 1 FROM public.v13_production_account a
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
    JOIN public.v13_production_intent i ON i.account_id=a.id AND i.id=z->>'originalId'
    JOIN public.strata_direct_entry_source first ON first.id=i.direct_source_id AND first.account_id=i.account_id
    JOIN public.v13_production_observation q ON q.id=z->>'beforeId' AND q.account_id=a.id
    JOIN public.v13_production_observation r ON r.id=z->>'currentId' AND r.account_id=a.id
    WHERE a.id=NEW.account_id AND a.owner_user_id::text=e->>'owner' AND a.owner_user_id::text=s->>'owner_user_id'
      AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1' AND a.owner_held_policy->>'policyHash'=p.policy_hash
      AND p.state='APPROVED' AND p.policy_hash=z->>'policyHash' AND p.capital_limit_cents=4500
      AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500 AND i.policy_hash=p.policy_hash
      AND i.kind='ENTRY' AND i.state='TERMINAL' AND i.terminal AND i.market=NEW.market_ticker
      AND i.exchange_order_id=z->>'orderId' AND i.filled_hundredths=0 AND i.reserved_micros=0
      AND i.request->>'action'='BUY' AND i.request->>'timeInForce'='IOC' AND NOT i.cancel_attempted
      AND first.crossing_key=i.market||':first' AND first.entry_generation=1 AND first.closes_at=NEW.closes_at
      AND first.evidence_bytes::jsonb->'source'=i.decision->'source' AND first.id<>NEW.id
      AND first.evidence_bytes::jsonb#>>'{source,worker_pin,releaseSha}'=pin->>'releaseSha'
      AND q.kind='RECONCILIATION' AND r.kind='RECONCILIATION' AND q.observed_at>=i.dispatch_at
      AND q.observed_at<r.observed_at AND q.observed_at<NEW.oldest_source_at
      AND q.observed_at<to_timestamp((z#>>'{previous,sourceTimestampMs}')::bigint/1000.0)
      AND r.payload->>'fullSnapshotDigest'=a.evidence_digest AND r.observed_at>=clock_timestamp()-interval '5 seconds'
      AND NOT EXISTS(SELECT 1 FROM public.v13_production_intent j
        WHERE j.account_id=i.account_id AND j.market=i.market AND j.kind='ENTRY' AND j.id<>i.id);
  IF NOT FOUND THEN RAISE EXCEPTION 'native_recross_original_unverified'; END IF;
  RETURN NEW;
END
$fn$;
-- The existing direct price guard runs first and still owns generation numbering.
CREATE TRIGGER strata_native_zero_source_guard BEFORE INSERT ON public.strata_direct_entry_source
  FOR EACH ROW EXECUTE FUNCTION private.strata_native_zero_source_guard();

CREATE FUNCTION private.strata_native_zero_registered() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF NEW.crossing_key=NEW.market_ticker||':first' THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.v13_production_intent i
    JOIN public.v13_production_position p ON p.id=i.id AND p.account_id=i.account_id
    JOIN public.v13_production_account a ON a.id=i.account_id
    WHERE i.direct_source_id=NEW.id AND i.account_id=NEW.account_id AND i.market=NEW.market_ticker
      AND i.crossing_key=NEW.crossing_key AND i.decision->'source'=NEW.evidence_bytes::jsonb->'source'
      AND i.policy_hash=NEW.evidence_bytes::jsonb#>>'{source,native_zero,policyHash}'
      AND i.kind='ENTRY' AND i.evaluation_id IS NULL AND i.parent_id IS NULL AND i.state='PREPARED'
      AND NOT i.terminal AND i.filled_hundredths=0 AND i.dispatch_at IS NULL AND i.exchange_order_id IS NULL
      AND i.client_order_id='v13p-'||i.id AND i.capability_digest IS NOT NULL AND i.exit_fee_micros=0
      AND i.reserved_micros BETWEEN 1 AND 15000000 AND a.reserved_micros=i.reserved_micros
      AND p.market=i.market AND p.side=i.side AND p.quantity_hundredths=0 AND p.basis_micros=0;
  IF NOT FOUND THEN RAISE EXCEPTION 'native_recross_atomic_registration_missing'; END IF;
  RETURN NULL;
END
$fn$;
CREATE CONSTRAINT TRIGGER strata_native_zero_registered AFTER INSERT ON public.strata_direct_entry_source
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.crossing_key<>NEW.market_ticker||':first')
  EXECUTE FUNCTION private.strata_native_zero_registered();
REVOKE ALL ON FUNCTION private.strata_native_zero_source_guard(),private.strata_native_zero_registered()
  FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
