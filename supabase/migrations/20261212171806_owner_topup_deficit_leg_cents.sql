-- Existing primary shard cash must count toward requested bot funding.
-- Only the deficit crosses primary shards; a deficit can be less than $1.
-- The parent top-up still has its existing $1 minimum and $25,000 ceiling.
-- No existing plan, receipt, balance, consent, or permission is changed.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';
ALTER TABLE private.kalshi_owner_topup_legs
  DROP CONSTRAINT kalshi_owner_topup_legs_amount_cents_check;
ALTER TABLE private.kalshi_owner_topup_legs
  ADD CONSTRAINT kalshi_owner_topup_legs_amount_cents_check
  CHECK(amount_cents BETWEEN 1 AND 2500000 AND (kind='shard' OR amount_cents>=100)) NOT VALID;
ALTER TABLE private.kalshi_owner_topup_legs
  VALIDATE CONSTRAINT kalshi_owner_topup_legs_amount_cents_check;
-- A rolling deployment or rollback must NOT let an older binary send the
-- parent's total for a smaller new shard leg. Only the new transactional claim
-- binds this exact leg ID and amount; legacy equal-amount plans stay compatible.
CREATE OR REPLACE FUNCTION private.strata_topup_exact_leg_claim_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
DECLARE total integer;
BEGIN
  IF OLD.state='prepared' AND NEW.state='claimed' AND NEW.kind='shard' THEN
    SELECT p.amount_cents INTO STRICT total FROM private.kalshi_owner_topups p WHERE p.id=NEW.topup_id;
    IF NEW.amount_cents<>total AND
      current_setting('strata.topup_exact_leg_claim_v2',true) IS DISTINCT FROM
        NEW.id::text||':'||NEW.amount_cents::text THEN
      RAISE EXCEPTION 'topup_exact_leg_release_required';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.strata_topup_exact_leg_claim_guard() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS strata_topup_exact_leg_claim_guard ON private.kalshi_owner_topup_legs;
CREATE TRIGGER strata_topup_exact_leg_claim_guard BEFORE UPDATE OF state
  ON private.kalshi_owner_topup_legs FOR EACH ROW EXECUTE FUNCTION private.strata_topup_exact_leg_claim_guard();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='strata_api_runtime') THEN
    GRANT EXECUTE ON FUNCTION private.strata_topup_exact_leg_claim_guard() TO strata_api_runtime;
  END IF;
END $$;
COMMIT;
