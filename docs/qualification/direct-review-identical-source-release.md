# Identical private-issuer source across a strategy-only release

A Warren-only backend patch can produce a new deployment revision while the
private reviewer source digest is unchanged. That is expected isolation, not
evidence of predecessor drift. The offline rebind plan now accepts the same
64-character issuer source digest when the exact deployment revision changes.

All other checks remain: a real managed PG17 operator, original predecessor
binding digest, exact account/owner/credential fingerprints, same provider and
service identity, stopped and financially flat accounts, no current ARM work or
pending funding, no decisions made through either slot, an unchanged unexpired
deadline, and no changes to owner history or spending authority. A new slot is
linked atomically; response-loss replay is identical and cannot extend its life.
This is technical deployment metadata, not an owner approval or a trade.

Before applying a generated plan, verify the exact new build and both sources,
and read the previous slot/deadline/binding hash from production. Use the
existing direct-review-plan.mjs rebind mode; do not hand-edit generated SQL or
replace an owner decision. Recheck controls immediately before the operation.
The same-source native regression runs in the existing managed PG17 test,
including rollback, wrong predecessor, same-revision refusal, active-account
refusal, immutable history and exact replay checks.
