# Effective ARM stake and exact cashier transfers

## Incident and fix
A $10 selected budget at 40% is a 400-cent all-in entry limit. Application
approval and scope validation accepted it, but the original ARM receipt table
still required at least 500 cents. The resulting CHECK failure happened after
qualification and was presented as an unconfirmed result. The additive migration
changes bookkeeping to 1..2,500,000 cents, preserves every approval and historic
attempt, and retains exact saved-policy, account, cash, epoch and lease checks.
Constraint diagnostics now identify this missing upgrade without exposing SQL.

## Transfers
Manual withdrawal already permits all signed unreserved whole-cent cash from a
safely stopped account. The paired UI adds fixed amount, percentage (basis-point
integer arithmetic, rounded down), and all available cash. Review refreshes signed
availability; the resulting exact quote requires a separate confirmation.
Fractions below one cent remain cash, not a fabricated full withdrawal.

Funding counts both primary shard balances. If funds are split, only the missing
whole cents move from primary 0 to primary 2, then the separately confirmed total
moves to bot subaccount 1. Each immutable provider ID, amount, baseline and receipt
is verified independently. The intermediate leg never books bot capital or P&L.
The existing total top-up range remains $1..$25,000; only a deficit shard leg may
be below $1. `amountCents` always describes the CURRENT leg and the additive
`totalAmountCents` describes the requested final bot funding. Old equal-amount
plans remain valid and are never rewritten. A database claim fence prevents old
binaries from sending a parent total for a new smaller shard leg during rollout.

## Qualification
Run workspace typecheck and API test:owner-arm-lifecycle,
test:owner-cash-transfers, test:owner-cash-transfers-native. The native tests
reproduce the old 400-cent failure, apply the actual migration twice, preserve
old receipts, accept exact effective stakes, reject zero/negative/mismatched
amounts, retain one-use START, and verify tenant isolation. Native cash tests
use the restricted runtime role, signed isolated transport, $800 withdrawals
of $150/$200/$800, sub-cent residue, refill, split primary funding, penny deficits,
unknown outcomes, exact receipt rejection and no duplicate sends.
Paired frontend native acceptance saves $10 at 40%, renews the same bot, arms,
starts, stops and rearms only synthetic accounts. No live orders or transfers.

## Deployment / rollback
Apply 20261212170852_owner_arm_effective_stake_range.sql and
20261212171806_owner_topup_deficit_leg_cents.sql before the qualified backend.
No migration activates an account. Deploy exact tested backend then frontend.
Verify deployed build, served frontend and runtime transfer flags separately.
Rollback code without reverting these compatible constraints or deleting history.
First disable new top-up POSTs if rolling back to pre-deficit software; incomplete
split plans require the matching new code to finish. Its database guard remains
installed and fails closed. Never replay uncertain transfers or edit their amounts.
Do not tighten the ARM receipt constraint while existing sub-$5 receipts remain.

## Same-release policy revision
Paired acceptance also found that older unrevoked standing grants blocked ARM
after an explicit financial SAVE on the same release. The ARM coordinator now
proves original activation, exact risk-SAVE revocation timestamps and immutable
amendment digests before retiring only superseded policy grants. Explicit owner
or security revocations still block. Scoped exemptions exist solely inside that
PREPARING attempt; no old approval is unrevoked or reused for new risk. The new
policy receives fresh technical and signed financial qualification and a new
owner-scoped authorization. Activation readback is bound to current policy and
unrevoked SHA approval, so old receipts cannot masquerade as new readiness.
