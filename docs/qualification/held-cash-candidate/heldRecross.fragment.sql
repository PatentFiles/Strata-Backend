-- Apply only after the paired held save/run migration in the same stopped,
-- serializable maintenance transaction. Touch only the four pinned routines.
-- The existing triggers, approval history, retries and time limits stay in place.
DO $recross$
DECLARE
 spec record; delta record; prior text; modified text; acl aclitem[]; owner_oid oid;
BEGIN
 IF (current_user=session_user AND current_setting('role')='none'
   AND current_setting('server_version_num')::int/10000=17 AND NOT pg_is_in_recovery()
   AND current_setting('search_path')='pg_catalog' AND current_setting('row_security')='on'
   AND current_setting('transaction_isolation')='serializable'
   AND current_setting('session_replication_role')='origin'
   AND (SELECT count(*)=3 FROM pg_locks WHERE pid=pg_backend_pid() AND granted AND mode='AccessExclusiveLock'
    AND relation IN ('public.strata_configured_stake'::regclass,'public.v13_live_money_policy'::regclass,
                      'public.v13_production_intent'::regclass))
   AND (SELECT count(*)=2 FROM pg_proc p WHERE p.prosecdef
      AND (p.oid,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')) IN
       (('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)'::regprocedure,'393f8abf8480dfdc4b1451336484c556dad736d51d4a95c5b00fa9d00f2018b0'),
        ('private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure,'481a74359c4a67ee9dc27106c8cf75dbc32bf13b5ded860bcc47a774d231236f'))))
 IS NOT TRUE THEN RAISE EXCEPTION 'held_recross_prerequisite_missing'; END IF;
 LOCK TABLE public.strata_direct_entry_source,private.strata_champion_price_refusal IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF (SELECT count(*) FROM pg_trigger t JOIN (VALUES
   ('public.strata_direct_entry_source'::regclass,'private.strata_native_zero_source_guard()'::regprocedure,$trigger$CREATE TRIGGER strata_native_zero_source_guard BEFORE INSERT ON public.strata_direct_entry_source FOR EACH ROW EXECUTE FUNCTION private.strata_native_zero_source_guard()$trigger$),
   ('public.strata_direct_entry_source'::regclass,'private.strata_native_zero_registered()'::regprocedure,$trigger$CREATE CONSTRAINT TRIGGER strata_native_zero_registered AFTER INSERT ON public.strata_direct_entry_source DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.crossing_key <> (new.market_ticker || ':first'::text))) EXECUTE FUNCTION private.strata_native_zero_registered()$trigger$),
   ('public.v13_production_intent'::regclass,'private.strata_class_intent_guard()'::regprocedure,$trigger$CREATE TRIGGER strata_class_intent_guard BEFORE INSERT ON public.v13_production_intent FOR EACH ROW WHEN (((new.kind = 'ENTRY'::text) AND (new.direct_source_id IS NOT NULL))) EXECUTE FUNCTION private.strata_class_intent_guard()$trigger$)
 ) pin(tbl,fn,definition) ON t.tgrelid=pin.tbl AND t.tgfoid=pin.fn
 WHERE NOT t.tgisinternal AND t.tgenabled='O' AND pg_get_triggerdef(t.oid,false)=pin.definition)<>3
 THEN RAISE EXCEPTION 'held_recross_trigger_changed'; END IF;
 FOR spec IN SELECT * FROM (VALUES
   ('private.strata_class_intent_guard()'::regprocedure,'strata_class_intent_guard','f61ffd80568e904d82021567690ab66b01f0cc4fbcdb0d67ec68e00136d2065b',
    'd59c127cd2eb00bbb5fd1d5e3c27957cb81455ba202ddb8e0a4d058f94a51a3d'),
   ('private.strata_class_refusal_scope(text,text,jsonb,jsonb)'::regprocedure,'strata_class_refusal_scope','c9ab21be6ac6c8f628ee02a668143fde50a1047387aba03e50ad74f054704092',
    '6538f918a5dc1d8e5d773f71ce0bf062a09da8f84c43385c68ac8a976eeebce6'),
   ('private.strata_native_zero_registered()'::regprocedure,'strata_native_zero_registered','ede3f5e53b6b54fab609f12e0d4ca9b6c6003d6580565d098dec5c3ffa75f16e',
    '939a63fe1837dc8d471abf4a60db37f010babb10ee4ca18100c4792ce2397275'),
   ('private.strata_native_zero_source_guard()'::regprocedure,'strata_native_zero_source_guard','c280e1b7faa66f60b6a4ec53ba98df8da9bd05e54ab528a3942870180c5c64d2',
    '835c4d7cda2ff25f83708369f40cf030a9170996c8ee1b71d802729464a42cf5')
 ) gate(fn,func,original,successor)
 LOOP
   SELECT p.prosrc,p.proacl,p.proowner INTO STRICT prior,acl,owner_oid FROM pg_proc p
    WHERE p.oid=spec.fn AND NOT p.prosecdef AND p.prokind='f' AND p.provolatile='v'
     AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql')
     AND NOT p.proisstrict AND NOT p.proretset AND NOT p.proleakproof AND p.proparallel='u'
     AND p.proconfig=ARRAY['search_path=pg_catalog'] AND p.proowner=current_user::regrole
     AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=spec.original;
   modified:=prior;
   FOR delta IN SELECT * FROM (VALUES
     ('strata_class_intent_guard',1,$old$    AND NEW.dispatch_at IS NULL AND NEW.filled_hundredths=0 AND NEW.reserved_micros BETWEEN 1 AND 15000000
$old$,$new$    AND NEW.dispatch_at IS NULL AND NEW.filled_hundredths=0 AND NEW.reserved_micros BETWEEN 1 AND
      CASE WHEN NOT (c?'approvedCashCents') THEN 15000000::bigint
       WHEN jsonb_typeof(c->'approvedCashCents')='number'
        AND NEW.decision->'configuredStakeCents'=c->'approvedCashCents'
        AND NEW.decision->>'riskPresetId'='strata-cash-all-in-no-loss-v1'
       THEN (c->>'approvedCashCents')::bigint*10000 END
$new$),
     ('strata_class_refusal_scope',1,$old$DECLARE a public.v13_production_account%ROWTYPE;
$old$,$new$DECLARE a public.v13_production_account%ROWTYPE; approved integer; selected_revision bigint;
$new$),
     ('strata_class_refusal_scope',2,$old$   AND a.policy_id=c->>'policyId' AND a.cash_micros>=15000000
$old$,$new$   AND a.policy_id=c->>'policyId'
$new$),
     ('strata_class_refusal_scope',3,$old$ PERFORM 1 FROM public.v13_live_money_policy p
$old$,$new$ SELECT p.max_entry_stake_cents,stake.revision INTO approved,selected_revision
 FROM public.v13_live_money_policy p
$new$),
     ('strata_class_refusal_scope',4,$old$   AND p.capital_limit_cents=4500 AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500
   AND stake.configured_stake_cents=1500 AND stake.risk_capital_cents=4500
$old$,$new$   AND a.cash_micros>=p.max_entry_stake_cents::bigint*10000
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
$new$),
     ('strata_class_refusal_scope',5,$old$   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_stake_cents=1500
$old$,$new$   AND r.final_key_fingerprint=a.key_fingerprint AND r.final_stake_cents=approved
$new$),
     ('strata_class_refusal_scope',6,$old$   AND g.run_binding->>'rules'=c->>'rulesDigest' AND g.run_binding->>'policyHash'=c->>'policyHash'
$old$,$new$   AND g.run_binding->>'rules'=c->>'rulesDigest' AND g.run_binding->>'policyHash'=c->>'policyHash'
   AND (NOT (c?'approvedCashCents') OR g.run_binding @> jsonb_build_object(
     'entryCents',approved,'capitalCents',approved,'stakeCents',approved,
     'presetId','strata-cash-all-in-no-loss-v1','presetRevision',1,'stakeRevision',selected_revision))
$new$),
     ('strata_native_zero_registered',1,$old$      AND i.reserved_micros BETWEEN 1 AND 15000000 AND a.reserved_micros=i.reserved_micros
$old$,$new$      AND EXISTS(SELECT 1 FROM public.v13_live_money_policy lp
        WHERE lp.execution_account_id=a.id AND lp.id=a.policy_id AND lp.policy_hash=i.policy_hash
          AND lp.state='APPROVED' AND i.reserved_micros BETWEEN 1 AND lp.max_entry_all_in_cents::bigint*10000
          AND ((lp.capital_limit_cents=4500 AND lp.max_entry_all_in_cents=1500 AND lp.max_entry_stake_cents=1500)
            OR (lp.entry_limit_source='DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1'
             AND lp.max_entry_all_in_cents BETWEEN 500 AND 2500000
             AND lp.capital_limit_cents=lp.max_entry_all_in_cents AND lp.max_entry_stake_cents=lp.max_entry_all_in_cents
             AND i.decision->>'riskPresetId'='strata-cash-all-in-no-loss-v1'
             AND i.decision->'configuredStakeCents'=to_jsonb(lp.max_entry_stake_cents)
             AND i.decision#>'{executionCeiling,approvedCashCents}'=to_jsonb(lp.max_entry_stake_cents)))) AND a.reserved_micros=i.reserved_micros
$new$),
     ('strata_native_zero_source_guard',1,$old$      AND p.state='APPROVED' AND p.policy_hash=z->>'policyHash' AND p.capital_limit_cents=4500
      AND p.max_entry_stake_cents=1500 AND p.max_entry_all_in_cents=1500 AND i.policy_hash=p.policy_hash
$old$,$new$      AND p.state='APPROVED' AND p.policy_hash=z->>'policyHash' AND i.policy_hash=p.policy_hash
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
$new$)
    ) patch(func,seq,anchor,replacement) WHERE patch.func=spec.func ORDER BY patch.seq
   LOOP
    IF cardinality(string_to_array(modified,delta.anchor))<>2 THEN RAISE EXCEPTION 'held_recross_anchor_changed'; END IF;
    modified:=replace(modified,delta.anchor,delta.replacement);
   END LOOP;
   IF encode(sha256(convert_to(modified,'UTF8')),'hex') IS DISTINCT FROM spec.successor
   THEN RAISE EXCEPTION 'held_recross_unreviewed_change'; END IF;
   IF spec.func='strata_class_refusal_scope' THEN
     EXECUTE format('CREATE OR REPLACE FUNCTION private.strata_class_refusal_scope(acct text,market_name text,c jsonb,pin jsonb)
      RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS %L',modified);
   ELSE
     EXECUTE format('CREATE OR REPLACE FUNCTION private.%I() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS %L',spec.func,modified);
   END IF;
   IF NOT EXISTS(SELECT FROM pg_proc p WHERE p.oid=spec.fn AND NOT p.prosecdef
     AND p.proacl IS NOT DISTINCT FROM acl AND p.proowner=owner_oid AND p.prosrc=modified
     AND p.proconfig=ARRAY['search_path=pg_catalog'])
   THEN RAISE EXCEPTION 'held_recross_install_drift'; END IF;
 END LOOP;
END $recross$;
