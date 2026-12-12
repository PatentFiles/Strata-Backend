-- REVIEW CANDIDATE ONLY. Do not install in production; no role grants or boot hook.
-- The intent witness is irrevocably BLOCKED and cannot carry or mint a send capability.
CREATE SCHEMA strata_terminal_zero_candidate;
REVOKE ALL ON SCHEMA strata_terminal_zero_candidate FROM PUBLIC;
CREATE TABLE strata_terminal_zero_candidate.eligibility (
 account_id text NOT NULL REFERENCES public.v13_production_account(id),
 market text NOT NULL, owner_id uuid NOT NULL,
 policy_hash text NOT NULL, release_sha text NOT NULL, review_id uuid NOT NULL,
 enabled boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
 PRIMARY KEY (account_id,market)
);
CREATE TABLE strata_terminal_zero_candidate.claim (
 account_id text NOT NULL REFERENCES public.v13_production_account(id),
 market text NOT NULL, owner_id uuid NOT NULL,
 policy_hash text NOT NULL, release_sha text NOT NULL,
 review_id uuid NOT NULL, holder_id text NOT NULL, fencing_token bigint NOT NULL,
 original_intent_id text NOT NULL UNIQUE REFERENCES public.v13_production_intent(id),
 original_order_id text NOT NULL, original_snapshot_digest text NOT NULL,
 prior_reconciliation_id text NOT NULL REFERENCES public.v13_production_observation(id),
 reconciliation_id text NOT NULL REFERENCES public.v13_production_observation(id),
 intent_id text NOT NULL UNIQUE REFERENCES public.v13_production_intent(id) DEFERRABLE INITIALLY DEFERRED,
 later_crossing_id uuid NOT NULL UNIQUE, claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (account_id,market), CHECK (intent_id<>original_intent_id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA strata_terminal_zero_candidate FROM PUBLIC;
CREATE FUNCTION strata_terminal_zero_candidate.guard_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE a public.v13_production_account%ROWTYPE;
 l private.kalshi_account_worker_lease%ROWTYPE;
 e strata_terminal_zero_candidate.eligibility%ROWTYPE;
 o public.v13_production_observation%ROWTYPE;
 i public.v13_production_intent%ROWTYPE;
 t timestamptz;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'terminal_zero_candidate_claim_immutable'; END IF;
 SELECT * INTO STRICT a FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 SELECT * INTO STRICT l FROM private.kalshi_account_worker_lease WHERE execution_account_id=NEW.account_id FOR SHARE;
 SELECT * INTO STRICT e FROM strata_terminal_zero_candidate.eligibility WHERE account_id=NEW.account_id AND market=NEW.market FOR SHARE;
 SELECT * INTO STRICT o FROM public.v13_production_observation WHERE id=NEW.reconciliation_id AND account_id=NEW.account_id;
 SELECT * INTO STRICT i FROM public.v13_production_intent WHERE id=NEW.original_intent_id AND account_id=NEW.account_id;
 t:=clock_timestamp();
 IF a.owner_user_id IS DISTINCT FROM NEW.owner_id OR NOT a.execution_enabled OR a.kill_switch
 OR a.blocked_reason IS NOT NULL OR a.reserved_micros<>0
 OR l.owner_user_id<>NEW.owner_id OR l.holder_id<>NEW.holder_id OR l.fencing_token<>NEW.fencing_token
 OR l.state<>'owned' OR l.account_kill OR NOT l.arm_requested OR l.credential_fingerprint<>a.key_fingerprint
 OR l.heartbeat_at>t OR t-l.heartbeat_at>interval '5 seconds'
 OR NOT e.enabled OR e.owner_id<>NEW.owner_id OR e.policy_hash<>NEW.policy_hash OR e.release_sha<>NEW.release_sha
 OR e.review_id<>NEW.review_id OR e.expires_at<=t
 OR a.reconciled_at IS NULL OR a.reconciled_at>t OR t-a.reconciled_at>interval '5 seconds'
 OR a.evidence_digest IS DISTINCT FROM NEW.original_snapshot_digest
 OR o.kind<>'RECONCILIATION' OR o.payload->>'fullSnapshotDigest' IS DISTINCT FROM NEW.original_snapshot_digest
 OR o.payload->>'observedAtMs' IS DISTINCT FROM floor(extract(epoch FROM a.reconciled_at)*1000)::text
 OR o.payload->'authenticated' IS DISTINCT FROM 'true'::jsonb
 OR o.payload->'complete' IS DISTINCT FROM 'true'::jsonb
 OR o.payload->'cashExact' IS DISTINCT FROM 'true'::jsonb
 OR o.payload->'unexplainedCashActivity' IS DISTINCT FROM 'false'::jsonb
 OR o.payload->'counts'->'nonzeroPositions' IS DISTINCT FROM '0'::jsonb
 OR o.payload->'counts'->'nonterminalOrders' IS DISTINCT FROM '0'::jsonb
 OR i.kind<>'ENTRY' OR i.market<>NEW.market OR i.policy_hash<>NEW.policy_hash
 OR i.state<>'TERMINAL' OR NOT i.terminal OR i.filled_hundredths<>0 OR i.reserved_micros<>0
 OR i.cancel_attempted OR i.exchange_order_id IS DISTINCT FROM NEW.original_order_id
 OR NOT EXISTS (SELECT 1 FROM public.strata_direct_entry_source s WHERE s.id=i.direct_source_id
    AND s.account_id=i.account_id AND s.market_ticker=i.market AND s.entry_generation=1)
 OR NOT EXISTS (SELECT 1 FROM private.strata_live_decision_log_v1 d WHERE d.id=NEW.later_crossing_id
    AND d.execution_account_id=NEW.account_id AND d.owner_user_id=NEW.owner_id AND d.market_ticker=NEW.market
    AND d.release_commit_sha=NEW.release_sha AND d.policy_hash=NEW.policy_hash AND d.stage='OBSERVATION'
    AND d.reason_code='crossing_already_consumed' AND d.facts->'freshCross'='true'::jsonb
    AND d.facts->'qualifyingTrigger'='true'::jsonb AND d.observed_at<=t AND t-d.observed_at<=interval '5 seconds'
    AND EXISTS (SELECT 1 FROM public.v13_production_observation q WHERE q.id=NEW.prior_reconciliation_id
      AND q.account_id=NEW.account_id AND q.kind='RECONCILIATION' AND q.payload->'authenticated'='true'::jsonb
      AND q.payload->'complete'='true'::jsonb AND q.observed_at>=i.dispatch_at AND q.observed_at<d.observed_at))
 OR EXISTS (SELECT 1 FROM public.v13_production_intent WHERE id=NEW.intent_id)
 THEN RAISE EXCEPTION 'terminal_zero_candidate_gate_refused'; END IF;
 NEW.claimed_at:=t;
 RETURN NEW;
END $$;
CREATE TRIGGER terminal_zero_candidate_guard BEFORE INSERT OR UPDATE OR DELETE
 ON strata_terminal_zero_candidate.claim FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.guard_claim();


CREATE FUNCTION strata_terminal_zero_candidate.assert_intent_commit() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.v13_production_intent i
  WHERE i.id=NEW.intent_id AND i.account_id=NEW.account_id AND i.market=NEW.market
    AND i.policy_hash=NEW.policy_hash AND i.kind='ENTRY' AND i.state='BLOCKED' AND i.terminal
    AND i.cancel_attempted=false AND i.reserved_micros=0 AND i.filled_hundredths=0
    AND i.exchange_order_id IS NULL AND i.dispatch_at IS NULL
    AND i.xmin=((pg_current_xact_id()::text::bigint % 4294967296)::text)::xid
    AND i.crossing_key=NEW.market||':terminal-zero-candidate'
    AND i.decision->>'executionAuthority'='NONE'
    AND i.decision->>'originalIntentId'=NEW.original_intent_id
    AND i.decision->>'reconciliationId'=NEW.reconciliation_id
    AND i.decision->>'laterCrossingId'=NEW.later_crossing_id::text)
 THEN RAISE EXCEPTION 'terminal_zero_candidate_immutable_intent_missing'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER terminal_zero_candidate_intent_at_commit AFTER INSERT
 ON strata_terminal_zero_candidate.claim DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION strata_terminal_zero_candidate.assert_intent_commit();
REVOKE ALL ON FUNCTION strata_terminal_zero_candidate.guard_claim(),strata_terminal_zero_candidate.assert_intent_commit() FROM PUBLIC;

