# ARM renewal after an already-approved stake change

## Defect
An explicit owner stake/risk SAVE versions the approved policy and preserves its
immutable consent receipt. The saved algorithm can still point to the preceding
policy. ARM previously interpreted every policy-hash difference as unapproved,
even when that same owner had already approved the exact saved terms. A stale
cash timestamp also caused the UI to mislabel the difference as release rotation.

## Repair and authority
The catalog now distinguishes `releaseOnlyReauthorization` (unchanged policy,
new release) from `savedPolicyReauthorization` (existing exact owner risk SAVE).
The latter is proven read-only from the account-bound approved policy, revoked
predecessor and selected-policy hashes, configured stake/preset, and the immutable
amendment receipt and digest. Algorithm terms and fee formula/source continuity
remain checked. Missing, ambiguous, corrupted, revoked or cross-owner evidence
never grants this proof.

The explicit ARM click may refresh signed cash, renew the SAME saved algorithm
against the current policy/revision/release, read back the result, then perform
the existing durable ARM preparation. It does not change risk limits, create
consent, remove financial holds, move funds, start workers or place orders.
START remains separate. Existing serializable selection locks, owner epochs,
request idempotency, qualified builds and final fee/risk/order checks are retained.

## Validation
Run `pnpm run typecheck` in the workspace. In `artifacts/api-server`, run
`pnpm run test:owner-approved-policy-renewal`, `pnpm run test:warren-buffett`,
`pnpm run test:warren-buffett-native` and `pnpm run test:owner-arm-lifecycle`.
The new PostgreSQL test creates two synthetic isolated owners and verifies stale
cash renewal, same-bot binding, replay idempotency, unchanged balances, and zero
orders or transfers. Signed cash is an injected offline fixture, not a live test.
The owner ARM workflow runs the new proof and native regression in CI.

## Release and rollback
No schema migration or production financial-state repair is required. Deploy the
backend first, then the paired frontend. Older frontends remain fail-closed; newer
frontends require explicit server proof and cannot infer consent from a changed
hash. Confirm exact-head CI and the served build identity before publication.
Do not activate accounts as a deployment check. Roll back by reverting the paired
code changes and deploying the previously qualified release; never delete or
rewrite policy, selection, approval, cash or trade history for rollback.
