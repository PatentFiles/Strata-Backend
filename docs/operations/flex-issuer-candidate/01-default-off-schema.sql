-- Reviewed candidate: DEFAULT OFF, NO ACCOUNT MUTATION, NO RUNTIME GRANTS.
-- New private tables only. No policy CHECK rewrite, function activation, auth,
-- secret, feature flag, START, runtime rollout, or venue connectivity.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='15s';
DO $base$
BEGIN
 IF current_setting('server_version_num')::int<170000 OR to_regclass('private.strata_owner_arm_attempt') IS NULL
    OR to_regclass('private.kalshi_account_worker_lease') IS NULL OR to_regclass('private.strata_durable_owner_fee_state') IS NULL
    OR to_regclass('private.strata_direct_review_custody_v1') IS NULL
    OR to_regprocedure('private.strata_flex_owner_run_issue_v3(uuid,uuid,text,bigint,text,jsonb)') IS NOT NULL
    OR EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname IN ('strata_direct_flex_run_service','strata_champion_flex_run_issuer'))
    OR NOT EXISTS(SELECT FROM pg_catalog.pg_constraint c WHERE c.conrelid='public.v13_live_money_policy'::regclass
         AND c.conname='v13_live_money_policy_entry_mode_check' AND c.convalidated
         AND pg_catalog.pg_get_expr(c.conbin,c.conrelid) LIKE '%DIRECT_CHAMPION_IOC_V2:%'
         AND pg_catalog.pg_get_expr(c.conbin,c.conrelid) NOT LIKE '%DIRECT_CHAMPION_FLEX_ALL_IN_V1%')
    OR NOT EXISTS(SELECT FROM pg_catalog.pg_trigger t WHERE t.tgrelid='private.strata_owner_arm_attempt'::regclass
         AND t.tgname='strata_owner_arm_history_guard' AND t.tgenabled='O')
 THEN RAISE EXCEPTION 'expected_existing_v2_contract_or_empty_flex_missing'; END IF;
END $base$;

CREATE TABLE private.strata_champion_flex_staged_receipt_v3 (
 nonce uuid PRIMARY KEY,
 owner_user_id uuid NOT NULL,
 execution_account_id text NOT NULL CHECK(execution_account_id ~ '^strata-account-[a-f0-9]{24}$'),
 release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
 previous_policy_id text NOT NULL,
 previous_policy_hash text NOT NULL CHECK(previous_policy_hash ~ '^[a-f0-9]{64}$'),
 stake_cents integer NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 configured_stake_revision bigint NOT NULL CHECK(configured_stake_revision>=1),
 control_epoch bigint NOT NULL CHECK(control_epoch>=1),
 custody_id uuid NOT NULL,
 owner_session_digest text NOT NULL CHECK(owner_session_digest ~ '^[a-f0-9]{64}$'),
 challenge_digest text NOT NULL UNIQUE CHECK(challenge_digest ~ '^[a-f0-9]{64}$'),
 fee_artifact_digest text NOT NULL CHECK(fee_artifact_digest ~ '^[a-f0-9]{64}$'),
 accepted_at timestamptz NOT NULL,
 transition_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
 execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE)
);
CREATE TABLE private.strata_champion_flex_transition_v3 (
 nonce uuid PRIMARY KEY REFERENCES private.strata_champion_flex_staged_receipt_v3(nonce),
 account_id text NOT NULL CHECK(account_id ~ '^strata-account-[a-f0-9]{24}$'),
 owner_id uuid NOT NULL,
 release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
 owner_session_digest text NOT NULL CHECK(owner_session_digest ~ '^[a-f0-9]{64}$'),
 cash_evidence_digest text NOT NULL CHECK(cash_evidence_digest ~ '^[a-f0-9]{64}$'),
 decision_digest text NOT NULL UNIQUE CHECK(decision_digest ~ '^[a-f0-9]{64}$'),
 prior_policy_id text NOT NULL,
 next_policy_id text NOT NULL UNIQUE,
 prior_stake_revision bigint NOT NULL CHECK(prior_stake_revision BETWEEN 1 AND 2147483646),
 control_epoch bigint NOT NULL CHECK(control_epoch>=1),
 stake_cents int NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 prior_fee_model_id uuid NOT NULL,
 next_fee_model_id uuid NOT NULL UNIQUE CHECK(prior_fee_model_id<>next_fee_model_id),
 execution_authority boolean NOT NULL DEFAULT false CHECK(execution_authority IS FALSE),
 transition_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
 prior_policy_hash text NOT NULL CHECK(prior_policy_hash ~ '^[a-f0-9]{64}$'),
 next_policy_hash text NOT NULL CHECK(next_policy_hash ~ '^[a-f0-9]{64}$' AND next_policy_hash<>prior_policy_hash),
 confirmed_at timestamptz NOT NULL,
 fee_digest text NOT NULL CHECK(fee_digest ~ '^[a-f0-9]{64}$'),
 CHECK(next_policy_id='class-flex-v3-'||release_sha||'-'||decision_digest AND prior_policy_id<>next_policy_id)
);
CREATE TABLE private.strata_champion_flex_ready_v3(
 request_id uuid PRIMARY KEY REFERENCES private.strata_owner_arm_attempt(request_id),
 saved_receipt_id uuid NOT NULL REFERENCES private.strata_champion_flex_transition_v3(nonce),
 owner_id uuid NOT NULL, account_id text NOT NULL CHECK(account_id ~ '^strata-account-[a-f0-9]{24}$'),
 control_epoch bigint NOT NULL CHECK(control_epoch>0),
 release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
 policy_hash text NOT NULL CHECK(policy_hash ~ '^[a-f0-9]{64}$'),
 fee_digest text NOT NULL CHECK(fee_digest ~ '^[a-f0-9]{64}$'),
 fee_model_id uuid NOT NULL,
 owner_session_digest text NOT NULL CHECK(owner_session_digest ~ '^[0-9a-f]{64}$'),
 stake_cents integer NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 stake_revision bigint NOT NULL CHECK(stake_revision>=2),
 execution_authority boolean NOT NULL DEFAULT false CHECK(NOT execution_authority)
);

CREATE TABLE private.strata_champion_flex_active_run_v3 (
 receipt_id uuid PRIMARY KEY,
 request_id uuid UNIQUE NOT NULL REFERENCES private.strata_champion_flex_ready_v3(request_id) ON DELETE RESTRICT,
 account_id text NOT NULL CHECK(account_id ~ '^strata-account-[a-f0-9]{24}$'),
 owner_id uuid NOT NULL,
 control_epoch bigint NOT NULL CHECK(control_epoch>0),
 release_sha text NOT NULL CHECK(release_sha ~ '^[a-f0-9]{40}$'),
 policy_id text NOT NULL CHECK(policy_id ~ '^class-flex-v3-[a-f0-9]{40}-[a-f0-9]{64}$'),
 policy_hash text NOT NULL CHECK(policy_hash ~ '^[a-f0-9]{64}$'),
 saved_receipt_id uuid NOT NULL REFERENCES private.strata_champion_flex_transition_v3(nonce) ON DELETE RESTRICT,
 stake_revision bigint NOT NULL CHECK(stake_revision>=2),
 stake_cents integer NOT NULL CHECK(stake_cents BETWEEN 500 AND 2500000),
 fee_model_id uuid NOT NULL,
 fee_digest text NOT NULL CHECK(fee_digest ~ '^[a-f0-9]{64}$'),
 cash_digest text NOT NULL CHECK(cash_digest ~ '^[a-f0-9]{64}$'),
 owner_session_digest text NOT NULL CHECK(owner_session_digest ~ '^[a-f0-9]{64}$'),
 custody_id uuid NOT NULL,
 issued_at timestamptz NOT NULL CHECK(isfinite(issued_at)),
 start_by timestamptz NOT NULL CHECK(isfinite(start_by) AND start_by>issued_at),
 revoked_at timestamptz CHECK(revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at>=issued_at)),
 execution_authority boolean NOT NULL DEFAULT false,
 CONSTRAINT flex_active_installed_inert CHECK(execution_authority IS FALSE)
);

DO $deny$
DECLARE tab text; rel regclass; acct record;
BEGIN
 FOR tab IN SELECT unnest(ARRAY['strata_champion_flex_staged_receipt_v3','strata_champion_flex_transition_v3',
    'strata_champion_flex_ready_v3','strata_champion_flex_active_run_v3'])
 LOOP
   rel:=format('private.%I',tab)::regclass;
   EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',rel);
   -- Materialized provider defaults are stripped only on the new table.
   FOR acct IN SELECT DISTINCT a.grantee,pg_get_userbyid(a.grantee) AS name
     FROM pg_catalog.pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
     WHERE c.oid=rel AND a.grantee<>c.relowner
   LOOP
     EXECUTE format('REVOKE ALL ON TABLE %s FROM %s',rel,
      CASE WHEN acct.grantee=0 THEN 'PUBLIC' ELSE quote_ident(acct.name) END);
   END LOOP;
   EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',rel);
 END LOOP;
END $deny$;
CREATE FUNCTION private.strata_flex_closed_registry_immutable_v3() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$BEGIN RAISE EXCEPTION 'flex_default_off_registry_immutable'; END;$$;
DO $revoke$
DECLARE r record;
BEGIN
 FOR r IN SELECT DISTINCT a.grantee,pg_get_userbyid(a.grantee) AS role_name
  FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  WHERE p.oid='private.strata_flex_closed_registry_immutable_v3()'::regprocedure AND a.grantee<>p.proowner
 LOOP
  EXECUTE 'REVOKE ALL ON FUNCTION private.strata_flex_closed_registry_immutable_v3() FROM '||
      CASE WHEN r.grantee=0 THEN 'PUBLIC' ELSE quote_ident(r.role_name) END;
 END LOOP;
END $revoke$;
DO $lock$
DECLARE t text;
BEGIN
 FOR t IN SELECT unnest(ARRAY['strata_champion_flex_staged_receipt_v3','strata_champion_flex_transition_v3',
    'strata_champion_flex_ready_v3','strata_champion_flex_active_run_v3'])
 LOOP
  EXECUTE format('CREATE TRIGGER flex_closed_immutable BEFORE UPDATE OR DELETE ON private.%I FOR EACH ROW EXECUTE FUNCTION private.strata_flex_closed_registry_immutable_v3()',t);
 END LOOP;
END $lock$;
COMMIT;
