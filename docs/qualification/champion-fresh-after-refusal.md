# Champion entry after a price refusal

## What changes

A price refusal in PREPARE can occur after the first crossing has been stored.
The new protocol retains that source and retires it. It creates no intent,
reservation or order for the refusal. A quote improvement alone does nothing.
Only a distinct qualifying crossing with two later BRTI samples in the same
continuous stream, same direction, run, worker and market may take the next
step. A new SCOUT or CONFIRM needs its own price, book, fee and risk proof.
Even after repeated refusals the financial first-entry key is unchanged.

A lost transaction acknowledgement, restart, changed authority, missing
history, elapsed clock, invalid evidence, existing intent or exposure does
not reopen that slot. A replacement cannot also take a native terminal-zero
retry. The existing separate native path after a signed terminal zero on the
original entry is unchanged. Partial, unresolved and UNKNOWN are never zero.
A final refusal after intent creation remains outside this fix.

Observability uses the existing sequenced book when available. It does not
launch a book request on a rejected crossing. Missing depth is unmeasured.
Signed-order failure diagnostics identify the failing sample and stage while
retaining the existing reconciliation reason. They never create authority.

## Orders-disabled verification

Run on a clean checkout with locked dependencies and disposable PostgreSQL 17.
Use isolated loopback only and no service credentials. From artifacts/api-server
run one profile at a time. The last three arguments are the synthetic release
binding, controlled-run, and a profile.

    node scripts/run-v13-disposable-postgres.mjs src/lib/strata/directNativeCombined.postgres.test.ts durable "$(git rev-parse HEAD)" controlled-run class-refusal-yes

Use reviewed with class-refusal-no, class-refusal-pressure and class-refusal-late.
Check the UNKNOWN reserve, one loopback invocation under pressure, and zero
submissions on expiry respectively. Compare reviewed class-recross-clock and
class-recross-clock-batch against identical inputs. Use durable with
class-recross-with-refusal-batch for changed release and duplicate protection.
The synthetic binding alone cannot attest the provider image.

## Promotion and reversal

1. Review the actual merge tree, required checks, tenant isolation, signed
   stopped reconciliation and the serving API and reviewer identities.
   Keep automatic promotion paused. Follow railway-replacement-routing.md for
   the distinct API routing protection. Do not replace an active process.
2. In the stopped window verify the direct, native zero and Champion V2
   prerequisites. Use the migration owner to apply champion-fresh-after-refusal.sql
   once. It changes the source generation index and trigger routing, adds
   append-only refusal records and guards intent creation. It leaves the
   financial crossing constraint intact. On lock timeout abort the transaction.
   No history backfill, approval update, or changes to balances are part of it.
3. Require all flags returned by champion-fresh-after-refusal-worker-preflight.sql
   from the actual restricted login. Keep the two optional switches off until
   their own qualification passes. For the fresh path set
   STRATA_CHAMPION_FRESH_AFTER_REFUSAL_ENABLED=true on the reviewed API release.
   This requires the existing Direct, BRTI, owner run, class, first-read and
   native-zero features. The launcher derives release identities from the image.
   Do not manually supply release hashes. Leave
   STRATA_CHAMPION_RECROSS_READ_BATCH_ENABLED off until a paired hosted timing
   run shows improvement without a freshness or safety regression.
4. Validate clean build, runtime revision, health, genuine issuer readiness,
   tenant scope, stopped state, effective feature selection and no new financial
   activity. Only the owner initiates ARM and START. Compare evaluation,
   refusal, dispatch, venue acknowledgement, fill and settlement separately.
5. To revert the new entry paths, stop and reconcile first, turn off their
   switches and roll forward with the routing wrapper retained. Keep the
   append-only records and guards. Never shrink the source index over retained
   generations, unretire a refused source, or reuse a prior dispatch. Rollback
   of routing is covered separately in railway-replacement-routing.md.
