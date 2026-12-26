# C52/53 held cash approval qualification

Offline only. No mounted endpoints or production migration. The application must continue to decline changes until it verifies independent PostgreSQL authority and a current restricted approval service.

Run Node 24 with `node --experimental-strip-types --test docs/qualification/held-cash-candidate/heldStakeIssue.test.mjs`. This uses synthetic owners and a transaction double. The source binding preserves attested historical terms, including the absence of an official capture, and rejects changed or conflicting publications. The market fee check remains independent. It imports the production policy codec. Run recross.cash.test.sql as a read-only PostgreSQL SELECT. The expected result is 80 of 80. The trigger fixture requires a disposable PostgreSQL 17 clone and the original pinned guards. It is intentionally restricted to that environment.

## Wallet confirmation and transaction handling

The **Use exact all-in stake** option uses `strata-cash-all-in-no-loss-v1`. The submitted preset, class evidence, stored revision and saved wallet view must agree. An allocation shortcut with a different preset ID cannot stand in for that selection. The private run check only recognizes the exact all-in ID. All entry costs fit within the selected amount.

The restricted function re-reads the account, position limits, stake and released lease after writing the audit observations. It must return the raw PostgreSQL policy and the saved view in the same transaction. The service checks the canonical policy hash and every field used by the wallet before commit. A missing or different owner, policy, amount or revision rolls the change back.

`heldPostgresPort.ts` owns transaction boundaries on the private pool. A lost commit response requires an independent settings read before another attempt. The host must provide the reviewed database functions for permission checks, state inspection, proof preparation and recording. The local tests use doubles for those functions. The PostgreSQL test checks the readback query on synthetic rows without changing a customer account.

## Remaining integration

1. Maintain stopped state. Require authenticated expired-READY cancellation where applicable and disabled eligibility before a held policy transition. Verify current account, custody and issuer receipt, both credentials and service preflight. A signed diagnostic cannot serve as persisted reconciliation.
2. Mount only through the private authenticated owner service. Connect the restricted gate to the transaction adapter and revalidate independent signed cash, historical fee model, publication state, owner consent and policy identity. The SAVE audit uses the same amendment and invalidation timestamp as the prior release revocation. It preserves existing activation history and issues no new run permission. The two fragments describe pieces of this transaction and the run gate. They cannot run standalone. Authenticate each request with the existing AAL2 verifier. Regenerate server-owned receipt fields, including credentials, service, routing, documentation and verified history, under lock.
3. Qualify the held-policy predecessor guard, policy amount constraint, writer column permissions and issuer function pins together. Do not grant the API write access. Require controlled installation and owner review on the final release. Verify under the real restricted roles and two independent standard owners, including restart and rollback after partial writes.
4. Confirm matching saved revision and fee evidence at ARM, START and final dispatch. Test insufficient funds, stale approvals, expiry, no-fill and fresh refusal recross in both fee modes with all order transports disabled. Independent Warren paths are out of scope.
