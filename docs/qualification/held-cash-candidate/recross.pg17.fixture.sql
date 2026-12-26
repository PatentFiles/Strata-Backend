-- Test fixture only. Existing trigger identities and invoker privileges stay intact.
-- Install only in a disposable clone of the PG17 qualification schema.
BEGIN;
SET LOCAL search_path=pg_catalog;
DO $guard$
BEGIN
 IF current_database() !~ '^v13_disposable_[0-9]+$' OR session_user<>'v13_test'
    OR current_setting('server_version_num')::integer/10000<>17
    OR host(inet_server_addr()) IS DISTINCT FROM '127.0.0.1'
    OR host(inet_client_addr()) IS DISTINCT FROM '127.0.0.1'
 THEN RAISE EXCEPTION 'offline_fixture_only'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_class_refusal_scope(text,text,jsonb,jsonb)'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c9ab21be6ac6c8f628ee02a668143fde50a1047387aba03e50ad74f054704092')
 THEN RAISE EXCEPTION 'unexpected_original_strata_class_refusal_scope'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_class_intent_guard()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='f61ffd80568e904d82021567690ab66b01f0cc4fbcdb0d67ec68e00136d2065b')
 THEN RAISE EXCEPTION 'unexpected_original_strata_class_intent_guard'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_native_zero_source_guard()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='c280e1b7faa66f60b6a4ec53ba98df8da9bd05e54ab528a3942870180c5c64d2')
 THEN RAISE EXCEPTION 'unexpected_original_strata_native_zero_source_guard'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_native_zero_registered()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='ede3f5e53b6b54fab609f12e0d4ca9b6c6003d6580565d098dec5c3ffa75f16e')
 THEN RAISE EXCEPTION 'unexpected_original_strata_native_zero_registered'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION private.strata_class_refusal_scope(acct text, market_name text, c jsonb, pin jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE a public.v13_production_account%ROWTYPE; approved integer; selected_revision bigint;
BEGIN
 SELECT * INTO STRICT a FROM public.v13_production_account WHERE id=acct FOR UPDATE;
 IF (current_setting('transaction_isolation')='read committed'
   AND a.owner_user_id::text=c->>'ownerId' AND c->>'accountId'=a.id
   AND a.owner_control_epoch::text=c->>'controlEpoch' AND c->>'releaseSha'=pin->>'releaseSha'
   AND c->>'version'='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
   AND c->>'parameterSetId'='v13-champion-2-c52-confirm53'
   AND c->>'parameterHash'='314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'
   AND c->'scoutMicros'='520000'::jsonb AND c->'confirmMicros'='530000'::jsonb
   AND c->>'cashModel' ~ '^[0-9a-f]{64}$function$
 AND c->>'rulesDigest' ~ '^[0-9a-f]{64}$function$

   AND a.policy_id=c->>'policyId'
   AND a.owner_held_policy::jsonb=jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,
     'accountId',a.id,'policyId',a.policy_id,'policyHash',c->>'policyHash')
   AND private.strata_price_retry_scope_valid(acct,pin)) IS NOT TRUE
 OR EXISTS(SELECT FROM public.v13_production_position p WHERE p.account_id=acct
   AND (p.basis_micros<>0 OR p.quantity_hundredths<>0))
 OR EXISTS(SELECT FROM public.v13_production_intent i WHERE i.account_id=acct AND
   (i.market=market_name OR i.crossing_key=market_name||':first'
    OR (NOT i.terminal AND NOT (i.kind='EXIT' AND private.strata_has_economic_exit_discharge(acct,i.client_order_id)))))
 THEN RETURN false; END IF;
 SELECT p.max_entry_stake_cents,stake.revision INTO approved,selected_revision
 FROM public.v13_live_money_policy p
  JOIN private.strata_class_review_v2 cr ON cr.account_id=acct AND cr.owner_id=a.owner_user_id
    AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash AND cr.predecessor=p.supersedes_policy_id
    AND cr.confirmed_at=p.approved_at AND cr.evidence->>'version'=p.entry_limit_source
    AND cr.evidence->>'rules'=c->>'rulesDigest' AND cr.evidence->>'feeDigest'=a.fee_artifact_digest
  JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision
  JOIN public.strata_configured_stake stake ON stake.execution_account_id=acct
 WHERE p.id=a.policy_id AND p.execution_account_id=a.id AND p.state='APPROVED'
   AND p.approved_by=a.owner_user_id::text AND p.created_by=a.owner_user_id::text
   AND p.entry_limit_source=c->>'version' AND p.policy_hash=c->>'policyHash'
   AND a.cash_micros>=p.max_entry_stake_cents::bigint*10000
   AND ((p.capital_limit_cents=4500 AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500
     AND stake.configured_stake_cents=1500 AND stake.risk_capital_cents=4500 AND NOT (c?'approvedCashCents'))
    OR (p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
     AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
     AND p.max_entry_stake_cents BETWEEN 500 AND 2500000
     AND p.capital_limit_cents=p.max_entry_stake_cents AND p.max_entry_all_in_cents=p.max_entry_stake_cents
     AND p.max_daily_loss_cents=p.capital_limit_cents AND p.max_total_loss_cents=p.capital_limit_cents
     AND stake.configured_stake_cents=p.max_entry_stake_cents AND stake.risk_capital_cents=p.capital_limit_cents
     AND stake.risk_preset_id='strata-cash-all-in-no-loss-v1' AND stake.risk_preset_revision=1
     AND stake.revision>=1 AND cr.evidence @> jsonb_build_object(
       'entryCents',p.max_entry_stake_cents,'capitalCents',p.capital_limit_cents,
       'presetId',stake.risk_preset_id,'presetRevision',1,'stakeRevision',stake.revision,
       'hold','HOLD_TO_SETTLEMENT_V1','feeDigest',a.fee_artifact_digest,
       'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1')
     AND c->'approvedCashCents'=to_jsonb(p.max_entry_stake_cents)))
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
   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_stake_cents=approved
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
   AND (NOT (c?'approvedCashCents') OR g.run_binding @> jsonb_build_object(
     'entryCents',approved,'capitalCents',approved,'stakeCents',approved,
     'presetId','strata-cash-all-in-no-loss-v1','presetRevision',1,'stakeRevision',selected_revision))
   AND g.run_binding->>'policyId'=a.policy_id AND g.run_binding->>'feeDigest'=a.fee_artifact_digest
   AND NOT EXISTS(SELECT FROM private.strata_direct_rounding_authority newer WHERE newer.account_id=acct
      AND newer.scope_generation>g.scope_generation)
   AND (SELECT count(*) FROM private.kalshi_connection_credentials k WHERE k.financial_account_id=a.kalshi_connection_id
     AND k.owner_user_id=a.owner_user_id AND k.role IN ('restricted_execution','verification') AND k.revoked_at IS NULL)=2
 FOR SHARE OF e,v;
 RETURN FOUND;
END $function$;
CREATE OR REPLACE FUNCTION private.strata_class_intent_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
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
    AND NEW.dispatch_at IS NULL AND NEW.filled_hundredths=0 AND NEW.reserved_micros BETWEEN 1 AND
      CASE WHEN NOT (c?'approvedCashCents') THEN 15000000::bigint
       WHEN jsonb_typeof(c->'approvedCashCents')='number'
        AND NEW.decision->'configuredStakeCents'=c->'approvedCashCents'
        AND NEW.decision->>'riskPresetId'='strata-cash-all-in-no-loss-v1'
       THEN (c->>'approvedCashCents')::bigint*10000 END
    AND NEW.exit_fee_micros=0 AND NEW.capability_digest IS NOT NULL AND NEW.client_order_id='v13p-'||NEW.id
    AND private.strata_class_terms_valid(src,c)) IS NOT TRUE
 THEN RAISE EXCEPTION 'class_successor_intent_unproven'; END IF;
 RETURN NEW;
END $function$;
CREATE OR REPLACE FUNCTION private.strata_native_zero_source_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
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
      AND p.state='APPROVED' AND p.policy_hash=z->>'policyHash' AND i.policy_hash=p.policy_hash
      AND ((p.capital_limit_cents=4500 AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500)
        OR EXISTS(SELECT 1 FROM public.strata_configured_stake stake
          JOIN private.strata_class_review_v2 cr ON cr.account_id=stake.execution_account_id
          JOIN private.strata_current_class_v2 live ON live.policy_id=cr.policy_id AND live.decision=cr.decision
          WHERE stake.execution_account_id=a.id AND cr.owner_id=a.owner_user_id AND cr.policy_id=p.id
           AND cr.policy_hash=p.policy_hash AND cr.confirmed_at=p.approved_at AND cr.predecessor=p.supersedes_policy_id
           AND i.decision->'stakeRevision'=to_jsonb(stake.revision)
           AND i.decision->>'riskPresetId'=stake.risk_preset_id
           AND i.decision#>'{executionCeiling,approvedCashCents}'=to_jsonb(p.max_entry_stake_cents)
           AND p.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
     AND p.strategy_parameter_set_id='v13-champion-2-c52-confirm53'
     AND p.max_entry_stake_cents BETWEEN 500 AND 2500000
     AND p.capital_limit_cents=p.max_entry_stake_cents AND p.max_entry_all_in_cents=p.max_entry_stake_cents
     AND p.max_daily_loss_cents=p.capital_limit_cents AND p.max_total_loss_cents=p.capital_limit_cents
     AND stake.configured_stake_cents=p.max_entry_stake_cents AND stake.risk_capital_cents=p.capital_limit_cents
     AND stake.risk_preset_id='strata-cash-all-in-no-loss-v1' AND stake.risk_preset_revision=1
     AND stake.revision>=1 AND cr.evidence @> jsonb_build_object(
       'entryCents',p.max_entry_stake_cents,'capitalCents',p.capital_limit_cents,
       'presetId',stake.risk_preset_id,'presetRevision',1,'stakeRevision',stake.revision,
       'hold','HOLD_TO_SETTLEMENT_V1','feeDigest',a.fee_artifact_digest,
       'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1')))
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
$function$;
CREATE OR REPLACE FUNCTION private.strata_native_zero_registered()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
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
      AND EXISTS(SELECT 1 FROM public.v13_live_money_policy lp
        WHERE lp.execution_account_id=a.id AND lp.id=a.policy_id AND lp.policy_hash=i.policy_hash
          AND lp.state='APPROVED' AND i.reserved_micros BETWEEN 1 AND lp.max_entry_all_in_cents::bigint*10000
          AND ((lp.capital_limit_cents=4500 AND lp.max_entry_all_in_cents=1500 AND lp.max_entry_stake_cents=1500)
            OR (lp.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
             AND lp.max_entry_all_in_cents BETWEEN 500 AND 2500000
             AND lp.capital_limit_cents=lp.max_entry_all_in_cents AND lp.max_entry_stake_cents=lp.max_entry_all_in_cents
             AND i.decision->>'riskPresetId'='strata-cash-all-in-no-loss-v1'
             AND i.decision->'configuredStakeCents'=to_jsonb(lp.max_entry_stake_cents)
             AND i.decision#>'{executionCeiling,approvedCashCents}'=to_jsonb(lp.max_entry_stake_cents)))) AND a.reserved_micros=i.reserved_micros
      AND p.market=i.market AND p.side=i.side AND p.quantity_hundredths=0 AND p.basis_micros=0;
  IF NOT FOUND THEN RAISE EXCEPTION 'native_recross_atomic_registration_missing'; END IF;
  RETURN NULL;
END
$function$;
DO $verify$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_class_refusal_scope(text,text,jsonb,jsonb)'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc||chr(10),'UTF8')),'hex')='950aa26af5ba40bff77153488a3b1fc53c5b3852778f878c2eef626443bfc735')
 THEN RAISE EXCEPTION 'unexpected_candidate_strata_class_refusal_scope'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_class_intent_guard()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc||chr(10),'UTF8')),'hex')='ceee776e25efe703176ccb4675ac085f685741aab950dd0642ea55ef292ee9c6')
 THEN RAISE EXCEPTION 'unexpected_candidate_strata_class_intent_guard'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_native_zero_source_guard()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc||chr(10),'UTF8')),'hex')='67953805fc08fd424b5c7514826482e459c0b7eb5ad1b30bc89e13d5ff3362f1')
 THEN RAISE EXCEPTION 'unexpected_candidate_strata_native_zero_source_guard'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='private.strata_native_zero_registered()'::regprocedure AND NOT prosecdef
   AND proconfig=ARRAY['search_path=pg_catalog'] AND encode(sha256(convert_to(prosrc||chr(10),'UTF8')),'hex')='4c07740201d1e8ba2d1ab3b7af99557489c43a99252c46b74e637399c2f04177')
 THEN RAISE EXCEPTION 'unexpected_candidate_strata_native_zero_registered'; END IF;
END $verify$;
COMMIT;
