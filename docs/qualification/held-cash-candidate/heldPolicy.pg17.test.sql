-- Disposable PG17 only. Run in the transaction immediately after the reviewed
-- fragment with SET LOCAL search_path=pg_catalog. Reads the real catalog CHECK
-- and probes the trigger on a temporary typed relation. No persistent writes.
DO $held_verify$
DECLARE
 pred text; body text; body_digest text; base_row jsonb; data_row jsonb; money jsonb;
 accepted boolean; amount integer; mutation jsonb; cases integer:=0;
BEGIN
 IF (current_user=session_user AND session_user='v13_test' AND current_database() ~ '^v13_disposable_[0-9]+$'
     AND current_setting('server_version_num')::integer/10000=17
     AND current_setting('session_replication_role')='origin' AND current_setting('search_path')='pg_catalog'
     AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
     AND EXISTS(SELECT FROM pg_roles WHERE rolname=session_user AND rolsuper)) IS NOT TRUE
 THEN RAISE EXCEPTION 'isolated_pg17_test_only'; END IF;
 SELECT pg_get_expr(conbin,conrelid,false) INTO STRICT pred FROM pg_constraint
  WHERE conrelid='public.v13_live_money_policy'::regclass AND conname='v13_live_money_policy_entry_mode_check'
    AND convalidated AND contype='c' AND encode(sha256(convert_to(pg_get_constraintdef(oid,false),'UTF8')),'hex')
      ='80681cfa190eb9dddd95b10e4cc9b95064920ce1187fc56ff1046a8882c9c01e';
 SELECT f.prosrc INTO STRICT body FROM pg_proc f JOIN pg_trigger t ON t.tgfoid=f.oid
  WHERE t.tgrelid='public.v13_live_money_policy'::regclass AND t.tgname='review_immutable_class'
    AND t.tgenabled='O' AND t.tgtype=23 AND t.tgqual IS NULL AND f.proowner=current_user::regrole
    AND f.oid='private.strata_review_policy_guard()'::regprocedure AND NOT f.prosecdef
    AND f.proconfig=ARRAY['search_path=pg_catalog'];
 body_digest:=encode(sha256(convert_to(body,'UTF8')),'hex');
 IF body_digest NOT IN ('27b621e70399b2881630961edc0a397441c1e8bd9bceb59742b6849224beb39a',
                        'aaf959daaede5b07a2142a6c079e3ffdadf074a515de1e278d40eceea0250729')
 THEN RAISE EXCEPTION 'unexpected_test_guard'; END IF;

 base_row:='{"entry_time_in_force":"IOC",
   "entry_limit_source":"DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1",
   "state":"APPROVED","version":2,"supersedes_policy_id":"prior",
   "strategy_parameter_set_id":"v13-champion-2-c52-confirm53",
   "strategy_parameter_hash":"314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161",
   "entry_policy_version":"v13-first-qualifying-cross-v2","require_full_depth":true,"max_open_positions":1,
   "capital_limit_cents":4500,"max_entry_stake_cents":1500,"max_entry_all_in_cents":1500,
   "max_daily_loss_cents":4500,"max_total_loss_cents":4500,"max_quote_age_ms":5000,"max_fee_evidence_age_ms":5000,
   "approved_by":"test","created_by":"test","champion_selected_by":"test",
   "fee_policy_version":"owner_attested_historical_terms_v1"}'::jsonb;
 FOREACH amount IN ARRAY ARRAY[-1,0,499,500,1500,2000,2500,3000,3327,2500000,2500001]
 LOOP
   money:=jsonb_build_object('capital_limit_cents',amount,'max_entry_stake_cents',amount,
      'max_entry_all_in_cents',amount,'max_daily_loss_cents',amount,'max_total_loss_cents',amount);
   EXECUTE format('SELECT (%s) IS TRUE FROM jsonb_populate_record(NULL::public.v13_live_money_policy,$1)',pred)
     INTO STRICT accepted USING base_row||money;
   IF accepted IS DISTINCT FROM (amount BETWEEN 500 AND 2500000)
     THEN RAISE EXCEPTION 'cash_bounds_case_failed_%',amount; END IF;
   cases:=cases+1;
 END LOOP;
 data_row:=base_row||'{"capital_limit_cents":2000,"max_entry_stake_cents":2000,"max_entry_all_in_cents":2000,
                          "max_daily_loss_cents":2000,"max_total_loss_cents":2000}'::jsonb;
 FOR mutation IN SELECT value FROM jsonb_array_elements('[
   {"capital_limit_cents":2001},{"max_entry_stake_cents":2001},{"max_entry_all_in_cents":2001},
   {"max_daily_loss_cents":2001},{"max_total_loss_cents":2001},{"capital_limit_cents":null},
   {"max_entry_stake_cents":null},{"max_entry_all_in_cents":null},{"max_daily_loss_cents":null},
   {"max_total_loss_cents":null},{"max_quote_age_ms":5001},{"max_fee_evidence_age_ms":5001},
   {"max_open_positions":2},{"approved_by":"other"},{"require_full_depth":false},{"entry_time_in_force":"GTC"},
   {"strategy_parameter_set_id":"other"},{"fee_policy_version":"other"},{"entry_limit_source":"other"}]'::jsonb)
 LOOP
   EXECUTE format('SELECT (%s) IS TRUE FROM jsonb_populate_record(NULL::public.v13_live_money_policy,$1)',pred)
     INTO STRICT accepted USING data_row||mutation;
   IF accepted IS DISTINCT FROM false THEN RAISE EXCEPTION 'invalid_cash_terms_accepted_%',mutation; END IF;
   cases:=cases+1;
 END LOOP;
 FOREACH mutation IN ARRAY ARRAY['{}'::jsonb,'{"entry_limit_source":"SIGNAL_REFERENCE_OFFER","max_open_positions":2}'::jsonb]
 LOOP
   EXECUTE format('SELECT (%s) IS TRUE FROM jsonb_populate_record(NULL::public.v13_live_money_policy,$1)',pred)
     INTO STRICT accepted USING base_row||mutation;
   IF accepted IS DISTINCT FROM true THEN RAISE EXCEPTION 'legacy_terms_rejected'; END IF;
   cases:=cases+1;
 END LOOP;
 -- No live policy, custody, receipt or identity is created or modified.
 CREATE TEMP TABLE held_policy_probe ON COMMIT DROP AS SELECT * FROM public.v13_live_money_policy WITH NO DATA;
 INSERT INTO pg_temp.held_policy_probe SELECT * FROM jsonb_populate_record(NULL::public.v13_live_money_policy,base_row);
 CREATE TRIGGER probe_immutable BEFORE INSERT OR UPDATE ON pg_temp.held_policy_probe
   FOR EACH ROW EXECUTE FUNCTION private.strata_review_policy_guard();
 BEGIN
   INSERT INTO pg_temp.held_policy_probe SELECT * FROM jsonb_populate_record(NULL::public.v13_live_money_policy,data_row);
   RAISE EXCEPTION 'accepted_unreviewed_cash';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'held_cash_transition_unverified' THEN RAISE; END IF;
 END;
 BEGIN
   INSERT INTO pg_temp.held_policy_probe SELECT * FROM jsonb_populate_record(NULL::public.v13_live_money_policy,base_row);
   RAISE EXCEPTION 'accepted_unreviewed_legacy';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'new_owner_policy_required' THEN RAISE; END IF;
 END;
 BEGIN
   UPDATE pg_temp.held_policy_probe SET max_entry_stake_cents=2000;
   RAISE EXCEPTION 'accepted_policy_mutation';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM<>'immutable_ceiling' THEN RAISE; END IF;
 END;
 UPDATE pg_temp.held_policy_probe SET state='REVOKED' WHERE state='APPROVED';
 IF NOT FOUND THEN RAISE EXCEPTION 'legacy_revocation_broken'; END IF;
 DROP TABLE pg_temp.held_policy_probe;
 RAISE NOTICE 'held policy PG17 checks %, trigger probes 4, guard %',cases,body_digest;
END $held_verify$;
