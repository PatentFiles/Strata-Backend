-- Additive, inactive until the authenticated Champion producer emits its new
-- protocol. Review separately under an ordinary stopped, reconciled rollout.
-- No source rewrite, historical recovery, activation, account or consent write.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='20s';
SET LOCAL search_path=pg_catalog;
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_index WHERE
    indexrelid='public.strata_direct_entry_source_generation_unique'::regclass
    AND indrelid='public.strata_direct_entry_source'::regclass AND indisunique AND indisvalid
    AND indnkeyatts=3 AND indpred IS NULL
    AND pg_get_indexdef(indexrelid,1,true)='account_id'
    AND pg_get_indexdef(indexrelid,2,true)='crossing_key'
    AND pg_get_indexdef(indexrelid,3,true)='entry_generation')
 OR NOT EXISTS (SELECT FROM pg_index WHERE
    indexrelid='public.v13_production_crossing_unique'::regclass AND indisunique AND indisvalid)
 OR (SELECT count(*) FROM pg_trigger WHERE
    (tgrelid='public.strata_direct_entry_source'::regclass AND tgname IN
       ('strata_direct_price_source_guard','strata_native_zero_source_guard','strata_native_zero_registered')
     OR tgrelid='public.v13_production_intent'::regclass AND tgname='strata_direct_price_intent_guard')
    AND tgenabled IN ('O','A'))<>4
 THEN RAISE EXCEPTION 'champion_refusal_requires_existing_direct_guards'; END IF;
END $$;

-- Preserve generation 1 for the original and 2 for *all* replacements. This
-- intentionally excludes replacements from the native terminal-zero lane.
ALTER TABLE public.strata_direct_entry_source ADD COLUMN class_generation integer
 NOT NULL DEFAULT 0 CHECK(class_generation>=0 AND (class_generation=0 OR
   (entry_generation=2 AND crossing_key=market_ticker||':first'
    AND (evidence_bytes::jsonb->>'classRefusalProtocol'='CLASS_PRICE_REFUSAL_V2') IS TRUE)));
CREATE UNIQUE INDEX strata_class_generation_new ON public.strata_direct_entry_source
 (account_id,crossing_key,entry_generation,class_generation);
DROP INDEX public.strata_direct_entry_source_generation_unique;
ALTER INDEX public.strata_class_generation_new RENAME TO strata_direct_entry_source_generation_unique;
CREATE UNIQUE INDEX strata_class_one_fresh_per_refusal ON public.strata_direct_entry_source
 (account_id,(evidence_bytes::jsonb#>>'{source,class_refusal_of}')) WHERE class_generation>0;

CREATE TABLE private.strata_champion_price_refusal (
 source_id text PRIMARY KEY, account_id text NOT NULL, crossing_key text NOT NULL, owner_user_id uuid NOT NULL,
 source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[0-9a-f]{64}$'),
 release_sha text NOT NULL CHECK(release_sha ~ '^[0-9a-f]{40}$'),
 policy_hash text NOT NULL CHECK(policy_hash ~ '^[0-9a-f]{64}$'),
 class_ceiling jsonb NOT NULL CHECK(jsonb_typeof(class_ceiling)='object' AND octet_length(class_ceiling::text)<=4096),
 best_ask_micros bigint NOT NULL CHECK(best_ask_micros BETWEEN 520001 AND 999999),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(source_id,account_id,crossing_key) REFERENCES public.strata_direct_entry_source(id,account_id,crossing_key)
);
ALTER TABLE private.strata_champion_price_refusal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.strata_champion_price_refusal FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime;
GRANT SELECT, INSERT(source_id,account_id,crossing_key,owner_user_id,source_sha256,release_sha,
 policy_hash,class_ceiling,best_ask_micros) ON private.strata_champion_price_refusal TO strata_api_runtime;
CREATE POLICY champion_refusal_read ON private.strata_champion_price_refusal FOR SELECT TO strata_api_runtime USING(true);
CREATE POLICY champion_refusal_append ON private.strata_champion_price_refusal FOR INSERT TO strata_api_runtime WITH CHECK(true);
CREATE TRIGGER champion_refusal_immutable BEFORE UPDATE OR DELETE ON private.strata_champion_price_refusal
 FOR EACH ROW EXECUTE FUNCTION public.strata_direct_source_immutable();

-- Invoker rights, account locked first. Active ARM request and actual build
-- come from the current run, even when a saved decision originated earlier.
-- The signed fee evidence, publisher, producer seal, authorization and wire
-- checks remain mandatory in the worker. This check alone grants nothing.
CREATE FUNCTION private.strata_class_refusal_scope(acct text,market_name text,c jsonb,pin jsonb)
 RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE a public.v13_production_account%ROWTYPE;
BEGIN
 SELECT * INTO STRICT a FROM public.v13_production_account WHERE id=acct FOR UPDATE;
 IF (current_setting('transaction_isolation')='read committed'
   AND a.owner_user_id::text=c->>'ownerId' AND c->>'accountId'=a.id
   AND a.owner_control_epoch::text=c->>'controlEpoch' AND c->>'releaseSha'=pin->>'releaseSha'
   AND c->>'version'='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND c->>'parameterSetId'='v13-champion-2-c52-confirm53'
   AND c->>'parameterHash'='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
   AND c->'scoutMicros'='520000'::jsonb AND c->'confirmMicros'='530000'::jsonb
   AND c->>'cashModel' ~ '^[0-9a-f]{64}$' AND c->>'rulesDigest' ~ '^[0-9a-f]{64}$'
   AND a.policy_id=c->>'policyId' AND a.cash_micros>=15000000
   AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
     'accountId',a.id,'policyId',a.policy_id,'policyHash',c->>'policyHash')
   AND private.strata_price_retry_scope_valid(acct,pin)) IS NOT TRUE
 OR EXISTS(SELECT FROM public.v13_production_position p WHERE p.account_id=acct
   AND (p.basis_micros<>0 OR p.quantity_hundredths<>0))
 OR EXISTS(SELECT FROM public.v13_production_intent i WHERE i.account_id=acct AND
   (i.market=market_name OR i.crossing_key=market_name||':first'
    OR (NOT i.terminal AND NOT (i.kind='EXIT' AND private.strata_has_economic_exit_discharge(acct,i.client_order_id)))))
 THEN RETURN false; END IF;
 PERFORM 1 FROM public.v13_live_money_policy p
  JOIN private.strata_class_review_v2 cr ON cr.account_id=acct AND cr.owner_id=a.owner_user_id
    AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash AND cr.predecessor=p.supersedes_policy_id
    AND cr.confirmed_at=p.approved_at AND cr.evidence->>'version'=p.entry_limit_source
    AND cr.evidence->>'rules'=c->>'rulesDigest' AND cr.evidence->>'feeDigest'=a.fee_artifact_digest
  JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision
  JOIN public.strata_configured_stake stake ON stake.execution_account_id=acct
 WHERE p.id=a.policy_id AND p.execution_account_id=a.id AND p.state='APPROVED'
   AND p.approved_by=a.owner_user_id::text AND p.created_by=a.owner_user_id::text
   AND p.entry_limit_source=c->>'version' AND p.policy_hash=c->>'policyHash'
   AND p.capital_limit_cents=4500 AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500
   AND stake.configured_stake_cents=1500 AND stake.risk_capital_cents=4500
   AND p.max_quote_age_ms BETWEEN 1 AND 5000 AND p.max_fee_evidence_age_ms BETWEEN 1 AND 5000;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM private.strata_owner_arm_attempt r
  JOIN private.kalshi_account_worker_lease l ON l.execution_account_id=r.execution_account_id AND l.owner_user_id=r.owner_user_id
  JOIN public.v13_production_observation o ON o.account_id=acct AND o.id='direct-run-claim:'||r.request_id::text
    AND o.kind='DIRECT_OWNER_RUN_CLAIM_V2' AND o.digest=encode(sha256(convert_to(o.payload::text,'UTF8')),'hex')
    AND o.payload->>'request'=r.request_id::text AND o.payload->>'epoch'=r.control_epoch::text
    AND o.payload->>'owner'=r.owner_user_id::text AND o.payload->>'release'=r.release_commit_sha
    AND o.payload->>'decision'=c->>'ownerDecisionDigest'
 WHERE r.execution_account_id=acct AND r.owner_user_id=a.owner_user_id AND r.control_epoch=a.owner_control_epoch
   AND r.request_id::text=c->>'runId' AND r.state='STARTED' AND r.release_commit_sha=pin->>'releaseSha'
   AND r.final_policy_hash=c->>'policyHash' AND r.final_fee_digest=a.fee_artifact_digest
   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_stake_cents=1500
   AND l.state='owned' AND l.arm_requested AND NOT l.account_kill AND l.holder_id=pin->>'holderId'
   AND l.fencing_token::text=pin->>'fencingToken' AND l.credential_fingerprint=pin->>'credentialFingerprint'
   AND l.heartbeat_at BETWEEN clock_timestamp()-interval '5 seconds' AND clock_timestamp()
 FOR SHARE OF l,r;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM private.strata_direct_rounding_authority g
  JOIN private.kalshi_connection_credentials e ON e.owner_user_id=g.owner_user_id
    AND e.financial_account_id=a.kalshi_connection_id AND e.role='restricted_execution'
    AND e.key_fingerprint=a.key_fingerprint AND e.id::text=g.run_binding->>'executionId'
    AND extract(epoch FROM e.verified_at)::text=g.run_binding->>'executionAt'
    AND e.revoked_at IS NULL AND e.verification_reason='credential_verified' AND e.verified_at<=clock_timestamp()
  JOIN private.kalshi_connection_credentials v ON v.owner_user_id=g.owner_user_id
    AND v.financial_account_id=a.kalshi_connection_id AND v.role='verification'
    AND v.key_fingerprint=g.verification_fingerprint AND v.id::text=g.run_binding->>'verificationId'
    AND extract(epoch FROM v.verified_at)::text=g.run_binding->>'verificationAt'
    AND v.provider_connection_id=e.provider_connection_id AND v.revoked_at IS NULL
    AND v.verification_reason='credential_verified' AND v.verified_at<=clock_timestamp()
 WHERE g.account_id=acct AND g.owner_user_id=a.owner_user_id AND g.state='APPROVED'
   AND g.review_provenance='OWNER_APPROVED' AND g.reviewed_by_user_id=a.owner_user_id
   AND g.issued_at<=clock_timestamp() AND g.expires_at='infinity'::timestamptz AND g.revoked_at IS NULL
   AND g.run_binding->>'kind'='DIRECT_OWNER_RUN_V2' AND g.scope_generation::text=c->>'generation'
   AND g.review_record_digest=c->>'ownerDecisionDigest' AND g.execution_fingerprint=a.key_fingerprint
   AND g.run_binding->>'provider'=e.provider_connection_id::text AND g.run_binding->>'connection'=a.kalshi_connection_id::text
   AND g.run_binding->>'rules'=c->>'rulesDigest' AND g.run_binding->>'policyHash'=c->>'policyHash'
   AND g.run_binding->>'policyId'=a.policy_id AND g.run_binding->>'feeDigest'=a.fee_artifact_digest
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority newer WHERE newer.account_id=acct
      AND newer.scope_generation>g.scope_generation)
   AND (SELECT count(*) FROM private.kalshi_connection_credentials k WHERE k.financial_account_id=a.kalshi_connection_id
     AND k.owner_user_id=a.owner_user_id AND k.role IN ('restricted_execution','verification') AND k.revoked_at IS NULL)=2
 FOR SHARE OF e,v;
 RETURN FOUND;
END $$;

-- Reject absent/malformed fields as well as explicit mismatches. The
-- producer still authenticates exact retained BRTI events at every gate.
CREATE FUNCTION private.strata_class_source_valid(src public.strata_direct_entry_source,c jsonb)
 RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE e jsonb:=src.evidence_bytes::jsonb; s jsonb:=e->'source'; b jsonb:=s->'brti';
 now_at timestamptz:=clock_timestamp();
 cap integer:=CASE s->>'signal' WHEN 'SCOUT' THEN 520000 WHEN 'CONFIRM' THEN 530000 END;
BEGIN
 RETURN (src.crossing_key=src.market_ticker||':first'
  AND src.observed_at<=now_at AND now_at<src.closes_at AND src.oldest_source_at>=now_at-interval '5 seconds'
  AND e->>'classRefusalProtocol'='CLASS_PRICE_REFUSAL_V2' AND e->>'owner'=c->>'ownerId'
  AND e->>'environment'='LIVE_OBSERVATION' AND e->>'account'=src.account_id AND e->>'ticker'=src.market_ticker
  AND e->>'evaluation'=src.id AND e->>'producerSeal' ~ '^[0-9a-f]{64}$'
  AND (e->>'observed')::numeric=extract(epoch FROM src.observed_at)*1000
  AND (e->>'oldest')::numeric=extract(epoch FROM src.oldest_source_at)*1000
  AND (e->>'closesAt')::numeric=extract(epoch FROM src.closes_at)*1000
  AND e->'quote'=s->'direct_quote_evidence' AND s->'original_oldest_ms'=e->'oldest'
  AND s->>'execution_environment'='LIVE_OBSERVATION' AND s->>'evaluation_source'='direct_live_v1'
  AND s->>'entry_policy_version'='v13-first-qualifying-cross-v2'
  AND s->>'owner_user_id'=c->>'ownerId' AND s->>'id'=src.id AND s->>'account_id'=src.account_id
  AND s->>'market_ticker'=src.market_ticker AND s->>'crossing_key'=src.crossing_key
  AND s->>'strategy_parameter_hash'=c->>'parameterHash' AND s->>'strategy_parameter_set_id'=c->>'parameterSetId'
  AND s->'market_close_ms'=e->'closesAt' AND (s->>'target')::numeric>0
  AND s->'fresh_cross'='true'::jsonb AND s->'qualifying_trigger'='true'::jsonb
  AND s->'crossing_consumed'='true'::jsonb AND s->'position_was_open'='false'::jsonb
  AND s->>'feed_freshness'='current' AND s->>'direction' IN ('UP','DOWN')
  AND NOT s ?| ARRAY['price_retry_of','native_zero','bot_strategy_id','bot_spec_hash','warren_crossing']
  AND (s->>'entry_offer')::numeric*1000000 BETWEEN 1 AND cap
  AND s->'entry_offer'=CASE WHEN s->>'direction'='UP' THEN s->'up_offer' ELSE s->'down_offer' END
  AND b->>'indexId'='BRTI' AND b->>'source'='KALSHI_CF_BENCHMARKS_5HZ'
  AND (b->>'sourceTimestampMs')::bigint BETWEEN extract(epoch FROM now_at)*1000-3000 AND (b->>'receivedAtMs')::bigint
  AND (b->>'receivedAtMs')::bigint<=(e->>'observed')::bigint
  AND (b->>'seq')::bigint>0 AND (b->>'sid')::bigint>0 AND (b->>'continuity')::bigint>=0
  AND length(b->>'generation')>0) IS TRUE;
END $$;

-- Keep every immutable observation. The same account+crossing ENTRY unique
-- index still permits exactly one first intent, including on old binaries.
CREATE FUNCTION private.strata_class_source_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE e jsonb:=NEW.evidence_bytes::jsonb; s jsonb:=e->'source'; b jsonb:=s->'brti'; q jsonb:=s->'class_previous';
 prior public.strata_direct_entry_source%ROWTYPE; old_s jsonb; old_b jsonb;
 receipt private.strata_champion_price_refusal%ROWTYPE;
BEGIN
 IF NEW.class_generation IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'class_generation_server_owned'; END IF;
 IF (s?'class_refusal_of') IS NOT TRUE THEN
   IF s?'class_previous' THEN RAISE EXCEPTION 'class_predecessor_missing'; END IF;
   RETURN NEW;
 END IF;
 PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO prior FROM public.strata_direct_entry_source
   WHERE account_id=NEW.account_id AND crossing_key=NEW.crossing_key
   ORDER BY entry_generation DESC,class_generation DESC LIMIT 1;
 IF NOT FOUND OR prior.id IS DISTINCT FROM s->>'class_refusal_of' THEN RETURN NULL; END IF;
 SELECT * INTO receipt FROM private.strata_champion_price_refusal WHERE source_id=prior.id;
 IF NOT FOUND THEN RETURN NULL; END IF;
 old_s:=prior.evidence_bytes::jsonb->'source'; old_b:=old_s->'brti';
 IF (NEW.id<>prior.id AND NEW.market_ticker=prior.market_ticker AND NEW.closes_at=prior.closes_at
   AND NEW.oldest_source_at>receipt.recorded_at AND NEW.observed_at>prior.observed_at
   AND NOT e?'priceRetryProtocol' AND receipt.source_sha256=prior.evidence_sha256
   AND s->'worker_pin'=old_s->'worker_pin' AND s->'direction'=old_s->'direction'
   AND s->'target'=old_s->'target' AND s->'market_open_ms'=old_s->'market_open_ms'
   AND q->>'indexId'='BRTI' AND q->>'source'='KALSHI_CF_BENCHMARKS_5HZ'
   AND q->'generation'=b->'generation' AND b->'generation'=old_b->'generation'
   AND q->'sid'=b->'sid' AND b->'sid'=old_b->'sid'
   AND q->'continuity'=b->'continuity' AND b->'continuity'=old_b->'continuity'
   AND (q->>'seq')::bigint>(old_b->>'seq')::bigint AND (q->>'seq')::bigint<(b->>'seq')::bigint
   AND (q->>'sourceTimestampMs')::bigint>extract(epoch FROM receipt.recorded_at)*1000
   AND (q->>'receivedAtMs')::bigint>=(q->>'sourceTimestampMs')::bigint
   AND (b->>'sourceTimestampMs')::bigint-(q->>'sourceTimestampMs')::bigint BETWEEN 1 AND 5000
   AND (b->>'receivedAtMs')::bigint-(q->>'receivedAtMs')::bigint BETWEEN 1 AND 5000
   AND ((s->>'direction'='UP' AND (q->>'valueUsd')::numeric<=(s->>'target')::numeric
      AND (b->>'valueUsd')::numeric>(s->>'target')::numeric)
     OR (s->>'direction'='DOWN' AND (q->>'valueUsd')::numeric>=(s->>'target')::numeric
      AND (b->>'valueUsd')::numeric<(s->>'target')::numeric))
   AND private.strata_class_refusal_scope(NEW.account_id,NEW.market_ticker,receipt.class_ceiling,s->'worker_pin')
   AND private.strata_class_source_valid(NEW,receipt.class_ceiling)) IS NOT TRUE
 THEN RETURN NULL; END IF;
 NEW.entry_generation:=2;
 NEW.class_generation:=prior.class_generation+1;
 RETURN NEW;
END $$;

-- Route only an explicit class predecessor to the new guard. Keep the
-- original invoker function intact for all first observations, native zero
-- and PRICE_REFUSAL_V1 candidates, including deployments without this feature.
DROP TRIGGER strata_direct_price_source_guard ON public.strata_direct_entry_source;
CREATE TRIGGER strata_class_source_guard BEFORE INSERT ON public.strata_direct_entry_source
 FOR EACH ROW EXECUTE FUNCTION private.strata_class_source_guard();
CREATE TRIGGER strata_direct_price_source_guard BEFORE INSERT ON public.strata_direct_entry_source
 FOR EACH ROW WHEN (((NEW.evidence_bytes::jsonb->'source')?'class_refusal_of') IS NOT TRUE)
 EXECUTE FUNCTION private.strata_direct_price_source_guard();

-- One immutable retirement per rejected source. The next observation must
-- match the same run, direction, cash model, release and policy. The class,
-- observed offer and class-dependent ceiling are proven afresh.
CREATE FUNCTION private.strata_class_terms_valid(src public.strata_direct_entry_source,c jsonb)
 RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s jsonb:=src.evidence_bytes::jsonb->'source'; prior_terms jsonb;
 varying text[]:=ARRAY['signal','observedOffer','executionCeilingMicros'];
BEGIN
 IF src.class_generation>0 THEN
   SELECT class_ceiling INTO prior_terms FROM private.strata_champion_price_refusal
    WHERE source_id=s->>'class_refusal_of' AND account_id=src.account_id AND crossing_key=src.crossing_key;
   IF NOT FOUND OR c-varying IS DISTINCT FROM prior_terms-varying THEN RETURN false; END IF;
 ELSIF src.entry_generation<>1 THEN RETURN false;
 END IF;
 RETURN (c->'signal'=s->'signal' AND c->'observedOffer'=s->'entry_offer'
    AND c->'executionCeilingMicros'=CASE s->>'signal' WHEN 'SCOUT' THEN '520000'::jsonb
         WHEN 'CONFIRM' THEN '530000'::jsonb END
    AND private.strata_class_refusal_scope(src.account_id,src.market_ticker,c,s->'worker_pin')
    AND private.strata_class_source_valid(src,c)) IS TRUE;
END $$;

CREATE FUNCTION private.strata_class_refusal_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE src public.strata_direct_entry_source%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id AND owner_user_id=NEW.owner_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'class_refusal_owner_changed'; END IF;
 SELECT * INTO STRICT src FROM public.strata_direct_entry_source WHERE account_id=NEW.account_id
    AND crossing_key=NEW.crossing_key ORDER BY entry_generation DESC,class_generation DESC LIMIT 1;
 IF (src.id=NEW.source_id AND src.evidence_sha256=NEW.source_sha256
    AND NEW.owner_user_id::text=NEW.class_ceiling->>'ownerId' AND NEW.policy_hash=NEW.class_ceiling->>'policyHash'
    AND NEW.release_sha=NEW.class_ceiling->>'releaseSha'
    AND NEW.best_ask_micros>(NEW.class_ceiling->>'executionCeilingMicros')::bigint
    AND NOT EXISTS(SELECT FROM private.strata_direct_price_refusal WHERE source_id=src.id)
    AND private.strata_class_terms_valid(src,NEW.class_ceiling)) IS NOT TRUE
 THEN RAISE EXCEPTION 'class_price_refusal_unproven'; END IF;
 NEW.recorded_at:=clock_timestamp();
 RETURN NEW;
END $$;
CREATE TRIGGER strata_class_refusal_guard BEFORE INSERT ON private.strata_champion_price_refusal
 FOR EACH ROW EXECUTE FUNCTION private.strata_class_refusal_guard();

-- The V1 storage can also be installed. Never admit cross-protocol reuse of
-- a refusal, even from a stale worker or after rollback to a previous image.
CREATE FUNCTION private.strata_class_legacy_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM private.strata_champion_price_refusal WHERE source_id=NEW.source_id)
    OR EXISTS(SELECT FROM public.v13_production_account a JOIN public.v13_live_money_policy p ON p.id=a.policy_id
      WHERE a.id=NEW.account_id AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1')
 THEN RAISE EXCEPTION 'class_legacy_refusal_forbidden'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER strata_class_legacy_guard BEFORE INSERT ON private.strata_direct_price_refusal
 FOR EACH ROW EXECUTE FUNCTION private.strata_class_legacy_guard();

CREATE FUNCTION private.strata_class_intent_guard() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE src public.strata_direct_entry_source%ROWTYPE; c jsonb:=NEW.decision->'executionCeiling';
BEGIN
 PERFORM 1 FROM public.v13_production_account WHERE id=NEW.account_id FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM private.strata_champion_price_refusal WHERE source_id=NEW.direct_source_id)
 THEN RAISE EXCEPTION 'class_refused_source_retired'; END IF;
 SELECT * INTO STRICT src FROM public.strata_direct_entry_source WHERE id=NEW.direct_source_id AND account_id=NEW.account_id;
 IF src.class_generation>0 AND (src.crossing_key=NEW.crossing_key AND src.market_ticker=NEW.market
    AND src.evidence_bytes::jsonb->'source'=NEW.decision->'source'
    AND NEW.policy_hash=c->>'policyHash' AND NEW.request->>'action'='BUY'
    AND NEW.request->>'timeInForce'='IOC' AND NEW.request->'limitMicros'=c->'executionCeilingMicros'
    AND NEW.side=CASE NEW.decision#>>'{source,direction}' WHEN 'UP' THEN 'YES' WHEN 'DOWN' THEN 'NO' END
    AND NEW.state='PREPARED' AND NOT NEW.terminal AND NEW.exchange_order_id IS NULL
    AND NEW.dispatch_at IS NULL AND NEW.filled_hundredths=0 AND NEW.reserved_micros BETWEEN 1 AND 15000000
    AND NEW.exit_fee_micros=0 AND NEW.capability_digest IS NOT NULL AND NEW.client_order_id='v13p-'||NEW.id
    AND private.strata_class_terms_valid(src,c)) IS NOT TRUE
 THEN RAISE EXCEPTION 'class_successor_intent_unproven'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER strata_class_intent_guard BEFORE INSERT ON public.v13_production_intent
 FOR EACH ROW WHEN (NEW.kind='ENTRY' AND NEW.direct_source_id IS NOT NULL)
 EXECUTE FUNCTION private.strata_class_intent_guard();

REVOKE ALL ON FUNCTION private.strata_class_refusal_scope(text,text,jsonb,jsonb),
 private.strata_class_source_valid(public.strata_direct_entry_source,jsonb),
 private.strata_class_terms_valid(public.strata_direct_entry_source,jsonb),
 private.strata_class_source_guard(),private.strata_class_refusal_guard(),private.strata_class_legacy_guard(),
 private.strata_class_intent_guard() FROM PUBLIC,anon,authenticated,service_role;
-- PostgreSQL invokes triggers via the installed binding. Only their invoker
-- rights read helpers need an EXECUTE grant to the existing worker role.
GRANT EXECUTE ON FUNCTION private.strata_class_refusal_scope(text,text,jsonb,jsonb),
 private.strata_class_source_valid(public.strata_direct_entry_source,jsonb),
 private.strata_class_terms_valid(public.strata_direct_entry_source,jsonb) TO strata_api_runtime;
COMMIT;
