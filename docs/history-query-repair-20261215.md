# Live history read-path repair — December 15

The production History request reproducibly exceeded its unchanged four-second
statement budget. Two independent costs were confirmed with a read-only plan:
(1) a per-exit lateral scan of 367,000 observations for refusal diagnostics;
(2) a full heap read of roughly 194,000 wide decision journal rows (250 MiB)
for narrow counts/sorting. One bounded EXPLAIN ANALYZE took 8.965 seconds;
7.864 seconds were in the decision heap scan. Raising the normal timeout is
not part of this change.

An additive partial refusal lookup index and a narrow covering summary index
are applied as migrations. The cover includes only identity, time, stage,
outcome and reason code; no JSON facts or arbitrary detailed messages. The
query resolves refusals once for the intent cohort instead of once per exit.
The four-second budget, owner binding, database ADMIN recheck, exact counts,
fees, recorded P&L, cursor ordering and export evidence remain unchanged.

GET /api/strata/live-history/accounts independently loads the authorized account
directory under the same owner/MFA access layer, a database role check and a
one-second query budget. Its bounded read slots are separate from activity
aggregation, so an aggregation failure cannot erase account choices. The
client discards prior identity/scope data and never guesses blank owner names.

Read-only production comparison after both indexes: deployed query 2201 ms,
repaired query 1362 ms, directory 241 ms; four accounts and 50 rows, with exact
full-response equality for the two history queries at the same cutoff. These
are observations from one cross-region client, not an availability guarantee.
More data or different filters can require a different plan; bounded failures
remain visible rather than claiming empty or successful history.

Native PostgreSQL regression tests cover owner/admin/forged-role scope, full
ledger/decision parity, pagination, reporting semantics, a missing activity
table with an independently available directory, idempotent indexes and 30,000
unrelated observations. No transfer, worker, approval or financial row changes.

Deploy this backend before the companion frontend directory/progress controls.
Migrations are additive and already recorded with matching Supabase versions.
Rollback code independently; retain indexes or DROP the two explicitly named
reporting indexes after checking query performance. Never delete event data or
change RLS/grants to fix a reporting timeout.