-- Restriction only. No account is enrolled and no monetary policy is amended.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_held_policy jsonb;

CREATE OR REPLACE FUNCTION public.strata_check_owner_held_policy()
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
DROP TRIGGER IF EXISTS strata_check_owner_held_policy ON public.v13_production_account;
CREATE TRIGGER strata_check_owner_held_policy BEFORE INSERT OR UPDATE OF owner_held_policy,owner_user_id,id
ON public.v13_production_account FOR EACH ROW EXECUTE FUNCTION public.strata_check_owner_held_policy();
COMMIT;
