# Reopening after a shared disable

**Offline contract only. Keep the live quarantine and worker code unchanged.**
This extends the disposable shared-disable experiment at d5ce5ae3. It is
not a migration to run on an account-capable service. It neither authorizes
nor sends orders.

## Reproduce

In a disposable checkout use the frozen workspace and PG17 setup described
in shared-disable-review.md. Block external networking at the OS boundary.
Run this additional test from the repository root.

```sh
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/routes/sharedReactivation.postgres.test.ts
```

The runner uses invented revision and tree identifiers only for this test
bundle. They demonstrate rejection of mismatches. They provide no evidence
about a deployed build. The new SQL refuses managed databases. Its function
owner is the isolated test administrator. Never grant production access to
these functions. A production migration needs a narrowly privileged owner,
an independently authenticated per-release login and an immutable mapping
from the verified deployment, tree and generation to that principal.

## What is exercised

* The original technical receipt remains at generation 2. RELEASE and
  CLOSED increment the serial again. Fresh review binds generation 4,
  the target and its tree, owner, account, epoch and a digest of a verified
  AAL2 session. Closing the window never enables a row. The synthetic
  role holds no authority to approve Direct or fee changes.
* Supabase authentication associates a stable digest only with a verified
  JWT and an active HTTP request. No bearer is stored in the binding.
  This change to supabaseAuth.ts also affects the private issuer's source
  digest. Rebuild and requalify that component before any promotion.
* The test router uses synthetic JWTs, the existing ARM body parser, owner
  store, Champion and Warren lease functions, ledgers and wire clocks.
  The test driver adds transaction admissions. It simulates the activation
  writes and uses accounts with no Direct enrollment. It does not approve
  policy, supply missing issuer authority, run exchange checks, or exercise
  actual order adapters. The generated intent rows model local lifecycle
  states only. No transport exists in this test.
* The new epoch belongs to the PREPARING attempt. The released lease token
  at READY binds START. Both statements of claim must commit together.
  A separate STARTED audit cannot replace the committed holder and token.
  PREPARE, dispatch and the final check share the original run and intent.
  The last synchronous assertion consumes a transaction-specific token.
  Revocation waits for the transaction and remains effective across
  immediate PG stop, restart and creation of a new worker process.

## Remaining integration before activation

1. Keep the previously documented signed all-owner census and replica drain
   prerequisite. Distinguish technical release enrollment from consent.
   A database digest cannot authenticate a venue observation by itself.
2. Bind the actual owner review digest and POST to a verified post-close
   session and generation. Put admission inside the account-first transaction
   in ownerArmStore and assertOwnerArmFence for every preparation and activation
   path. Use persisted bindings after an API restart. The test keeps review
   information in process memory. Wrap the autocommit branch of
   finishPreparedStart in a fenced transaction. Deny unbound direct controls.
3. Neither personalExecutionSupervisor.ts nor v13-production/executor.ts in
   Champion or Warren has the new checks. Enforce them inside both real
   claim paths and persist the claimed generation before returning success.
   Carry the original binding into scheduled ticks. Gate renewals including
   fast paths, PREPARE before native recross registration, both dispatch
   paths, and FINAL under account and lease locks. Use the exact ledger
   transaction token at the last synchronous entry clock after both fee
   modes. Authority must never be reconstructed from the latest row alone.
4. Validate protective EXIT separately. Its marker commits before transport.
   Preserve the unresolved marker as a generation-change veto through
   outcome, stop and restart. Do not suppress necessary exposure accounting,
   settlement, STOP or KILL. Never reuse UNKNOWN or a rolled-back FINAL as
   a retry instruction. No claim of exactly-once venue delivery is made.
5. Require full cross-version, actual AAL2 Wallets, both fee paths, revoked
   and changed credentials, exact serving provenance, lost-response,
   pre-wire process death and orders-disabled timing proofs on that new
   integrated tree. The earlier 25 tests cover the disable-only revision.
   They do not qualify this successor. No production release is authorized.
