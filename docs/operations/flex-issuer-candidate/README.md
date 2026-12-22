# Flex owner approval: review-only, default-off foundation

Target: managed Direct Review on the verified existing main build. These files
are in docs, not Supabase/Drizzle automatic migrations. The rollout in this
patch creates no roles, credentials, callable issuer, row policies or runtime
grants. It does not change existing approvals, fee terms, account/worker state,
or allow order placement. Do not add environment flags or enable a route.

1. A custodian must review and separately authorize applying exactly
   `01-default-off-schema.sql` to the intended stopped/maintenance environment
   after verifying its existing V2 contract and absence of Flex roles/procedure.
   Snapshot V2 constraints, original ACL and guard digests.
2. Read back with `03-catalog-read-only.sql` under a read-only transaction.
   Every check must be true. Confirm all existing V2 constraints/ACLs unchanged.
3. `04-rollback-empty-only.sql` is allowed only for the same empty inert objects,
   by a reviewed custodian with complete row visibility. It stops if any
   receipt, Flex role or issuer function exists. Preserve evidence rather than
   dropping any nonempty or activated foundation.
4. A future distinct reviewed change must provision separate runtime roles,
   reference a separate secret only in the managed one-shot process, establish
   real save/start permissions and a scoped worker reader, and prove the
   same committed owner record through the exact hosted build with order
   submission disabled. No fixture is a license or a real owner approval.

The default-off code today adds only an explicit same-SHA one-shot
`--service-preflight`; without pinned Flex configuration, legacy V2 is unchanged.
Against the inert foundation this probe cannot report a valid Flex connection
because the distinct role, gate and secret are intentionally unavailable.
The exact gate body in `issue-gate-body.sql` is fingerprint/test reference only,
not a manual installer, and this change never invokes it.

Native review (fresh disposable PG17 per test) from `artifacts/api-server`:
```sh
node scripts/run-v13-disposable-postgres.mjs src/direct-review/flexOwnerConnection.test.ts
node scripts/run-v13-disposable-postgres.mjs src/direct-review/flexInertFoundationNative.test.ts
```
