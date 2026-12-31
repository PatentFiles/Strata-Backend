# Restricted comparison of a stopped direction choice

This is a separate review on top of the stopped preference handoff. No startup import, service route, trading authorization or change of stake is included. Nothing here permits a live reversal. A positive comparison returns the original commitment, with execution, release and review authority absent. The choice remains inert. The existing ARM and START guard continues to refuse Reversed.

## Database changes

The two choice tables retain false execution authority. Apply no database changes from tests. The proposed table definitions remove inherited table permissions on the two new relations only, retain account ownership checks under row security at preview and confirmation, and let the database set timestamps and authority. No current account or policy is rewritten.

The separate managed PostgreSQL 17 comparison is exercised only in a disposable database. A Unix socket and disposable fixture markers are mandatory. An incompatible lease lock refuses immediately, and a second check must still see released leases before commit. Both new principals start disabled and have no password. The owner can read only the reviewed columns and the other principal can call only the comparison. No existing application or approval identity gains execution rights. A temporary ownership transfer must leave only the managed creator's administrative record, without SET or INHERIT. The synthetic test enables a local socket login only in the empty disposable cluster.

This case covers exactly one replacement of an expired approval service record. Require the old policy, original source and evidence to match the original record. Require the replacement's configuration time to equal predecessor revocation and verify both credential fingerprints, account, provider, original stake revision, policy and owner. The replacement may occur after an outage. Refuse ambiguity, multiple successors, same-release substitution and active predecessors. A match cannot extend the original five-second observation window.

## Offline check

Use the frozen workspace dependencies with Node 24. Use a new Unix socket-only PostgreSQL 17 cluster with a bootstrap superuser named supabase_admin. Never run the fixture with a connected application, data directory, or real credentials. The synthetic program rejects a nonempty private schema, a listening database and inherited application environment variables.

1. Build snapshot-fixture.pg17.ts from this directory with the esbuild options in PRIVATE-INSPECTION.md, substituting the new entry point and a distinct output.
2. In an isolated no-network sandbox place snapshot-schema.test.sql in the working directory. Extract the exact text between its two $check$ delimiters into snapshot.fragment.sql without trimming. Their digest is pinned by stoppedDirectionReader.ts. Preserve docs/qualification/champion-direction-review.sql and docs/qualification/direct-rounding-custody.sql. Also preserve docs/qualification/owner-maintenance.sql, docs/qualification/champion-v2-install.sql and supabase/migrations/20261125183143_audit_runtime_least_privilege.sql at their source-relative paths. Only the three reviewed CREATE VIEW statements are extracted from those additional sources.
3. Run at 500 cents in an empty environment with only NODE_ENV=test, TZ=UTC, STRATA_OFFLINE_ORDERS_DISABLED=true, a private socket directory following the documented name, and minimal local paths. The two simulated owners use synthetic authentication. The test never attempts to place an order.
4. Separately exercise owner-direction.pg17.sql in a second empty Unix socket-only PostgreSQL 17 cluster after replacing the INSERT_REVIEW_DDL comment line with the exact reviewed table definition. Treat any SQL error as a test failure.

## Boundaries

The view definitions come from the reviewed PG17 migrations. Data, authentication, custody pair and role identities are synthetic. The managed check verifies the expected role structure and the reader rejects extra role links, changed view definitions and hidden rows. A deployed comparison needs separately authenticated protected delivery and a checked production catalog. No runtime registration or credential provisioning is part of this test. No production permission, owner decision, live balance, actual deployment or exchange result can be inferred from the test.

## Direction-bound policy readback

A direction preference still grants no execution authority. The legacy SAVE and renewal reader refuses populated or incomplete direction fields. A separate reader requires the current release, policy, owner, account, approved amount, mode, and numeric revision to agree. It recomputes the stored hash. The run comparison also checks the independently loaded predecessor and requires unchanged selection, financial and freshness terms. A direction switch cannot change the amount.

The account-locked preparation read recomputes the held policy hash. When the reviewed selection was Reversed, a concurrent switch back, hidden selection or missing choice refuses that stale preparation. A matching selection still requires separate authority. Disabling the review feature does not turn a pending reversal into an Original run.

The PostgreSQL test creates a table only in the empty socket-only test cluster. It stores a synthetic successor and reads it through a different restricted connection joined to the committed choice, prior policy and stake revision. That connection cannot write to the fixture table or see a different owner's row. The test covers an absent row, changed mode and revision, wrong scope, changed economics, revocation, and switch-back. It does not exercise a production issuer write, alter an installed policy, or authorize a live run. No schema installation or release command is included.

Run the existing offline PG17 procedure above with the tested revision. Also run the direction tests in README.md and the standalone championDirectionFence.test.ts using the same offline build settings. Run the isolated ownerArmFeeSuccessor.test.mjs regression with outbound networking denied. Keep the fee-only fixture incapable of issuing a direction continuation.

## Restricted service preflight

The existing private review launcher in check mode has an optional, single-use read-only profile check. Both STRATA_DIRECTION_PROBE_SHA and a distinct STRATA_DIRECTION_PROBE_PASSWORD must be supplied to that preflight alone. Neither may be supplied to serve mode. Both absent preserves existing behavior. The private release and held configuration must match, custody must be current and the ordinary preflight must pass. Standby is insufficient. Require STRATA_OFFLINE_ORDERS_DISABLED=true and all three execution flags explicitly false.

The second connection uses verified direct TLS to the configured database with the fixed strata_direction_probe role. Profile verification compares the function body, exact column permissions, role graph and all three view hashes against build constants. The profile check never invokes the function. A positive result only confirms the read profile. It neither validates a customer choice nor authorizes a run. The reader uses a transaction-local explicit join order for its large stopped-state comparison. The five-second limit is unchanged.

No credential provisioning, live role installation, private delivery channel, grant writer or worker activation is part of this change. Keep the socket-only SQL out of production.

## Managed schema review

The separate docs/qualification/direction-reader-disabled.review.sql is an operator proposal outside the migration runner. It has no LOGIN, enrollment, writer or authorization step. Include it at the same path when running the isolated database fixture. The fixture uses the limited operator, tests refused states and rollback, then verifies the two disabled roles and unchanged account, lease, policy and stake. It checks the installed function, permission and row-policy definitions against the existing comparison contract.

Do not run the fixture against a hosted database. Any managed installation requires independent review, a verified operator connection and a fresh idle window. The proposal takes nonwaiting locks on shared relations and rechecks the stopped state before commit. Failure rolls the transaction back. If completion is uncertain, inspect the catalog before any action. Leave the roles disabled until separately provisioned and authorized. This does not renew customer-specific custody or enable direction authorization.
