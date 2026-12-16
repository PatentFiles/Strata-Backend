-- Required in addition to worker-preflight. The legacy pair must return false.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='5s';
SELECT EXISTS(
 SELECT FROM pg_proc g JOIN pg_trigger t ON t.tgrelid='public.v13_live_money_policy'::regclass
  JOIN pg_proc f ON f.oid=t.tgfoid
 WHERE g.oid='private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)'::regprocedure AND g.prosecdef AND g.proowner='strata_champion_policy_writer'::regrole
  AND f.oid='private.strata_review_policy_guard()'::regprocedure AND NOT f.prosecdef
  AND t.tgenabled='O' AND t.tgname='review_immutable_class' AND t.tgtype=23 AND t.tgqual IS NULL
  AND encode(sha256(convert_to(g.prosrc,'UTF8')),'hex')='5452061ee7d6ff89670ca33f5834ea88ef4e5fd2c22a8f86e7408d9d5eec3f35'
  AND encode(sha256(convert_to(f.prosrc,'UTF8')),'hex')='e626c471992fb168d72c17f0d529b625b5557bc69066655d25d4f124919ad3fc'
  AND current_user=session_user AND pg_has_role(session_user,'strata_api_runtime','USAGE')
  AND current_setting('row_security')='on' AND current_setting('session_replication_role')='origin'
  AND NOT has_function_privilege(session_user,g.oid,'EXECUTE')
) AS successor_ready;
ROLLBACK;
