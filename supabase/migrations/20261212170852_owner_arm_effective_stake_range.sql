-- ARM records the approved EFFECTIVE entry amount, not the selected capital.
-- $10 selected at 40% is 400 cents; the old 500-cent floor rejected READY.
-- Admission still requires the exact owner-approved allocation, policy, fee,
-- cash and worker fences. This changes no account, consent or financial record.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE private.strata_owner_arm_attempt
  DROP CONSTRAINT strata_owner_arm_attempt_final_stake_cents_check;
ALTER TABLE private.strata_owner_arm_attempt
  ADD CONSTRAINT strata_owner_arm_attempt_final_stake_cents_check
  CHECK (final_stake_cents BETWEEN 1 AND 2500000) NOT VALID;
ALTER TABLE private.strata_owner_arm_attempt
  VALIDATE CONSTRAINT strata_owner_arm_attempt_final_stake_cents_check;
COMMIT;
