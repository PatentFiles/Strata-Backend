-- Add a new AAL2 decision for an unchanged Champion policy on a successor.
-- No data, approval or standing privileges are changed by this installer.
-- Lock the shared stopped scope. Unrelated saved preferences are never edited.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
SET LOCAL row_security=off;
DO $target$
BEGIN
 IF current_user<>session_user OR current_setting('session_replication_role')<>'origin'
    OR current_setting('server_version_num')::int/10000<>17
    OR NOT pg_try_advisory_xact_lock(72521347)
    OR NOT pg_try_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0))
    THEN RAISE EXCEPTION 'exclusive_pg17_installer_required'; END IF;
 IF session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
      AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
      AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper) THEN RETURN; END IF;
 IF session_user<>'postgres' OR current_database()<>'postgres'
    OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
    OR NOT EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper)
    OR NOT EXISTS(SELECT FROM private.strata_direct_review_custody_v1
       WHERE service_binding @> '{"projectId":"e254aec8-5b93-4938-b344-1020d5f854b4","environmentId":"76dec66a-693b-41b3-9a28-70278bad6a8f","serviceId":"264f8ac0-fceb-44ce-89ca-febcf35ba30b","authIssuer":"https://wqsmfbzfbiilhtzpqbrb.supabase.co/auth/v1","mode":"OWNER_ONLY"}'::jsonb)
    THEN RAISE EXCEPTION 'managed_installer_or_bound_service_missing'; END IF;
END $target$;
-- Row security off fails on hidden rows. Lock all mutable inputs while deciding,
-- including independent reservations, receipt cancellations and settlement events.
LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
 public.v13_production_intent,public.v13_production_position,public.v13_live_money_policy,
 private.strata_emergency_exit_reservations,private.strata_protective_exit_local_no_send,
 private.strata_economic_exit_discharge,
 private.strata_economic_settlement_receipt,public.v13_production_event,
 private.strata_economic_exit_discharge_cancel,private.strata_economic_settlement_cancel IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE private.strata_direct_review_custody_v1,private.strata_class_review_v2,
 private.strata_class_revocation_v2,private.strata_direct_rounding_authority,
 private.kalshi_owner_topups,private.strata_manual_profit_withdrawals,
 private.kalshi_owner_shard_allocations,private.kalshi_owner_pilot_transfers,
 private.strata_auto_withdrawal_maintenance IN SHARE ROW EXCLUSIVE MODE;
DO $check$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_proc g JOIN pg_roles w ON g.proowner=w.oid
    WHERE g.oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure AND w.rolname='strata_champion_policy_writer'
      AND NOT (w.rolsuper OR w.rolbypassrls OR w.rolcanlogin OR w.rolinherit OR w.rolcreaterole OR w.rolcreatedb OR w.rolreplication)
      AND g.prosecdef AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
      AND has_function_privilege('strata_direct_review_service',g.oid,'EXECUTE')
      AND NOT EXISTS(SELECT FROM pg_roles b WHERE b.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
           AND has_function_privilege(b.oid,g.oid,'EXECUTE'))
      AND NOT has_schema_privilege(w.oid,'private','CREATE')
      AND (encode(sha256(convert_to(g.prosrc,'UTF8')),'hex'),
       (SELECT encode(sha256(convert_to(q.prosrc,'UTF8')),'hex') FROM pg_proc q
          WHERE q.oid='private.strata_review_policy_guard()'::regprocedure AND NOT q.prosecdef)) IN
    (('ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3','594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52'),
     ('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc')))
    OR NOT EXISTS(SELECT FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
       WHERE t.tgrelid='public.v13_live_money_policy'::regclass AND t.tgfoid='private.strata_review_policy_guard()'::regprocedure
         AND t.tgname='review_immutable_class' AND t.tgenabled='O' AND t.tgtype=23 AND t.tgqual IS NULL
         AND NOT f.prosecdef AND f.proowner=current_user::regrole AND f.proconfig=ARRAY['search_path=pg_catalog'])
    THEN RAISE EXCEPTION 'policy_gate_or_trigger_mismatch'; END IF;

 -- The original installer creates policy tables. This transaction only replaces
 -- two exact procedures. Check every account for the identical financial proof,
 -- and additionally require disabled + kill on every account the gate can touch.
 IF NOT EXISTS(SELECT FROM pg_class WHERE oid='private.strata_maintenance_flat_v1'::regclass
        AND relowner=current_user::regrole AND reloptions @> ARRAY['security_barrier=true','security_invoker=false']
        AND encode(sha256(convert_to(pg_get_viewdef(oid,false),'UTF8')),'hex')='ac34b917e2785e174f548591e43577253c18b9f0755750509011adfe1d4a90d1')
    OR EXISTS(SELECT FROM public.v13_production_account a
      LEFT JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
      LEFT JOIN public.v13_live_money_policy p ON p.id=a.policy_id
      WHERE NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id)
        OR ((a.execution_enabled IS FALSE AND a.kill_switch IS TRUE)
   OR (a.execution_enabled AND NOT a.kill_switch AND a.commissioned
      AND a.owner_user_id IS NOT NULL AND a.subaccount=1 AND a.exchange_index=2
      AND a.cash_precision_verified AND a.cash_micros>=0 AND a.reconciled_at IS NOT NULL
      AND a.owner_control_epoch>0 AND a.revision>=0
      AND w.state='released' AND NOT w.arm_requested AND NOT w.account_kill
      AND w.released_at IS NOT NULL AND w.fencing_token>0
      AND w.owner_user_id=a.owner_user_id AND w.financial_account_id=a.kalshi_connection_id
      AND w.credential_fingerprint=a.key_fingerprint
      AND p.execution_account_id=a.id AND p.state='APPROVED'
      AND (a.owner_held_policy IS NULL OR a.owner_held_policy=jsonb_build_object(
        'name','HOLD_TO_SETTLEMENT_V1','ownerId',a.owner_user_id,'accountId',a.id,
        'policyId',a.policy_id,'policyHash',p.policy_hash)))) IS NOT TRUE)
    OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
    OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
    OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
    OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
    OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')

    OR EXISTS(SELECT FROM private.strata_direct_review_custody_v1 c WHERE c.revoked_at IS NULL
      AND NOT EXISTS(SELECT FROM private.strata_champion_clear_v2 ok WHERE ok.account_id=c.account_id))
    OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released'
       OR arm_requested IS DISTINCT FROM false OR account_kill IS DISTINCT FROM false)
    OR EXISTS(SELECT FROM private.strata_owner_arm_attempt r JOIN public.v13_production_account a ON r.execution_account_id=a.id
        WHERE r.control_epoch>a.owner_control_epoch OR (r.control_epoch=a.owner_control_epoch
          AND r.state IN ('PREPARING','READY','STARTING','STARTED')))
    OR EXISTS(SELECT FROM private.strata_direct_rounding_authority d JOIN public.v13_production_account a ON d.account_id=a.id
        WHERE d.state='APPROVED' AND d.revoked_at IS NULL AND
          (d.run_binding->>'epoch' IS NULL OR (d.run_binding->>'epoch')::numeric>=a.owner_control_epoch))
    OR EXISTS(SELECT FROM private.strata_emergency_exit_reservations r
          WHERE NOT EXISTS(SELECT FROM public.v13_production_account a WHERE a.id=r.execution_account_id))
    OR EXISTS(SELECT FROM public.v13_production_intent i WHERE i.reserved_micros IS DISTINCT FROM 0
          OR ((i.terminal AND i.state IN ('TERMINAL','BLOCKED')) IS NOT TRUE AND
            (i.kind IS DISTINCT FROM 'EXIT' OR private.strata_has_economic_exit_discharge(i.account_id,i.client_order_id) IS NOT TRUE)))
    OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='private.strata_has_economic_exit_discharge(text,text)'::regprocedure
          AND NOT prosecdef AND provolatile='s' AND proconfig @> ARRAY['search_path=pg_catalog, pg_temp']
          AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='2b7575922fe4e910c89fbb481db4c39b3f44ee9056fc7bfe5d78ecab1e949acf')
    OR NOT (SELECT count(DISTINCT (t.tgrelid,t.tgfoid,t.tgtype)) FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
      WHERE t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND NOT f.prosecdef AND t.tgqual IS NULL AND
       (t.tgrelid,t.tgfoid,t.tgtype,encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')) IN (
        ('private.strata_emergency_exit_reservations'::regclass,'private.strata_emergency_exit_transition_guard()'::regprocedure,31,'f1f066b6455da72d3966a1c52bdffbd93864d06061bfa3b392ca848b59b63781'),
        ('private.strata_economic_settlement_cancel'::regclass,'private.strata_economic_settlement_cancel_guard()'::regprocedure,27,'7515abac0caeb1764b677693f46df3a42ca9ed05140f3a3fd9b40d5f1b6f155d'),
        ('private.strata_economic_settlement_receipt'::regclass,'private.strata_economic_settlement_receipt_guard()'::regprocedure,31,'ae0819db355a53c569338a4d729b97ac4bd7a74036bee802f7d0a543d22437c8'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_guard()'::regprocedure,7,'0fc462d7ec135e0f1d0bc08966530bd3dad7bd3d38c81a4d310e7af3cb3c72a0'),
        ('private.strata_economic_exit_discharge'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096'),
        ('private.strata_economic_exit_discharge_cancel'::regclass,'private.strata_economic_exit_discharge_immutable()'::regprocedure,27,'79eb3a9b5c1a5f8671e6aae71fe9874ac74b93b389d24d60ee30494f252d2096')))=6
    OR NOT EXISTS(SELECT FROM pg_class v WHERE v.oid='private.strata_champion_clear_v2'::regclass
          AND v.relowner=current_user::regrole AND v.reloptions @> ARRAY['security_barrier=true','security_invoker=false']
          AND encode(sha256(convert_to(pg_get_viewdef(v.oid,false),'UTF8')),'hex')='15f2a36506ea1fab2ed7638507577d64f4d0d06c2b29bccc4fc5bd32efbeb2c3')
    OR EXISTS(SELECT 1 FROM public.v13_production_position WHERE quantity_hundredths<>0 OR basis_micros<>0)
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.v13_production_account'::regclass
         AND tgfoid='public.strata_check_owner_held_policy()'::regprocedure AND tgenabled='O')

  OR NOT EXISTS(SELECT FROM pg_proc WHERE oid='public.strata_check_owner_held_policy()'::regprocedure
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='bbb7c5349ac8827414f19a5c4329415b3bc41b5bf5d4dbbc7413561491511264')
  THEN RAISE EXCEPTION 'stopped_scope_required'; END IF;
END $check$;
DO $change$
DECLARE body text; digest text;
BEGIN
 SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='private.strata_review_policy_guard()'::regprocedure AND proowner=current_user::regrole;
 digest:=encode(sha256(convert_to(body,'UTF8')),'hex');
 IF digest='e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc' THEN RETURN; END IF;
 IF digest<>'594e25a237d8901b70cf052985899e89bdecb3e2475fe437298b8f9d54fe2c52' THEN RAISE EXCEPTION 'unrecognized_function'; END IF;
 body:=replace(body,$old$AND NEW.approved_at=c.confirmed_at AND p.entry_limit_source='SIGNAL_REFERENCE_OFFER'$old$,$new$AND NEW.approved_at=c.confirmed_at
        AND ((p.entry_limit_source='SIGNAL_REFERENCE_OFFER' AND NOT (c.evidence ? 'successorConsent'))
          OR (p.entry_limit_source=NEW.entry_limit_source
           AND c.evidence->>'successorConsent'='APPROVE_SAME_CHAMPION_TERMS_FOR_NEW_RELEASE_V1'
           AND c.decision=encode(sha256(convert_to(c.evidence::text,'UTF8')),'hex')
           AND EXISTS(SELECT 1 FROM private.strata_class_review_v2 prev
            WHERE prev.policy_id=p.id AND prev.policy_hash=p.policy_hash AND prev.confirmed_at=p.approved_at
              AND prev.account_id=c.account_id AND prev.owner_id=c.owner_id AND prev.release_sha<>c.release_sha
              AND prev.release_sha=c.evidence->>'previousRelease' AND prev.decision=c.evidence->>'previousDecision'
              AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 x WHERE x.policy_id=prev.policy_id))))$new$);
 IF encode(sha256(convert_to(body,'UTF8')),'hex')<>'e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc'
    THEN RAISE EXCEPTION 'function_patch_drift'; END IF;
 EXECUTE format($definition$CREATE OR REPLACE FUNCTION private.strata_review_policy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS %L$definition$,body);
END $change$;
DO $ownership$
BEGIN
 IF session_user='postgres' THEN
   IF pg_has_role(current_user,'strata_champion_policy_writer','SET')
      OR pg_has_role(current_user,'strata_champion_policy_writer','USAGE')
   THEN RAISE EXCEPTION 'unexpected_writer_membership'; END IF;
   GRANT strata_champion_policy_writer TO postgres WITH SET TRUE, INHERIT FALSE;
 END IF;
END $ownership$;
GRANT CREATE ON SCHEMA private TO strata_champion_policy_writer;
SET LOCAL ROLE strata_champion_policy_writer;
DO $change$
DECLARE body text; digest text;
BEGIN
 SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure AND proowner=current_user::regrole;
 digest:=encode(sha256(convert_to(body,'UTF8')),'hex');
 IF digest='5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35' THEN RETURN; END IF;
 IF digest<>'ddf87e5c00dece1eb8d3935c318f6ed64000bfb300418b8a5cd99108405c8ac3' THEN RAISE EXCEPTION 'unrecognized_function'; END IF;
 body:=replace(body,$old$ next_row public.v13_live_money_policy%ROWTYPE;$old$,$new$ next_row public.v13_live_money_policy%ROWTYPE;
 prev private.strata_class_review_v2%ROWTYPE;
 renewing boolean:=false;
 consent constant text:='APPROVE_SAME_CHAMPION_TERMS_FOR_NEW_RELEASE_V1';
 -- Other values (including verification times, fee origin and HOLD) must match.
 mutable_fields constant text[]:=ARRAY['previous','hash','sha','custody','source','epoch','issued','nonce',
    'previousFeeMs','feeConsent','previousModel','successorModel','previousRelease','previousDecision','successorConsent'];$new$);
 body:=replace(body,$old$ IF p.entry_limit_source='SIGNAL_REFERENCE_OFFER' THEN$old$,$new$ IF p.entry_limit_source=version_name THEN
   SELECT * INTO STRICT prev FROM private.strata_class_review_v2 r
    WHERE r.policy_id=p.id AND r.policy_hash=p.policy_hash AND r.account_id=p_account AND r.owner_id=p_subject
      AND r.confirmed_at=p.approved_at AND r.predecessor=p.supersedes_policy_id
      AND r.decision=encode(sha256(convert_to(r.evidence::text,'UTF8')),'hex');
   renewing:=prev.release_sha<>sha;
 END IF;
 IF renewing THEN
   -- Direct successor of the retired, expired technical slot only.
   IF (p.max_fee_evidence_age_ms BETWEEN 1 AND 5000 AND prev.confirmed_at<c.configured_at
     AND (NOT issue OR (mode='approve' AND p_input->>'successorConsent'=consent))
     AND NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 x WHERE x.policy_id=p.id)
     AND NOT EXISTS(SELECT FROM private.strata_class_review_v2 r WHERE r.account_id=p_account AND r.release_sha=sha)
     AND EXISTS(SELECT FROM private.kalshi_account_worker_lease l
       WHERE l.execution_account_id=p_account AND l.state='released' AND NOT l.arm_requested)
     AND EXISTS(SELECT FROM private.strata_direct_review_custody_v1 old_slot
       WHERE old_slot.id::text=prev.evidence->>'custody' AND old_slot.account_id=p_account
        AND old_slot.owner_user_id=p_subject AND old_slot.financial_account_id=c.financial_account_id
        AND old_slot.provider_connection_id=c.provider_connection_id AND old_slot.id<>c.id
        AND old_slot.execution_fingerprint=c.execution_fingerprint
        AND old_slot.verification_fingerprint=c.verification_fingerprint
        AND old_slot.configured_at<=prev.confirmed_at AND prev.confirmed_at<old_slot.valid_until
        AND old_slot.valid_until<=old_slot.revoked_at AND old_slot.revoked_at=c.configured_at
        AND old_slot.service_binding->>'issuerRevision'=prev.release_sha
        AND old_slot.service_binding->>'issuerSourceDigest'=prev.evidence->>'source'
        AND old_slot.service_binding-ARRAY['issuerRevision','issuerSourceDigest']
           =p_binding-ARRAY['issuerRevision','issuerSourceDigest'])) IS NOT TRUE THEN RETURN NULL; END IF;
 ELSIF p_input ? 'successorConsent' THEN RETURN NULL;
 END IF;
 IF p.entry_limit_source='SIGNAL_REFERENCE_OFFER' OR renewing THEN$new$);
 body:=replace(body,$old$ fingerprint:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');$old$,$new$ IF renewing THEN
   IF (proof-mutable_fields) IS DISTINCT FROM (prev.evidence-mutable_fields)
      OR (prev.evidence->>'successorModel') IS DISTINCT FROM source_model::text
      OR prev.evidence->>'nonce'=p_input->>'nonce'
      THEN RETURN NULL; END IF;
   proof:=proof||jsonb_build_object('previousRelease',prev.release_sha,
       'previousDecision',prev.decision,'successorConsent',consent);
 END IF;
 fingerprint:=encode(sha256(convert_to(proof::text,'UTF8')),'hex');$new$);
 body:=replace(body,$old$'modelConsent',proof->>'modelConsent');$old$,$new$'modelConsent',proof->>'modelConsent')
     || CASE WHEN renewing THEN jsonb_build_object('previousRelease',prev.release_sha,'successorConsent',consent)
             ELSE '{}'::jsonb END;$new$);
 IF encode(sha256(convert_to(body,'UTF8')),'hex')<>'5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35'
    THEN RAISE EXCEPTION 'function_patch_drift'; END IF;
 EXECUTE format($definition$CREATE OR REPLACE FUNCTION private.strata_champion_policy_gate_v2(
 p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,p_input jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS %L$definition$,body);
END $change$;
RESET ROLE;
REVOKE CREATE ON SCHEMA private FROM strata_champion_policy_writer;
DO $cleanup$
BEGIN
 IF session_user='postgres' THEN
   REVOKE strata_champion_policy_writer FROM postgres;
 END IF;
 IF EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid=m.grantor JOIN pg_roles u ON u.oid=m.member
     WHERE m.member='strata_champion_policy_writer'::regrole OR
       (m.roleid='strata_champion_policy_writer'::regrole AND NOT (
        g.oid=10 AND g.rolname='supabase_admin' AND g.rolsuper AND u.rolname='postgres'
        AND u.rolcreaterole AND NOT u.rolsuper AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option)))
 THEN RAISE EXCEPTION 'writer_membership_drift'; END IF;
 IF NOT EXISTS(SELECT FROM pg_proc g JOIN pg_roles w ON g.proowner=w.oid
    WHERE g.oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure AND w.rolname='strata_champion_policy_writer'
      AND NOT (w.rolsuper OR w.rolbypassrls OR w.rolcanlogin OR w.rolinherit OR w.rolcreaterole OR w.rolcreatedb OR w.rolreplication)
      AND g.prosecdef AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on'] AND cardinality(g.proconfig)=2
      AND has_function_privilege('strata_direct_review_service',g.oid,'EXECUTE')
      AND NOT EXISTS(SELECT FROM pg_roles b WHERE b.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
           AND has_function_privilege(b.oid,g.oid,'EXECUTE'))
      AND NOT has_schema_privilege(w.oid,'private','CREATE')
      AND (encode(sha256(convert_to(g.prosrc,'UTF8')),'hex'),
       (SELECT encode(sha256(convert_to(q.prosrc,'UTF8')),'hex') FROM pg_proc q
          WHERE q.oid='private.strata_review_policy_guard()'::regprocedure AND NOT q.prosecdef)) IN
    (('5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35','e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc')))
    OR NOT EXISTS(SELECT FROM pg_trigger t JOIN pg_proc f ON f.oid=t.tgfoid
       WHERE t.tgrelid='public.v13_live_money_policy'::regclass AND t.tgfoid='private.strata_review_policy_guard()'::regprocedure
         AND t.tgname='review_immutable_class' AND t.tgenabled='O' AND t.tgtype=23 AND t.tgqual IS NULL
         AND NOT f.prosecdef AND f.proowner=current_user::regrole AND f.proconfig=ARRAY['search_path=pg_catalog'])
    THEN RAISE EXCEPTION 'policy_gate_or_trigger_mismatch'; END IF;
END $cleanup$;
COMMIT;
