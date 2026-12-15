-- Must be run through the real worker login. Combine with the existing
-- native, run, Champion and owner maintenance checks. Require one row,
-- all five booleans true and the externally verified exact tuple.
-- No ticket, lease, credentials or financial data are read or changed.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='8s';
SET LOCAL lock_timeout='1200ms';
WITH identity AS MATERIALIZED (SELECT * FROM private.strata_generation_status_v2()),
reachable AS (SELECT oid,rolname FROM pg_roles WHERE pg_has_role(session_user,oid,'SET')
                OR pg_has_role(session_user,oid,'USAGE')),
expected(name,digest,online,is_worker) AS (VALUES
 ('strata_closed_release_v2','6a844d74ade0d8ca12b0ce90eebd23855c1b269785b41ba5c476181ecd985fc7',false,false),
 ('strata_successor_immutable_v2','974e8c109d7028deb879c169f90aa09be04738d24486401b91c3dc0890d0797f',false,false),
 ('strata_successor_login_v2','cc223c3df4991252c90ed54be8da83e4215ed1088cd5ac9565af9e142c8c6f41',false,false),
 ('strata_generation_status_v2','825aa6f7fa8c2818bbeb12e63f0f21cdcfd1bac982a2704479865106abb9174e',true,true),
 ('strata_generation_current_v2','f403afac38061861256db365780bf43515306f07c7f89dc64e780a43de6075fc',true,true),
 ('strata_generation_admit_v2','7bec290ef4a0054d1357507903084234b72eb63b21633c9f0364a2ff796d276b',true,true),
 ('strata_disable_guard_v1','d6ae2984ec5a705b4cfca839eeb42ba8b042cb242e169dcfa229870346245504',true,false),
 ('strata_generation_seal_v2','df30e70c7590edbdc21c2da1dad8e79285875e4cf047a39d25aeee6fcdd1223f',true,false),
 ('strata_enroll_successor_v2','f45bc9a6511623fe7df43bb824eb5323557fe0926a48e54a4f8ab2ada88aaaf5',false,false),
 ('strata_revoke_successor_v2','43be83b8616c64709f40eeb4e2d7d4a14883c88a17e340230211e65d85aca7c9',false,false)
), gates AS (
 SELECT p.*,e.digest,e.online,e.is_worker FROM pg_proc p JOIN expected e ON e.name=p.proname
 WHERE p.pronamespace='private'::regnamespace
), retained(rel) AS (VALUES
 ('private.strata_successor_v2'::regclass),('private.strata_successor_revocation_v2'::regclass),
 ('private.strata_generation_run_v2'::regclass),('private.strata_generation_entry_v2'::regclass),
 ('private.strata_generation_ticket_v2'::regclass)
), locks(rel,rd,upd) AS (VALUES
 ('private.strata_maintenance_serial_v1'::regclass,'singleton,generation','singleton'),
 ('public.v13_production_account'::regclass,'id,owner_user_id,owner_control_epoch,key_fingerprint,kalshi_connection_id,reserved_micros,execution_enabled,kill_switch,commissioned,blocked_reason,policy_id,fee_artifact_digest','id'),
 ('private.kalshi_account_worker_lease'::regclass,'execution_account_id,owner_user_id,account_kill,financial_account_id,credential_fingerprint,state,arm_requested,fencing_token,holder_id','execution_account_id'),
 ('private.strata_owner_arm_attempt'::regclass,'request_id,execution_account_id,owner_user_id,control_epoch,release_commit_sha,scope_digest,expires_at,state,final_fee_digest,final_key_fingerprint,final_policy_hash,final_stake_cents','request_id'),
 ('public.v13_production_intent'::regclass,'id,account_id,kind,state,terminal','id'),
 ('public.v13_live_money_policy'::regclass,'id,execution_account_id,state,policy_hash','id'),
 ('public.strata_configured_stake'::regclass,'execution_account_id,configured_stake_cents','execution_account_id')
), expected_triggers(rel,name,kind,fn) AS (VALUES
 ('public.v13_production_account'::regclass,'shared_disable_account',29,'private.strata_disable_guard_v1()'::regprocedure),
 ('private.kalshi_account_worker_lease'::regclass,'shared_disable_lease',29,'private.strata_disable_guard_v1()'::regprocedure),
 ('private.strata_owner_arm_attempt'::regclass,'shared_disable_arm',21,'private.strata_disable_guard_v1()'::regprocedure),
 ('public.v13_production_intent'::regclass,'shared_disable_entry',21,'private.strata_disable_guard_v1()'::regprocedure),
 ('private.strata_owner_maintenance_v1'::regclass,'shared_disable_owner',5,'private.strata_disable_guard_v1()'::regprocedure),
 ('private.strata_generation_ticket_v2'::regclass,'shared_generation_seal',21,'private.strata_generation_seal_v2()'::regprocedure),
 ('private.strata_successor_v2'::regclass,'release_retained',58,'private.strata_successor_immutable_v2()'::regprocedure),
 ('private.strata_successor_revocation_v2'::regclass,'release_revocation_retained',58,'private.strata_successor_immutable_v2()'::regprocedure)
)
SELECT current_user=session_user AND current_setting('role')='none' AND current_setting('row_security')='on'
 AND current_setting('session_replication_role')='origin' AND current_setting('transaction_read_only')='on'
 AND pg_has_role(session_user,'strata_api_runtime','USAGE')
 AND NOT EXISTS(SELECT FROM reachable r JOIN pg_roles p USING(oid) WHERE p.rolsuper OR p.rolcreaterole OR p.rolcreatedb
   OR p.rolbypassrls OR p.rolreplication OR p.rolname IN ('strata_generation_writer','strata_direct_review_service',
     'strata_direct_review_writer','strata_champion_policy_writer','strata_maintenance_observer','postgres','service_role'))
 AS restricted,
 NOT EXISTS(SELECT FROM retained t JOIN pg_class c ON c.oid=t.rel CROSS JOIN reachable r
   WHERE NOT c.relrowsecurity OR c.relowner=r.oid OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
    OR has_table_privilege(r.oid,c.oid,'TRIGGER,DELETE,TRUNCATE'))
 AND NOT EXISTS(SELECT FROM reachable r CROSS JOIN gates g
   WHERE has_function_privilege(r.oid,g.oid,'EXECUTE') IS DISTINCT FROM
         (g.is_worker AND r.rolname=session_user) OR has_function_privilege(r.oid,g.oid,'EXECUTE WITH GRANT OPTION'))
 AND NOT EXISTS(SELECT FROM gates g CROSS JOIN pg_roles r
    WHERE r.rolname IN ('strata_api_runtime','strata_direct_review_service','strata_direct_review_writer',
      'service_role','authenticated','anon','strata_maintenance_observer') AND has_function_privilege(r.oid,g.oid,'EXECUTE'))
 AS isolated,
 EXISTS(SELECT FROM pg_roles w WHERE w.rolname='strata_generation_writer'
   AND NOT (w.rolsuper OR w.rolcreaterole OR w.rolcreatedb OR w.rolcanlogin OR w.rolinherit OR w.rolbypassrls OR w.rolreplication)
   AND NOT has_schema_privilege(w.oid,'private','CREATE')
   AND NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles grantor ON grantor.oid=m.grantor
     WHERE m.member=w.oid OR (m.roleid=w.oid AND NOT
       (m.member='postgres'::regrole AND m.admin_option AND NOT m.set_option AND NOT m.inherit_option
        AND grantor.oid=10 AND grantor.rolsuper)))
   AND has_schema_privilege(w.oid,'private','USAGE') AND has_schema_privilege(w.oid,'public','USAGE')
   AND has_function_privilege(w.oid,'private.strata_successor_login_v2(oid,text)','EXECUTE')
   AND has_column_privilege(w.oid,'private.strata_maintenance_flat_v1','account_id','SELECT')
   AND NOT EXISTS(SELECT FROM (VALUES
      ('private.strata_disable_receipt_v1'::regclass,'window_id,target_sha,bridge_sha,generation,target_tree'),
      ('private.strata_maintenance_window_v1'::regclass,'n,window_id,phase,target_sha,bridge_sha')
     ) req(rel,cols), unnest(string_to_array(req.cols,',')) col
     WHERE NOT has_column_privilege(w.oid,req.rel,col,'SELECT'))
   AND NOT EXISTS(SELECT FROM locks l JOIN pg_class c ON c.oid=l.rel WHERE NOT c.relrowsecurity OR c.relowner=w.oid
      OR NOT has_column_privilege(w.oid,l.rel,l.upd,'UPDATE')
      OR EXISTS(SELECT FROM unnest(string_to_array(l.rd,',')) col
         WHERE NOT has_column_privilege(w.oid,l.rel,col,'SELECT'))
      OR EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=l.rel AND a.attnum>0 AND NOT a.attisdropped AND
         ((a.attname::text<>l.upd AND has_column_privilege(w.oid,l.rel,a.attnum,'UPDATE'))
           OR (a.attname::text<>ALL(string_to_array(l.rd,',')) AND has_column_privilege(w.oid,l.rel,a.attnum,'SELECT'))))
      OR has_table_privilege(w.oid,l.rel,'DELETE,TRUNCATE,TRIGGER') OR has_any_column_privilege(w.oid,l.rel,'INSERT')
      OR NOT EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=l.rel AND p.polname='shared_no_write_v2'
        AND NOT p.polpermissive AND p.polcmd='w' AND w.oid=ANY(p.polroles) AND pg_get_expr(p.polwithcheck,p.polrelid)='false'))
   AND NOT EXISTS(SELECT FROM (VALUES
      ('private.strata_generation_run_v2'::regclass,'request,account,owner_id,epoch,generation,auth_digest,reviewed_scope,key_digest','ready_token,holder,token,claimed_at'),
      ('private.strata_generation_entry_v2'::regclass,'intent_id,request,prepared','dispatched,admitted'),
      ('private.strata_generation_ticket_v2'::regclass,'request,xid,purpose,auth_expiry,intent','xid,purpose,auth_expiry,intent')
     ) req(rel,ins,upd) JOIN pg_attribute a ON a.attrelid=req.rel AND a.attnum>0 AND NOT a.attisdropped
     WHERE has_column_privilege(w.oid,req.rel,a.attnum,'INSERT') IS DISTINCT FROM (a.attname::text=ANY(string_to_array(req.ins,',')))
        OR has_column_privilege(w.oid,req.rel,a.attnum,'UPDATE') IS DISTINCT FROM (a.attname::text=ANY(string_to_array(req.upd,','))))
   AND NOT EXISTS(SELECT FROM retained t WHERE NOT has_table_privilege(w.oid,t.rel,'SELECT')
     OR has_table_privilege(w.oid,t.rel,'DELETE,TRUNCATE,TRIGGER')
     OR (t.rel IN ('private.strata_successor_v2'::regclass,'private.strata_successor_revocation_v2'::regclass)
       AND has_any_column_privilege(w.oid,t.rel,'INSERT,UPDATE'))))
 AS writer_confined,
 (SELECT count(*)=10 AND count(DISTINCT proname)=10 AND bool_and(
      encode(sha256(convert_to(prosrc,'UTF8')),'hex')=digest
      AND proowner=CASE WHEN online THEN 'strata_generation_writer'::regrole ELSE 'postgres'::regrole END
      AND prosecdef=online AND proconfig @> ARRAY['search_path=pg_catalog']
      AND (NOT online OR (cardinality(proconfig)=2 AND proconfig @> ARRAY['row_security=on'])))
     FROM gates)
 AND (SELECT count(*)=8 FROM expected_triggers e JOIN pg_trigger t
     ON (t.tgrelid,t.tgname,t.tgtype,t.tgfoid)=(e.rel,e.name,e.kind,e.fn)
     WHERE t.tgenabled='O' AND NOT t.tgisinternal AND t.tgqual IS NULL AND t.tgnargs=0
      AND (e.name<>'shared_generation_seal' OR (t.tgdeferrable AND t.tginitdeferred)))
 AS guards,
 (SELECT count(*)=1 FROM identity) AS current_release,
 (SELECT release_sha FROM identity) AS release_sha, (SELECT tree_sha FROM identity) AS tree_sha,
 (SELECT generation::text FROM identity) AS generation, (SELECT window_id FROM identity) AS window_id;
COMMIT;
