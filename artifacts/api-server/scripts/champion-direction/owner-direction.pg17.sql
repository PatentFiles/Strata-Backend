-- Synthetic disposable PG17 server over a private Unix socket only.
-- Requires normal RLS enforcement. Never use a service database or single-user mode.
-- Concatenate setup, the reviewed schema, then the remainder at the marker.
DO $fixture$ BEGIN
 IF (current_setting('server_version_num')::integer/10000=17
     AND current_setting('listen_addresses')='' AND inet_server_addr() IS NULL
     AND inet_client_addr() IS NULL AND to_regnamespace('private') IS NULL
     AND to_regnamespace('auth') IS NULL AND to_regclass('public.v13_production_account') IS NULL
     AND to_regrole('strata_api_runtime') IS NULL
     AND to_regrole('direction_fixture_default') IS NULL) IS NOT TRUE
 THEN RAISE EXCEPTION 'isolated_direction_fixture_required'; END IF;
END $fixture$;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE strata_api_runtime;
CREATE ROLE direction_fixture_default;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL REFERENCES auth.users(id));
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
-- B is visible but belongs to a different owner. C belongs to this owner but
-- is hidden by RLS. D is a visible second account for testing the composite FK.
INSERT INTO public.v13_production_account VALUES
 ('A','00000000-0000-4000-8000-000000000001'),
 ('B','00000000-0000-4000-8000-000000000002'),
 ('C','00000000-0000-4000-8000-000000000001'),
 ('D','00000000-0000-4000-8000-000000000001');
GRANT USAGE ON SCHEMA private TO strata_api_runtime;
GRANT SELECT(id,owner_user_id) ON public.v13_production_account TO strata_api_runtime;
ALTER TABLE public.v13_production_account ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture_scope ON public.v13_production_account FOR SELECT TO strata_api_runtime
 USING (id<>'C' AND current_setting('fixture.hide',true) IS DISTINCT FROM 'yes');
-- Simulate broad inherited project grants only in this fresh private schema.
ALTER DEFAULT PRIVILEGES IN SCHEMA private GRANT ALL ON TABLES TO
 PUBLIC,anon,authenticated,direction_fixture_default,strata_api_runtime;
-- INSERT_REVIEW_DDL
ALTER DEFAULT PRIVILEGES IN SCHEMA private REVOKE ALL ON TABLES FROM
 PUBLIC,anon,authenticated,direction_fixture_default,strata_api_runtime;
BEGIN;
SET LOCAL ROLE strata_api_runtime;
SET LOCAL strata.direction_owner='00000000-0000-4000-8000-000000000001';
SET LOCAL strata.direction_session='cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
DO $test$
DECLARE o uuid:=current_setting('strata.direction_owner')::uuid;
        sess text:=current_setting('strata.direction_session');
        n integer:=0;
        m text;
        k text;
        target text;
        scope_denials integer:=0;
BEGIN
 IF EXISTS (
     SELECT FROM pg_class c, pg_roles r
       WHERE c.relnamespace='private'::regnamespace
         AND c.relname IN ('strata_champion_direction_choice','strata_champion_direction_review')
         AND r.rolname IN ('anon','authenticated','direction_fixture_default')
         AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
              OR has_table_privilege(r.oid,c.oid,'TRUNCATE,DELETE,TRIGGER,MAINTAIN'))
    ) OR EXISTS (
     SELECT FROM pg_class c
       WHERE c.relnamespace='private'::regnamespace
         AND c.relname IN ('strata_champion_direction_choice','strata_champion_direction_review')
         AND (has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
              OR NOT row_security_active(c.oid))
    ) OR has_column_privilege(current_user,'private.strata_champion_direction_review','created_at','INSERT')
      OR has_column_privilege(current_user,'private.strata_champion_direction_choice','confirmed_at','INSERT')
      OR has_column_privilege(current_user,'private.strata_champion_direction_choice','execution_authority','INSERT')
 THEN RAISE EXCEPTION 'unexpected_default_or_metadata_grant'; END IF;
 IF (SELECT array_agg(id ORDER BY id) FROM public.v13_production_account)
      IS DISTINCT FROM ARRAY['A','B','D']::text[]
 THEN RAISE EXCEPTION 'fixture_visibility'; END IF;
 IF EXISTS (SELECT FROM private.strata_champion_direction_choice)
   OR EXISTS (SELECT FROM private.strata_champion_direction_review)
 THEN RAISE EXCEPTION 'fixture_not_empty'; END IF;
 FOREACH target IN ARRAY ARRAY['B','C'] LOOP
  BEGIN
    INSERT INTO private.strata_champion_direction_review
      (review_id,execution_account_id,owner_user_id,direction_revision,mode,session_digest,scoped_review,expires_at)
      VALUES (repeat('f',64),target,o,1,'REVERSED',sess,
       jsonb_build_object('executionAuthority','NONE','binding',repeat('f',64),'preview',
        jsonb_build_object('terms',jsonb_build_object('revision',1,'next','CHAMPION_REVERSED_OWNER_V1'))),
       clock_timestamp()+interval '30 seconds');
    RAISE EXCEPTION 'unowned_or_hidden_review_accepted';
  EXCEPTION WHEN insufficient_privilege THEN scope_denials:=scope_denials+1; END;
 END LOOP;
 IF current_user<>'strata_api_runtime' OR NOT row_security_active('private.strata_champion_direction_choice')
  OR has_table_privilege(current_user,'private.strata_champion_direction_choice','UPDATE,DELETE,TRUNCATE')
  OR has_table_privilege('authenticated','private.strata_champion_direction_review','SELECT,INSERT,UPDATE')
  OR has_table_privilege('anon','private.strata_champion_direction_choice','SELECT,INSERT,UPDATE')
 THEN RAISE EXCEPTION 'privileges'; END IF;
 FOR i IN 1..2 LOOP
  m:=CASE WHEN i=1 THEN 'REVERSED' ELSE 'ORIGINAL' END;
  k:=repeat(i::text,64);
  INSERT INTO private.strata_champion_direction_review
    (review_id,execution_account_id,owner_user_id,direction_revision,mode,session_digest,scoped_review,expires_at)
    VALUES (k,'A',o,i,m,sess,jsonb_build_object('executionAuthority','NONE','binding',k,'preview',
     jsonb_build_object('terms',jsonb_build_object('revision',i,'next','CHAMPION_'||m||'_OWNER_V1',
     'stakeCents',2000,'stakeRevision',5))),clock_timestamp()+interval '30 seconds');
  -- Recheck account visibility at confirmation, even after a valid review.
  PERFORM set_config('fixture.hide','yes',true);
  BEGIN
    INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
     VALUES('A',o,i,m,k,repeat('5',64));
    RAISE EXCEPTION 'hidden_account_confirmation_accepted';
  EXCEPTION WHEN insufficient_privilege THEN scope_denials:=scope_denials+1; END;
  PERFORM set_config('fixture.hide','no',true);
  PERFORM set_config('strata.direction_session',repeat('d',64),true);
  BEGIN
    INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
     VALUES('A',o,i,m,k,repeat('5',64));
    RAISE EXCEPTION 'wrong session accepted';
  EXCEPTION WHEN insufficient_privilege THEN n:=n+1; END;
  PERFORM set_config('strata.direction_session',sess,true);
  BEGIN
    INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest,execution_authority)
     VALUES('A',o,i,m,k,repeat('5',64),true);
    RAISE EXCEPTION 'authority accepted';
  EXCEPTION WHEN check_violation OR insufficient_privilege THEN n:=n+1; END;
  BEGIN
    INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
     VALUES('D',o,i,m,k,repeat('5',64));
    RAISE EXCEPTION 'wrong account accepted';
  EXCEPTION WHEN foreign_key_violation THEN n:=n+1; END;
  INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
    VALUES('A',o,i,m,k,repeat('5',64));
  BEGIN
   INSERT INTO private.strata_champion_direction_choice(execution_account_id,owner_user_id,direction_revision,mode,review_id,evidence_digest)
    VALUES('A',o,i,m,k,repeat('5',64));
   RAISE EXCEPTION 'duplicate accepted';
  EXCEPTION WHEN unique_violation THEN n:=n+1; END;
  PERFORM set_config('strata.direction_owner','00000000-0000-4000-8000-000000000002',true);
  IF EXISTS (SELECT FROM private.strata_champion_direction_choice) OR EXISTS(SELECT FROM private.strata_champion_direction_review)
    THEN RAISE EXCEPTION 'scope'; END IF;
  PERFORM set_config('strata.direction_owner',o::text,true);
 END LOOP;
 IF scope_denials<>4 THEN RAISE EXCEPTION 'account_scope'; END IF;
 IF n<>8 OR (SELECT count(*) FROM private.strata_champion_direction_choice WHERE execution_authority IS FALSE)<>2 OR
  (SELECT mode FROM private.strata_champion_direction_choice ORDER BY direction_revision DESC LIMIT 1)<>'ORIGINAL'
 THEN RAISE EXCEPTION 'state'; END IF;
END $test$;
SELECT 'PASS' AS owner_directions, 8 AS original_denials, 4 AS scope_denials, count(*) AS receipts FROM private.strata_champion_direction_choice;
ROLLBACK;
