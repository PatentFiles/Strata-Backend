-- Dormant HOLD install, phase 1. Explicit reviewed migration on a stopped boundary.
-- The temporary CHECK rejects any binding until phase 2 commits. Existing HOLD objects
-- cause a transaction failure; inspect their catalog before considering further work.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

LOCK TABLE public.v13_production_account IN ACCESS EXCLUSIVE MODE;
DO $preflight$
BEGIN
  IF current_setting('session_replication_role') <> 'origin'
     OR EXISTS (SELECT FROM pg_roles r
                WHERE r.rolname IN ('anon','authenticated','service_role','strata_api_runtime')
                  AND (r.rolsuper OR pg_has_role(r.oid,current_user::regrole::oid,'MEMBER')))
     OR to_regnamespace('private') IS NULL
     OR to_regclass('public.v13_live_money_policy') IS NULL
     OR to_regclass('public.strata_configured_stake') IS NULL
     OR to_regclass('private.strata_owner_hold_adoption') IS NOT NULL
     OR to_regprocedure('private.strata_guard_hold_adoption_receipt()') IS NOT NULL
     OR to_regprocedure('private.strata_finish_hold_adoption()') IS NOT NULL THEN
    RAISE EXCEPTION 'dormant_hold_install_precondition_failed';
  END IF;
END;
$preflight$;

ALTER TABLE public.v13_production_account
  ADD COLUMN owner_held_policy jsonb,
  ADD CONSTRAINT strata_hold_install_pending CHECK (owner_held_policy IS NULL);

CREATE FUNCTION public.strata_check_owner_held_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE binding jsonb := NEW.owner_held_policy;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.owner_held_policy IS NOT NULL THEN
    IF binding IS DISTINCT FROM OLD.owner_held_policy OR NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
       OR NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'owner_held_policy_immutable';
    END IF;
    RETURN NEW;
  END IF;
  IF binding IS NULL THEN RETURN NEW; END IF;

  -- Existing workers and already-issued requests must be drained before any
  -- separately reviewed adoption. This migration exposes no adoption endpoint.
  IF NEW.kill_switch IS DISTINCT FROM true OR NEW.execution_enabled IS DISTINCT FROM false
     OR (TG_OP = 'UPDATE' AND (OLD.kill_switch IS DISTINCT FROM true OR OLD.execution_enabled IS DISTINCT FROM false)) THEN
    RAISE EXCEPTION 'owner_held_policy_requires_disabled_account';
  END IF;
  IF NEW.owner_user_id IS NULL OR NEW.policy_id IS NULL OR (binding->>'policyHash' ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR binding IS DISTINCT FROM jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',NEW.owner_user_id,
          'accountId',NEW.id,'policyId',NEW.policy_id,'policyHash',binding->>'policyHash') THEN
    RAISE EXCEPTION 'owner_held_policy_scope_changed';
  END IF;
  PERFORM 1 FROM public.v13_live_money_policy p WHERE p.id=NEW.policy_id AND p.execution_account_id=NEW.id
    AND p.state='APPROVED' AND p.policy_hash=binding->>'policyHash' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'owner_held_policy_scope_changed'; END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.strata_check_owner_held_policy() FROM PUBLIC;
-- Remove default grants only from this newly created object.
DO $new_object_acl$
DECLARE
  grantee_name name;
BEGIN
  FOR grantee_name IN
    SELECT DISTINCT role.rolname
    FROM pg_proc AS obj
    CROSS JOIN LATERAL aclexplode(coalesce(obj.proacl, acldefault('f', obj.proowner))) AS acl
    JOIN pg_roles AS role ON role.oid = acl.grantee
    WHERE obj.oid = 'public.strata_check_owner_held_policy()'::regprocedure AND acl.grantee <> obj.proowner
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.strata_check_owner_held_policy() FROM %I', grantee_name);
  END LOOP;
END;
$new_object_acl$;

CREATE TRIGGER strata_check_owner_held_policy BEFORE INSERT OR UPDATE OF owner_held_policy,owner_user_id,id
ON public.v13_production_account FOR EACH ROW EXECUTE FUNCTION public.strata_check_owner_held_policy();
COMMIT;
