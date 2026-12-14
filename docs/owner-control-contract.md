# Owner lifecycle and settlement contract

ARM, START, STOP and DISARM are account-scoped lifecycle operations, not strategy logic.
Strategy changes must not alter this contract. The required `native-owner-arm` GitHub
check runs on every pull request and main push, with no strategy/path-based exclusions.
It covers preparation cancellation, held recovery, STOP/DISARM interleavings, KILL,
owner isolation, no-repeat UNKNOWN orders, and signed recovery quota behavior.

## State and authority

- ARM verifies saved owner terms, exact-release approval, funds and reconciliation.
  ARM cannot schedule a trading worker or submit an order. Changing build identity
  invalidates old execution authority; it must never silently authorize another owner.
- START requires a current, one-use ARM outcome. Double START cannot create a second
  worker or bypass the account lease/fence. Updates never automatically ARM or START.
- STOP immediately disables new entries. Flat accounts release their task and lease.
  An unresolved position, order or reserve is reported as recovery pending, not as
  normal running or a verified flat account. Protective reconciliation is retained.
- DISARM removes entry intent; it cannot erase a pending financial obligation or use
  stale display data as a flatness proof. KILL remains a separate emergency action.
- A control response, a worker timer, a fresh HTTP response, a lease heartbeat and a
  signed exchange reconciliation are different facts. The UI must not conflate them.

## Money and recovery

The modeled reserve is not a second exchange account or an additional cash payout.
Reconcile the original settlement once; then discharge only its proved reserve and
stale lease. Retain the original UNKNOWN transport history. Never resend the exit,
fabricate a zero fill, delete records, or add the reserve to the exchange balance.

A slow signed fill scan must finish before order history begins. Recovery admits
each GET individually through the existing exact-scope quota boundary when its lane
starts. Total history cost remains 60 per scan; the original 500ms dispatch-ticket
limit, two-lane concurrency cap, owner/credential checks and one five-second
settlement evidence window remain unchanged.
Three balances and two complete matching histories remain mandatory. No new GET is a
retry of a failed GET. Ordinary worker reads retain the prior scheduling behavior.

## Release requirements

Merge only after the required checks pass on the exact head. Keep production pinned
until the shared release is qualified and all accounts have been reconciled/drained.
Verify runtime SHA and release pins, restricted-login preflight, owner-specific state,
and published frontend source. A green CI run is not authenticated live qualification.
Roll back code only; never roll back or overwrite financial history to fit old code.