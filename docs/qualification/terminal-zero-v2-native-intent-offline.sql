-- Disposable PostgreSQL only. No role grants, invocation from production, or order authority.
BEGIN;
DO $$
BEGIN
 IF current_user <> 'v13_test' OR current_database() !~ '^v13_disposable_[0-9]+$'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
 THEN RAISE EXCEPTION 'native_v2_rehearsal_requires_loopback'; END IF;
END $$;
ALTER TABLE public.v13_production_intent
 ADD COLUMN recross_v2_source_id uuid REFERENCES strata_terminal_zero_candidate.verified_v2_source(id),
 ADD COLUMN recross_v2_original_intent_id text REFERENCES public.v13_production_intent(id);
-- The existing legacy source/evaluation disjunction is preserved literally.
-- Both existing FK constraints, all V1 triggers and unique indexes remain.
ALTER TABLE public.v13_production_intent DROP CONSTRAINT v13_production_entry_source;
ALTER TABLE public.v13_production_intent ADD CONSTRAINT v13_production_entry_source CHECK (
 (recross_v2_source_id IS NULL AND recross_v2_original_intent_id IS NULL AND (
   (kind='ENTRY' AND num_nonnulls(evaluation_id,direct_source_id)=1 AND crossing_key IS NOT NULL AND parent_id IS NULL)
    OR (kind='EXIT' AND parent_id IS NOT NULL AND direct_source_id IS NULL)))
 OR (
   kind='ENTRY' AND parent_id IS NULL AND evaluation_id IS NULL AND direct_source_id IS NULL
   AND recross_v2_source_id IS NOT NULL AND recross_v2_original_intent_id IS NOT NULL
   AND id<>recross_v2_original_intent_id AND crossing_key=market||':recross-v2:'||recross_v2_original_intent_id
   AND NOT cancel_attempted AND exit_fee_micros=0 AND filled_hundredths=0
   AND (
    (decision->>'rehearsalLifecycle' IS NULL AND state='BLOCKED' AND terminal AND reserved_micros=0
     AND capability_digest=repeat('0',64))
     OR (decision->>'rehearsalLifecycle'='PREPARED_NO_WIRE' AND capability_digest~'^[a-f0-9]{64}$'
       AND capability_digest<>repeat('0',64) AND (
        (state='PREPARED' AND NOT terminal AND reserved_micros>0
         AND reserved_micros=(decision->'preflight'->>'plannedAllInCents')::numeric*10000
         AND reserved_micros<=(decision->>'configuredStakeCents')::numeric*10000)
         OR (state='BLOCKED' AND terminal AND reserved_micros=0)))
   )
   AND exchange_order_id IS NULL AND dispatch_at IS NULL
   AND client_order_id='no-wire-v2-'||id
   AND decision->>'executionAuthority'='NONE'
 ) IS TRUE
);
CREATE UNIQUE INDEX v13_recross_v2_one_native_market ON public.v13_production_intent(account_id,market)
 WHERE recross_v2_source_id IS NOT NULL;
CREATE UNIQUE INDEX v13_recross_v2_one_native_original ON public.v13_production_intent(recross_v2_original_intent_id)
 WHERE recross_v2_original_intent_id IS NOT NULL;
CREATE UNIQUE INDEX v13_recross_v2_one_native_source ON public.v13_production_intent(recross_v2_source_id)
 WHERE recross_v2_source_id IS NOT NULL;
CREATE FUNCTION strata_terminal_zero_candidate.guard_native_intent() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE a public.v13_production_account%ROWTYPE;
 s strata_terminal_zero_candidate.verified_v2_source%ROWTYPE;
 i public.v13_production_intent%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN
   IF OLD.recross_v2_source_id IS NOT NULL OR (TG_OP='UPDATE' AND NEW.recross_v2_source_id IS NOT NULL) THEN
    -- Only existing signed PREPARED expiry recovery may release the local
    -- reserve, and only when its no-post receipt was inserted in this same
    -- transaction. Irreversible BLOCKED rows can never change or convert.
    IF TG_OP='UPDATE' AND OLD.recross_v2_source_id IS NOT NULL
       AND OLD.decision->>'rehearsalLifecycle'='PREPARED_NO_WIRE' AND OLD.state='PREPARED' AND NOT OLD.terminal
       AND NEW.state='BLOCKED' AND NEW.terminal AND NEW.reserved_micros=0
       AND (to_jsonb(NEW)-ARRAY['state','terminal','reserved_micros'])=
           (to_jsonb(OLD)-ARRAY['state','terminal','reserved_micros'])
       AND EXISTS(SELECT 1 FROM public.v13_production_observation o WHERE o.account_id=OLD.account_id
         AND o.kind='PROVEN_NOT_POSTED' AND o.payload->>'id'=OLD.id
         AND o.payload->>'reason'='production_prepared_entry_expired'
         AND o.xmin=((pg_current_xact_id()::text::bigint % 4294967296)::text)::xid)
    THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'native_v2_review_intent_immutable';
   END IF;
   IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
 END IF;
 IF NEW.recross_v2_source_id IS NULL THEN RETURN NEW; END IF;
 IF current_user <> 'v13_test' OR current_database() !~ '^v13_disposable_[0-9]+$'
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
 THEN RAISE EXCEPTION 'native_v2_rehearsal_requires_loopback'; END IF;
 SELECT * INTO STRICT a FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 SELECT * INTO STRICT s FROM strata_terminal_zero_candidate.verified_v2_source WHERE id=NEW.recross_v2_source_id AND account_id=a.id;
 SELECT * INTO STRICT i FROM public.v13_production_intent WHERE id=NEW.recross_v2_original_intent_id AND account_id=a.id;
 IF (a.kill_switch OR NOT a.execution_enabled OR a.blocked_reason IS NOT NULL OR a.reserved_micros<>0
  OR s.market<>NEW.market OR i.market<>NEW.market OR s.original_intent_id<>i.id
  OR i.kind<>'ENTRY' OR i.state<>'TERMINAL' OR NOT i.terminal OR i.exchange_order_id IS NULL OR i.filled_hundredths<>0
  OR i.reserved_micros<>0 OR NEW.policy_hash<>i.policy_hash
  OR s.body->>'ownerId' IS DISTINCT FROM a.owner_user_id::text OR s.body->>'policyHash' IS DISTINCT FROM NEW.policy_hash
  OR s.body->>'executionAuthority' IS DISTINCT FROM 'NONE'
  OR NEW.request->>'clientOrderId' IS DISTINCT FROM NEW.client_order_id
  OR NEW.request->>'market' IS DISTINCT FROM NEW.market
  OR NEW.request->>'side' IS DISTINCT FROM NEW.side
  OR NEW.request->>'action' IS DISTINCT FROM 'BUY'
  OR (NEW.state='PREPARED' AND NEW.decision->>'rehearsalLifecycle' IS DISTINCT FROM 'PREPARED_NO_WIRE')
  OR (NEW.state='BLOCKED' AND NEW.decision->>'rehearsalLifecycle' IS NOT NULL)
  OR (NEW.request->>'limitMicros')::numeric > (s.body->>'entryOffer')::numeric*1000000
  OR NOT EXISTS(SELECT 1 FROM private.kalshi_account_worker_lease l WHERE l.execution_account_id=a.id
    AND l.owner_user_id=a.owner_user_id AND l.holder_id=s.body->>'holderId' AND l.fencing_token=s.fencing_token
    AND l.credential_fingerprint=a.key_fingerprint AND l.state='owned' AND l.arm_requested AND NOT l.account_kill
    AND l.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp() FOR SHARE)
  OR EXISTS(SELECT 1 FROM strata_terminal_zero_candidate.verified_v2_source n WHERE n.previous_source_id=s.id)
  OR EXISTS(SELECT 1 FROM strata_terminal_zero_candidate.prepare_claim c WHERE c.account_id=a.id AND c.market=NEW.market)
  OR EXISTS(SELECT 1 FROM strata_terminal_zero_candidate.claim c WHERE c.account_id=a.id AND c.market=NEW.market)
 ) IS DISTINCT FROM FALSE THEN RAISE EXCEPTION 'native_v2_review_scope_refused'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_v2_review_intent_guard BEFORE INSERT OR UPDATE OR DELETE ON public.v13_production_intent
 FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.guard_native_intent();
CREATE FUNCTION strata_terminal_zero_candidate.prevent_mixed_native_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.v13_production_intent i WHERE i.account_id=NEW.account_id AND i.market=NEW.market
   AND i.recross_v2_source_id IS NOT NULL) THEN RAISE EXCEPTION 'native_v2_review_claim_already_used'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER native_v2_no_second_shadow_claim BEFORE INSERT ON strata_terminal_zero_candidate.prepare_claim
 FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.prevent_mixed_native_claim();
CREATE TRIGGER native_v2_no_second_durable_review_claim BEFORE INSERT ON strata_terminal_zero_candidate.claim
 FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.prevent_mixed_native_claim();
REVOKE ALL ON FUNCTION strata_terminal_zero_candidate.guard_native_intent(),strata_terminal_zero_candidate.prevent_mixed_native_claim() FROM PUBLIC;
COMMIT;
