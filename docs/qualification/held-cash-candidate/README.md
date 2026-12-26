# C52/53 held cash approval qualification

Offline only. No mounted endpoints or production migration. The application must continue to decline changes until it verifies independent PostgreSQL authority and a current restricted approval service.

Run Node 24 with `node --experimental-strip-types --test docs/qualification/held-cash-candidate/heldStakeIssue.test.mjs`. This uses synthetic owners and a transaction double. It imports the production policy codec. Run recross.cash.test.sql as a read-only PostgreSQL SELECT. The expected result is 80 of 80. The trigger fixture requires a disposable PostgreSQL 17 clone and the original pinned guards. It is intentionally restricted to that environment.

## Remaining integration

1. Maintain stopped state. Require authenticated expired-READY cancellation where applicable and disabled eligibility before a held policy transition. Verify current account, custody and issuer receipt, both credentials and service preflight. A signed diagnostic cannot serve as persisted reconciliation.
2. Mount only through the private authenticated owner service. Implement Port with the restricted transaction and revalidated independent signed cash, historical fee model, publication state, owner consent and policy identity. The two fragments describe pieces of this transaction and the run gate. They cannot run standalone. Authenticate each request with the existing AAL2 verifier. Regenerate server-owned receipt fields, including credentials, service, routing, documentation and verified history, under lock.
3. Qualify the held-policy predecessor guard, policy amount constraint, writer column permissions and issuer function pins together. Do not grant the API write access. Require controlled installation and owner review on the final release. Verify under the real restricted roles and two independent standard owners, including restart and rollback after partial writes.
4. Confirm matching saved revision and fee evidence at ARM, START and final dispatch. Test insufficient funds, stale approvals, expiry, no-fill and fresh refusal recross in both fee modes with all order transports disabled. Independent Warren paths are out of scope.
