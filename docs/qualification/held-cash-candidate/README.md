# C52/53 held cash approval qualification

Offline only. No mounted endpoints or production migration. The application must continue to decline changes until it verifies independent PostgreSQL authority and a current restricted approval service.

Run Node 24 with `node --experimental-strip-types --test docs/qualification/held-cash-candidate/*.test.mjs`. This uses synthetic owners and a transaction double. The source binding preserves attested historical terms, including the absence of an official capture, and rejects changed or conflicting publications. The market fee check remains independent. It imports the production policy codec. Run recross.cash.test.sql as a read-only PostgreSQL SELECT. The expected result is 80 of 80. The trigger fixture requires a disposable PostgreSQL 17 clone and the original pinned guards. It is intentionally restricted to that environment.

## Wallet confirmation and transaction handling

The **Use exact all-in stake** option uses `strata-cash-all-in-no-loss-v1`. The submitted preset, class evidence, stored revision and saved wallet view must agree. An allocation shortcut with a different preset ID cannot stand in for that selection. The private run check only recognizes the exact all-in ID. All entry costs fit within the selected amount.

The restricted function re-reads the account, position limits, stake and released lease after writing the audit observations. It must return the raw PostgreSQL policy and the saved view in the same transaction. The service checks the canonical policy hash and every field used by the wallet before commit. A missing or different owner, policy, amount or revision rolls the change back.

## Private host and database contract

`connectHeldOwnerActions` in `heldOwnerGate.ts` composes the existing Supabase verifier, the scoped account resolver, the issuer and the PostgreSQL transaction. Only the private loopback host can register the two handlers. Both calls need the same authenticated owner and session. The trusted host supplies its own independent installation check and two signed-reader operations. The approval service never receives exchange credentials. The reader records a signed balance before preview, then makes a new observation after confirmation. Each transaction checks that the persisted balance is less than five seconds old. A preview can last up to two minutes, bounded by session and custody deadlines. The confirmed balance must match the amount reviewed. Before taking the serializable write snapshot, the adapter acquires the shared publication lock without waiting. It rejects an in-progress withdrawal. A failed transaction or uncertain unlock discards the session. A lost commit response requires a separate settings read.

`heldStakeIssue.fragment.sql` contains the complete candidate body for the separate serializable save gate. The service sends the exact PostgreSQL JSONB encoding through the production policy hash codec. The gate verifies the prior custody interval and retired fee model, rejects ambiguous credentials, derives the execution account from the provider, and independently checks each credential, the reviewed account, evidence, policy, lease and fee terms. It checks the class receipt and the bound wallet view under lock. A save grants no permission to trade.

`run-binding.fragment.sql` contains the run gate body for the existing READ COMMITTED protocol. It binds the saved revision and amount to a READY attempt, checks the current receipt and both credential incarnations, and keeps revocation tied to the original immutable grant. The prepared statement digests cover the complete UTF-8 function bodies, including final newlines. The disposable PG17 job creates temporary invoker functions to check syntax, digest identity and unauthorized refusal. This test cannot establish an authorized production write.

## Release dependencies

1. Provision the separate managed renewal transport through the production custodian and complete the authenticated stopped renewal with a fresh signed flatness proof. Keep the worker released. Neither a login change alone nor an ordinary balance check renews custody.
2. Review the minimum writer permissions, row policies, policy constraint, predecessor guards, worker preflight and both private issuer profiles together. The current production policies deny this transition. No grant or production installation is included in the disposable fixtures.
3. Bind the trusted signed reader and installation check on the private host. Register the owner handlers only after verifying the controlled installation and supplying an authenticated owner screen. Test the real restricted roles with two independent standard owners, denial, restart, repeated edits, unchanged-build renewal, concurrent actions and rollback. Keep all order transports disabled.
4. Verify the persisted wallet view and the approved revision through ARM, START and final dispatch, including both fee modes and refusal recross. Preserve the existing independent Warren path. Owner confirmation, fresh account reconciliation and live market evidence remain separate from release qualification.
