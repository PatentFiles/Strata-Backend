-- Source for direct-review-plan.mjs schema. No login, password or customer data.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtextextended('strata:owner-review-install:v1',0));
DO $install$
DECLARE
  service_oid oid:=to_regrole('strata_direct_review_service');
  writer_oid oid:=to_regrole('strata_direct_review_writer');
  gate_oid oid:=to_regprocedure('private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)');
  relation text;
  initial boolean;
BEGIN
  IF current_user<>'postgres' OR session_user<>current_user OR current_setting('server_version_num')::int/10000<>17
    OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolcreaterole AND NOT rolsuper)
    OR current_setting('session_replication_role')<>'origin' THEN RAISE EXCEPTION 'managed_pg17_owner_required'; END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN (
       'public.v13_production_account'::regclass,'private.kalshi_connection_credentials'::regclass,
       'private.strata_direct_rounding_authority'::regclass)
       AND relrowsecurity AND relowner=current_user::regrole)<>3
    OR NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='private.strata_runtime_auth_user_v1'::regclass
       AND tgname='strata_runtime_auth_user_no_mutation_v1' AND tgenabled IN ('A','O'))
    OR (SELECT count(*) FROM pg_trigger t JOIN pg_proc p ON t.tgfoid=p.oid
       WHERE t.tgrelid='private.strata_direct_rounding_authority'::regclass AND t.tgenabled IN ('A','O')
         AND NOT p.prosecdef AND (t.tgname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')) IN (
         ('serialize_direct_rounding_authority','3f205fbd55a308a0f23970ec688e8cc9449e98b9aadfcd378a3925ffa616e01a'),
         ('reject_direct_rounding_truncate','8ac57501aaf472eb21585ad7fb812b6de67a09bbcecb5c742986edfff529fd30')))<>2
    THEN RAISE EXCEPTION 'owner_review_base_schema_mismatch'; END IF;
  initial:=service_oid IS NULL AND writer_oid IS NULL AND gate_oid IS NULL
    AND to_regclass('private.strata_direct_rounding_review_audit') IS NULL
    AND to_regclass('private.strata_direct_review_custody_v1') IS NULL;
  IF initial THEN
    CREATE ROLE strata_direct_review_service NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
    CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
    GRANT USAGE ON SCHEMA private TO strata_direct_review_service,strata_direct_review_writer;
    -- Only an uncommitted transfer can use this SET edge and schema CREATE.
    GRANT strata_direct_review_writer TO postgres WITH SET TRUE, INHERIT FALSE;
    GRANT CREATE ON SCHEMA private TO strata_direct_review_writer;
    EXECUTE $owner_schema$
-- @@AUDIT@@
-- @@GATE@@
    $owner_schema$;
    REVOKE CREATE ON SCHEMA private FROM strata_direct_review_writer;
    SET LOCAL ROLE strata_direct_review_writer;
    GRANT EXECUTE ON FUNCTION private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text) TO strata_direct_review_service;
    RESET ROLE;
    REVOKE strata_direct_review_writer FROM postgres;
    IF NOT has_schema_privilege('strata_direct_review_writer','public','USAGE') THEN
      GRANT USAGE ON SCHEMA public TO strata_direct_review_writer;
    END IF;
    GRANT SELECT(id,email_confirmed_at,banned_until),UPDATE(id)
      ON private.strata_runtime_auth_user_v1 TO strata_direct_review_writer;
    GRANT SELECT(id,owner_user_id,kalshi_connection_id,key_fingerprint,commissioned,subaccount,exchange_index),
      UPDATE(id) ON public.v13_production_account TO strata_direct_review_writer;
    GRANT SELECT(owner_user_id,financial_account_id,provider_connection_id,key_fingerprint,role,revoked_at,verified_at,verification_reason),
      UPDATE(id) ON private.kalshi_connection_credentials TO strata_direct_review_writer;
    GRANT SELECT,UPDATE(id) ON private.strata_direct_review_custody_v1 TO strata_direct_review_writer;
    GRANT SELECT,UPDATE(state,revoked_at),INSERT(account_id,scope_generation,owner_user_id,
      documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,
      reviewed_by_user_id,issued_at,expires_at,review_provenance,revoked_at)
      ON private.strata_direct_rounding_authority TO strata_direct_review_writer;
    GRANT INSERT ON private.strata_direct_rounding_review_audit TO strata_direct_review_writer;
    FOREACH relation IN ARRAY ARRAY['public.v13_production_account','private.kalshi_connection_credentials',
       'private.strata_direct_review_custody_v1'] LOOP
      EXECUTE format('CREATE POLICY direct_owner_select_v1 ON %s FOR SELECT TO strata_direct_review_writer USING(true)',relation);
      EXECUTE format('CREATE POLICY direct_owner_lock_v1 ON %s FOR UPDATE TO strata_direct_review_writer USING(true) WITH CHECK(false)',relation);
      EXECUTE format('CREATE POLICY direct_owner_no_edit_v1 ON %s AS RESTRICTIVE FOR UPDATE TO strata_direct_review_writer USING(true) WITH CHECK(false)',relation);
    END LOOP;
    CREATE POLICY direct_owner_history_v1 ON private.strata_direct_rounding_authority
      FOR SELECT TO strata_direct_review_writer USING(true);
    CREATE POLICY direct_owner_record_v1 ON private.strata_direct_rounding_authority
      FOR INSERT TO strata_direct_review_writer WITH CHECK (
       reviewed_by_user_id=owner_user_id AND ((state='APPROVED' AND review_provenance='OWNER_APPROVED')
         OR (state='REVOKED' AND review_provenance='OWNER_REVOKED' AND revoked_at IS NOT NULL)));
    CREATE POLICY direct_owner_retire_v1 ON private.strata_direct_rounding_authority
      FOR UPDATE TO strata_direct_review_writer USING(state='APPROVED' AND review_provenance='OWNER_APPROVED'
        AND reviewed_by_user_id=owner_user_id) WITH CHECK(state='REVOKED' AND revoked_at IS NOT NULL);
    CREATE POLICY direct_owner_audit_v1 ON private.strata_direct_rounding_review_audit
      FOR INSERT TO strata_direct_review_writer WITH CHECK (
        review_bytes::jsonb->>'kind'='DIRECT_ACCOUNT_OWNER_DECISION_V1'
        AND review_bytes::jsonb->>'provenance' IN ('OWNER_APPROVED','OWNER_REVOKED'));
    COMMENT ON FUNCTION private.protect_direct_review_provenance_v1() IS 'strata-owner-plan:@@INSTALL_DIGEST@@';
    service_oid:='strata_direct_review_service'::regrole;
    writer_oid:='strata_direct_review_writer'::regrole;
    gate_oid:='private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)'::regprocedure;
  END IF;
  -- Never repair a pre-existing role, adopt a partial deployment, change an
  -- installed password, or grant permissions to make a second pass succeed.
  IF service_oid IS NULL OR writer_oid IS NULL OR gate_oid IS NULL
    OR obj_description(to_regprocedure('private.protect_direct_review_provenance_v1()'),'pg_proc')
         IS DISTINCT FROM 'strata-owner-plan:@@INSTALL_DIGEST@@'
    OR NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=gate_oid AND proowner=writer_oid AND prosecdef
      AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='@@GATE_DIGEST@@'
      AND has_function_privilege(service_oid,oid,'EXECUTE'))
    OR EXISTS(SELECT 1 FROM pg_roles WHERE oid IN (writer_oid,service_oid)
       AND (rolsuper OR rolinherit OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
         OR (oid=writer_oid AND rolcanlogin) OR has_schema_privilege(oid,'private','CREATE')))
    OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE member IN (writer_oid,service_oid)
        OR (roleid IN (writer_oid,service_oid) AND NOT (member=current_user::regrole AND grantor=10
          AND admin_option AND NOT inherit_option AND NOT set_option)))
    OR EXISTS(SELECT 1 FROM pg_roles r WHERE NOT rolsuper AND pg_has_role(r.oid,'strata_api_runtime','MEMBER')
      AND NOT (r.rolname='postgres' AND r.rolcreaterole
        AND NOT pg_has_role(r.oid,'strata_api_runtime','SET') AND NOT pg_has_role(r.oid,'strata_api_runtime','USAGE')
        AND EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid AND m.roleid='strata_api_runtime'::regrole
          AND m.grantor=10 AND m.admin_option AND NOT m.inherit_option AND NOT m.set_option))
      AND (has_function_privilege(r.oid,gate_oid,'EXECUTE') OR EXISTS(
        SELECT 1 FROM pg_class c WHERE c.oid IN ('private.strata_direct_rounding_authority'::regclass,
          'private.strata_direct_rounding_review_audit'::regclass,'private.strata_direct_review_custody_v1'::regclass)
        AND (has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE') OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))))
    OR (SELECT count(*) FROM pg_policy WHERE writer_oid=ANY(polroles)
        AND polname IN ('direct_owner_select_v1','direct_owner_lock_v1','direct_owner_no_edit_v1',
          'direct_owner_history_v1','direct_owner_record_v1','direct_owner_retire_v1','direct_owner_audit_v1'))<>13
    THEN RAISE EXCEPTION 'owner_review_installation_drift'; END IF;
END
$install$;
COMMIT;
