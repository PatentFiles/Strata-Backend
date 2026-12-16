-- Retire unused deployment-maintenance machinery, not financial protections.
-- Historical rows and definitions remain immutable. No accounts are enabled,
-- disabled, approved, reconciled or started by this migration.
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
SET LOCAL row_security=off;
DO $retire$
DECLARE r record; item text; n bigint; row_digest text; signatures text[]; functions jsonb; triggers jsonb;
 before_state jsonb:='{}'; after_state jsonb:='{}'; archived jsonb:='{}'; archive_after jsonb:='{}'; before_guards jsonb; after_guards jsonb;
 archives text[]:=ARRAY['private.strata_maintenance_window_v1','private.strata_maintenance_serial_v1','private.strata_owner_maintenance_v1','private.strata_drain_plan_v1','private.strata_drain_trust_v1','private.strata_drain_observation_v1','private.strata_inventory_inbox_v1','private.strata_disable_receipt_v1','private.strata_boot_hold_v2','private.strata_pin_continuation_v1'];
 protected_tables text[]:=ARRAY['public.v13_production_account','private.kalshi_account_worker_lease','public.v13_live_money_policy','public.v13_production_position','public.v13_production_intent','public.v13_production_event'];
BEGIN
 IF current_user<>session_user OR current_setting('session_replication_role')<>'origin'
 OR current_setting('server_version_num')::int/10000<>17
 OR NOT pg_try_advisory_xact_lock(72521347) OR NOT pg_try_advisory_xact_lock(72521348)
 OR NOT ((session_user='postgres' AND current_database()='postgres'
  AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolcreaterole AND NOT rolsuper)
  AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin' AND rolsuper))
 OR (session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
  AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
  AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)))
 THEN RAISE EXCEPTION 'maintenance_retirement_operator_required'; END IF;
 IF to_regclass('private.strata_maintenance_retirement_v1') IS NOT NULL
 OR to_regclass('private.strata_successor_v2') IS NOT NULL OR to_regclass('private.strata_reactivation_release_v1') IS NOT NULL
 THEN RAISE EXCEPTION 'maintenance_retirement_requires_unused_schema'; END IF;
 LOCK TABLE public.v13_production_account,private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,
 public.v13_production_intent,public.v13_production_position,public.v13_production_event,
 public.v13_live_money_policy,private.strata_emergency_exit_reservations IN SHARE ROW EXCLUSIVE MODE;
 FOREACH item IN ARRAY archives LOOP
  IF to_regclass(item) IS NOT NULL THEN
   IF NOT EXISTS(SELECT FROM pg_class WHERE oid=to_regclass(item) AND relowner=current_user::regrole)
    THEN RAISE EXCEPTION 'maintenance_retirement_archive_owner_changed'; END IF;
   EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE',to_regclass(item));
   EXECUTE format('SELECT count(*) FROM %s',to_regclass(item)) INTO n;
   IF item<>ALL(archives[1:2]) AND n<>0 THEN RAISE EXCEPTION 'maintenance_retirement_cannot_erase_used_authority'; END IF;
  END IF;
 END LOOP;
 IF EXISTS(SELECT FROM (SELECT mw.phase FROM private.strata_maintenance_window_v1 mw ORDER BY mw.n DESC LIMIT 1) w WHERE phase<>'CLOSED')
 OR EXISTS(SELECT FROM private.kalshi_account_worker_lease WHERE state IS DISTINCT FROM 'released' OR arm_requested OR account_kill)
 OR EXISTS(SELECT FROM public.v13_production_account a WHERE reserved_micros<>0 OR blocked_reason IS NOT NULL
  OR NOT EXISTS(SELECT FROM private.strata_maintenance_flat_v1 f WHERE f.account_id=a.id))
 OR EXISTS(SELECT FROM public.v13_production_position WHERE quantity_hundredths<>0 OR basis_micros<>0)
 OR EXISTS(SELECT FROM private.strata_owner_arm_attempt p JOIN public.v13_production_account a ON a.id=p.execution_account_id AND a.owner_control_epoch=p.control_epoch WHERE p.state IN ('PREPARING','READY','STARTING','STARTED'))
 OR EXISTS(SELECT FROM private.kalshi_owner_topups WHERE state='active')
 OR EXISTS(SELECT FROM private.strata_manual_profit_withdrawals WHERE state IN ('prepared','attempted','pending','uncertain'))
 OR EXISTS(SELECT FROM private.kalshi_owner_shard_allocations WHERE state IN ('prepared','attempted','uncertain'))
 OR EXISTS(SELECT FROM private.kalshi_owner_pilot_transfers WHERE state IN ('prepared','attempted','uncertain'))
 OR EXISTS(SELECT FROM private.strata_auto_withdrawal_maintenance WHERE state IS DISTINCT FROM 'completed')
 THEN RAISE EXCEPTION 'maintenance_retirement_requires_closed_stopped_flat'; END IF;
 SELECT count(*) INTO n FROM pg_trigger t JOIN (VALUES
 ('public.v13_production_account'::regclass,'maintenance_enable'),
 ('private.kalshi_account_worker_lease'::regclass,'maintenance_claim'),
 ('private.kalshi_account_worker_lease'::regclass,'maintenance_reclaim'),
 ('private.strata_owner_arm_attempt'::regclass,'maintenance_arm'),
 ('public.v13_production_intent'::regclass,'maintenance_entry')) e(rel,name)
 ON t.tgrelid=e.rel AND t.tgname=e.name WHERE NOT t.tgisinternal AND t.tgenabled='O'
 AND t.tgfoid='private.strata_pin_fence_v1()'::regprocedure;
 IF n<>5 OR (SELECT count(*) FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure)<>5
 THEN RAISE EXCEPTION 'maintenance_retirement_trigger_drift'; END IF;
 FOREACH item IN ARRAY protected_tables LOOP
 IF to_regclass(item) IS NOT NULL THEN
  EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text),''''),''UTF8'')),''hex'') FROM %s t',to_regclass(item)) INTO n,row_digest;
  before_state:=before_state||jsonb_build_object(item,jsonb_build_object('rows',n,'sha256',row_digest));
 END IF;
END LOOP;
 FOREACH item IN ARRAY archives LOOP
 IF to_regclass(item) IS NOT NULL THEN
  EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text),''''),''UTF8'')),''hex'') FROM %s t',to_regclass(item)) INTO n,row_digest;
  archived:=archived||jsonb_build_object(item,jsonb_build_object('rows',n,'sha256',row_digest));
 END IF;
END LOOP;
 before_guards:=(SELECT jsonb_agg(jsonb_build_array(t.oid,pg_get_triggerdef(t.oid),pg_get_functiondef(t.tgfoid)) ORDER BY t.oid) FROM pg_trigger t
 WHERE NOT t.tgisinternal AND t.tgrelid IN ('public.v13_production_account'::regclass,'private.kalshi_account_worker_lease'::regclass,'private.strata_owner_arm_attempt'::regclass,'public.v13_production_intent'::regclass,'private.strata_emergency_exit_reservations'::regclass)
 AND t.tgfoid<>'private.strata_pin_fence_v1()'::regprocedure);
 SELECT jsonb_agg(pg_get_triggerdef(t.oid) ORDER BY tgname) INTO triggers FROM pg_trigger t WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure;
 SELECT jsonb_agg(jsonb_build_object('signature',p.oid::regprocedure::text,'definition',pg_get_functiondef(p.oid),'acl',to_jsonb(p.proacl)) ORDER BY p.oid),
 array_agg(p.oid::regprocedure::text ORDER BY p.oid) INTO functions,signatures
 FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='private'
 AND p.proname IN ('strata_maintenance_phase_v1','strata_disable_shared_v1','strata_continue_pin_v1','strata_hold_boot_v2');
 IF NOT 'private.strata_maintenance_phase_v1(uuid,text,text,text)'=ANY(signatures) THEN RAISE EXCEPTION 'maintenance_retirement_phase_missing'; END IF;
 CREATE TABLE private.strata_maintenance_retirement_v1(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 source_revision text NOT NULL,reason text NOT NULL,account_state_digest jsonb NOT NULL,archive_digest jsonb NOT NULL,
 previous_functions jsonb NOT NULL,previous_control_triggers jsonb NOT NULL,preserved_guards_digest text NOT NULL,
 automatic_resume boolean NOT NULL DEFAULT false CHECK(NOT automatic_resume));
 ALTER TABLE private.strata_maintenance_retirement_v1 ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON private.strata_maintenance_retirement_v1 FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service;
 CREATE FUNCTION private.strata_retired_deployment_maintenance() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $deny$
 BEGIN RAISE EXCEPTION 'deployment_maintenance_retired_use_normal_account_controls'; END $deny$;
 REVOKE ALL ON FUNCTION private.strata_retired_deployment_maintenance() FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service;
 FOR r IN SELECT tgname,tgrelid FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure LOOP
 EXECUTE format('DROP TRIGGER %I ON %s RESTRICT',r.tgname,r.tgrelid::regclass); END LOOP;
 FOREACH item IN ARRAY archives LOOP
 IF to_regclass(item) IS NOT NULL THEN
  EXECUTE format('CREATE TRIGGER zz_retired_maintenance_no_writes BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retired_deployment_maintenance()',to_regclass(item));
  EXECUTE format('REVOKE INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER ON %s FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service',to_regclass(item));
  FOR r IN SELECT attname FROM pg_attribute WHERE attrelid=to_regclass(item) AND attnum>0 AND NOT attisdropped LOOP
   EXECUTE format('REVOKE INSERT(%I),UPDATE(%I) ON %s FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service',r.attname,r.attname,to_regclass(item));
  END LOOP;
 END IF;
 END LOOP;
 FOR r IN SELECT proname,pg_get_function_identity_arguments(oid) args,pg_get_function_result(oid) result,oid FROM pg_proc WHERE oid::regprocedure::text=ANY(signatures) LOOP
 EXECUTE format('CREATE OR REPLACE FUNCTION private.%I(%s) RETURNS %s LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $disabled$ BEGIN RAISE EXCEPTION ''deployment_maintenance_retired_use_normal_account_controls''; END $disabled$',r.proname,r.args,r.result);
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,strata_api_runtime,strata_direct_review_service',r.oid::regprocedure);
 END LOOP;
 FOREACH item IN ARRAY protected_tables LOOP
 IF to_regclass(item) IS NOT NULL THEN
  EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text),''''),''UTF8'')),''hex'') FROM %s t',to_regclass(item)) INTO n,row_digest;
  after_state:=after_state||jsonb_build_object(item,jsonb_build_object('rows',n,'sha256',row_digest));
 END IF;
END LOOP;
 FOREACH item IN ARRAY archives LOOP
 IF to_regclass(item) IS NOT NULL THEN
  EXECUTE format('SELECT count(*),encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,chr(10) ORDER BY to_jsonb(t)::text),''''),''UTF8'')),''hex'') FROM %s t',to_regclass(item)) INTO n,row_digest;
  archive_after:=archive_after||jsonb_build_object(item,jsonb_build_object('rows',n,'sha256',row_digest));
 END IF;
END LOOP;
 after_guards:=(SELECT jsonb_agg(jsonb_build_array(t.oid,pg_get_triggerdef(t.oid),pg_get_functiondef(t.tgfoid)) ORDER BY t.oid) FROM pg_trigger t
 WHERE NOT t.tgisinternal AND t.tgrelid IN ('public.v13_production_account'::regclass,'private.kalshi_account_worker_lease'::regclass,'private.strata_owner_arm_attempt'::regclass,'public.v13_production_intent'::regclass,'private.strata_emergency_exit_reservations'::regclass)
 AND t.tgfoid<>'private.strata_pin_fence_v1()'::regprocedure);
 IF before_state IS DISTINCT FROM after_state OR before_guards IS DISTINCT FROM after_guards OR archived IS DISTINCT FROM archive_after
 THEN RAISE EXCEPTION 'maintenance_retirement_unexpected_financial_change'; END IF;
 INSERT INTO private.strata_maintenance_retirement_v1(source_revision,reason,account_state_digest,archive_digest,previous_functions,previous_control_triggers,preserved_guards_digest)
 VALUES('7f02f73b7dce21fa68923c3c6f3cf394581ec272','Owner-directed retirement of unused cross-account deployment maintenance',
 before_state,archived,functions,triggers,encode(sha256(convert_to(coalesce(before_guards::text,'null'),'UTF8')),'hex'));
 CREATE TRIGGER retirement_immutable BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON private.strata_maintenance_retirement_v1 FOR EACH STATEMENT EXECUTE FUNCTION private.strata_retired_deployment_maintenance();
END $retire$;
COMMIT;
