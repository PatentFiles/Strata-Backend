-- Synthetic, single-user disposable cluster only. Never use a service database.
-- Concatenate setup, the reviewed schema, then the remainder at the marker.
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE strata_api_runtime;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.v13_production_account(id text PRIMARY KEY);
INSERT INTO auth.users VALUES ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
INSERT INTO public.v13_production_account VALUES ('A'),('B');
GRANT USAGE ON SCHEMA private TO strata_api_runtime;
-- INSERT_REVIEW_DDL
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
BEGIN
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
     VALUES('B',o,i,m,k,repeat('5',64));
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
 IF n<>8 OR (SELECT count(*) FROM private.strata_champion_direction_choice WHERE execution_authority IS FALSE)<>2 OR
  (SELECT mode FROM private.strata_champion_direction_choice ORDER BY direction_revision DESC LIMIT 1)<>'ORIGINAL'
 THEN RAISE EXCEPTION 'state'; END IF;
END $test$;
SELECT 'PASS' AS owner_directions, count(*) AS receipts FROM private.strata_champion_direction_choice;
ROLLBACK;
