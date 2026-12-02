-- Verified terminal Kalshi shard-transfer failure recovery.
-- Adds an explicit FAILED state; never modifies existing rows or financial balances.
-- The backend only enters this state after authenticated provider transfer ID,
-- exact amount/shard/owner, signed unchanged balances, and no open exposure.
BEGIN;
ALTER TABLE private.kalshi_owner_topups ADD COLUMN IF NOT EXISTS failed_at timestamptz;
ALTER TABLE private.kalshi_owner_topups DROP CONSTRAINT IF EXISTS kalshi_owner_topups_state_check;
ALTER TABLE private.kalshi_owner_topups ADD CONSTRAINT kalshi_owner_topups_state_check
 CHECK(state IN ('active','completed','cancelled','failed'));
ALTER TABLE private.kalshi_owner_topups DROP CONSTRAINT IF EXISTS topup_completion_consistency;
ALTER TABLE private.kalshi_owner_topups ADD CONSTRAINT topup_completion_consistency
 CHECK(
  (state='active' AND completed_at IS NULL AND cancelled_at IS NULL AND failed_at IS NULL)
  OR(state='completed' AND completed_at IS NOT NULL AND cancelled_at IS NULL AND failed_at IS NULL)
  OR(state='cancelled' AND completed_at IS NULL AND cancelled_at IS NOT NULL AND failed_at IS NULL)
  OR(state='failed' AND completed_at IS NULL AND cancelled_at IS NULL AND failed_at IS NOT NULL)
 );
ALTER TABLE private.kalshi_owner_topup_legs DROP CONSTRAINT IF EXISTS kalshi_owner_topup_legs_state_check;
ALTER TABLE private.kalshi_owner_topup_legs ADD CONSTRAINT kalshi_owner_topup_legs_state_check
 CHECK(state IN ('prepared','claimed','uncertain','completed','failed'));
ALTER TABLE private.kalshi_owner_topup_legs DROP CONSTRAINT IF EXISTS kalshi_owner_topup_leg_times;
ALTER TABLE private.kalshi_owner_topup_legs ADD CONSTRAINT kalshi_owner_topup_leg_times
 CHECK(
  (state='prepared' AND attempted_at IS NULL AND verified_at IS NULL)
  OR(state IN ('claimed','uncertain') AND attempted_at IS NOT NULL AND verified_at IS NULL)
  OR(state IN ('completed','failed') AND attempted_at IS NOT NULL AND verified_at IS NOT NULL)
 );
COMMIT;
