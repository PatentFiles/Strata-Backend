# Active slot after three stopped renewals

This recovery path is for a stopped account which has already completed a third
signed technical renewal under the current terms. Its previous slot has expired.
The existing technicalLinkPlan remains the two-renewal, different-build handoff.
The two procedures are mutually exclusive. Never run both.

## Evidence and isolation

Use the clean, reviewed source in a private operator session. Verify the deployed
backend and issuer independently against protected main, their build manifests
and the public signer enrollment. The two deployments must have the same clean
revision and tree and different service identities. Supplied release metadata
alone does not attest a provider deployment. Both services must be orders-off.
Keep the owner controls stopped. Drain and keep the private issuer offline
through independent post-install inspection. Do not stop unrelated workers.
Session counts are a refusal check and cannot keep a service from restarting.

Use the original stopped operator to inspect the active decision, without
reissuing it. Collect only in memory, from private authenticated sources.

- For each renewal, retain the original decision pins, matching claimant and
  observed tuple, and independent backend, issuer and public signing-key pins.
  Read the exact old and new slot IDs, previous and new binding digests, UTC
  deadlines and creation, observation, claim, consumption and configuration
  times from the corresponding retained rows. Never execute stored SQL.
- The two retired observations are verified on the original Ed25519 wire and
  matched to the complete consumed records. Never supply a current status for
  a retired slot. The active observation also needs the original confirmed
  readback. The module rebuilds and repeats its read-only query on each fresh
  session and checks the exact signed tuple. Missing evidence stops the process.
- Read the current saved stake and revision, owner, account, policy, both
  decisions, control epoch, account revision, lease fence and credential
  fingerprints from the authenticated snapshot. Never supply proposed terms.
  The locked SQL compares this snapshot and the original signature history
  against the database before and after the schema and writer change.

## Transaction boundary

The library has no entry point, credential loader, API route, runtime import
or automatic migration. Use a separately verified private operator process.
Never log the plan, SQL, driver errors, receipts, session settings or inputs.
The four order-disable flags used by the original stopped operator must be set.
Use distinct, direct, host-verified TLS clients on the managed PostgreSQL 17
operator profile. Never pool clients or retry an uncertain write.

1. Prepare once using `prepareActiveInstallation({receipts,snapshot,releases})`.
   Review the generated transaction privately. `rehearse(client)` runs through
   all installation checks and rolls back. Retain the plan digest privately.
2. Only after independent release and operator review, `install(freshClient,
   reviewedDigest)` can commit that same transaction once. It creates the
   commitment relation and queue predicate and installs the same pinned
   writer as the original handoff. It never invokes that writer. It inserts
   one opaque commitment without a new slot, expiry change or new grant on
   any signing table. No account mutation or owner consent is issued.
3. Always dispose of used clients. Independently call `inspect(freshClient)`
   before restoring the service. A lost commit response is inspection only.
   If any postcondition cannot be verified, keep the service stopped and
   investigate the committed state before any further work.

A technical link cannot authorize a direction or a run. A subsequent stake
edit still requires the normal authenticated owner operation and fresh signed
cash checks. Original and reversed direction qualification are separate.

## Tests

From the repository root, run `node --test docs/qualification/held-cash-candidate/activeReceiptPlan.test.mjs`.
The transport double exercises validation and orchestration only.

For the separate database test, set STRATA_OFFLINE_ORDERS_DISABLED to true
and LIVE_EXECUTION_ENABLED, V13_PRODUCTION_EXECUTION_ENABLED and
FORWARD_TEST_PRODUCTION_WORKER_ENABLED to false in a disconnected test
process. Run `node docs/qualification/held-cash-candidate/activeReceipt.pg17.mjs --emit-isolated-rollback`.
Use the resulting SQL only in the disposable socket-only PG17 test cluster
required by technicalLink.pg17.test.mjs with stop-on-error. Destroy the
test database after use. The real managed profile must refuse that test
cluster. The rollback test exercises the stopped locks, comparison, seal,
writer compilation and restricted access in the synthetic schema. It
cannot prove a production login, service drain, or live receipt.
