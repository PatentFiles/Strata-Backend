# Direct rounding confirmation service

**Disabled by default.** This is a separate review candidate based on [the authenticated intake](https://github.com/PatentFiles/Strata-Backend/commit/8eaf4e52f5d52a9bd9b8d0b5ecf4b27acdbf2a74). The normal API retains its read-only preview. Its build, worker, public customer onboarding and trading routes have no issuer connection or confirmation handler. There is no startup migration, role provisioner, automatic decision or release switch here.

## What must exist first

The organization must independently authorize a specific eligible administrator to review this scope and designate a trusted database and service custodian. A custodian must verify the original authorization in the organization's own system and control its reference and revocation. A reference UUID alone cannot establish provenance. An owner rollout instruction, fee consent, diagnostic success or PR review cannot substitute for that independent decision.

Under a separately approved infrastructure change, the custodian must verify the existing [registry and serialization triggers](direct-rounding-authority.sql), [insert-only audit storage](direct-rounding-review-audit.sql), immutable Auth view and [custody table and guarded function](direct-rounding-custody.sql). These files are for review. They contain no issuer login credential or production access grant. Never copy a disposable role setup or insert registry records by hand.

| Principal | Required boundary |
| --- | --- |
| Ordinary API and worker | Existing registry read access only. No confirmation function execution or writes to custody, registry or audit, including via inherited roles. |
| `strata_direct_review_service` | Isolated LOGIN, NOINHERIT, private schema usage and EXECUTE on the single guarded function. No direct table access. Only the authenticated service may hold its secret. |
| `strata_direct_review_writer` | NOLOGIN, NOINHERIT, owner only of the guarded function. [The enforced column inventory](../../artifacts/api-server/src/direct-review/preflight.ts) covers Auth and role verification, account and credential metadata, custody, registry publication and audit insertion. No Vault, key material or financial writes. |
| Organization custodian | Separate control of custody windows and restricted service deployment. No runtime or issuer membership in either direction. |

Neither dedicated principal can have administrator, schema creation or RLS bypass rights. Lock-only UPDATE columns require restrictive `WITH CHECK (false)` policies or the existing immutable Auth trigger. The custodian must independently validate the applicable RLS policies, isolated service identity, network path, audit retention and revocation procedure. The database trusts only the dedicated login to pass the subject authenticated by the service. Access to this login confers that trust. Never share it with an operator, API, worker, application pool or general SQL console.

## Binding and preflight

Each independently managed custody window binds a unique approval reference, eligible non-owner reviewer, account and owner, financial account, provider connection, both distinct current credential fingerprints, next generation and finite validity. The table permits one unrevoked window per account. Its checked evidence is the [retained historical event and policy](../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts). Changes to that event or policy require a reviewed code and database change. [The original evidence](direct-rounding-review-intake.md) establishes historical scope only.

The custodian must compare the exact issuer source digest and revision against the controlled build. The `service_binding` object must match [configuration](../../artifacts/api-server/src/direct-review/config.ts) exactly, including Railway project, environment and service IDs, issuer revision and source digest, Supabase Auth issuer, retained diagnostic and policy digest. No reviewer, customer identifier or exchange secret goes into deployment settings. Eligibility comes from the private custody record and current database state.

From the repository root with locked dependencies, the standalone build command is `node artifacts/api-server/scripts/build-direct-review.mjs`. Its first-party input check excludes application startup, worker and test fixtures. The ordinary build does not start it.

* The controlled service needs `NODE_ENV=production`, provider-supplied Railway identity and commit metadata, `STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN`, opaque `STRATA_DIRECT_REVIEW_CUSTODY_ID` and separately managed `STRATA_DIRECT_REVIEW_DB_PASSWORD`. It uses a direct, certificate-verified connection to the same Supabase project. Keep shared database, admin, wallet and execution credentials out of this environment.
* `node artifacts/api-server/dist/direct-review.cjs --preflight` runs read-only, reports a redacted result and exits without a listener. The service checks effective role rights, function body digest, ownership, relevant triggers, custody, confirmed ADMIN eligibility, exact current credential pair and reconstructed V1 receipt. Missing evidence or mismatched permissions must keep the service disabled.
* Serving requires both `--serve` and `STRATA_DIRECT_REVIEW_ENABLED=true` following an authorized infrastructure change. Preflight runs again before the loopback listener opens. Use a private same-host authenticated ingress and suppress authorization, request and response logging. The process needs access to the configured project's JWKS and database only. No venue calls are involved.

## Independent decision

Both private endpoints require an unexpired AAL2 bearer token signed by the configured project's Auth issuer for the authenticated audience and role. Neither endpoint accepts a reviewer identity, approval reference, receipt body or worker SHA. The reviewer must still be the named, confirmed and unbanned ADMIN, distinct from the account owner.

1. POST `/rounding/direct/preview` with only `accountId`. Independently check Direct membership, the displayed scope and evidence time, and the applicable [rounding documentation](https://docs.kalshi.com/getting_started/fee_rounding). The ordinary API preview cannot be used to confirm. The private preview also binds the custody window, service and generation.
2. Only after an affirmative human decision, POST `/rounding/direct/confirm` with `accountId`, the explicit independent `confirmation` statement, `previewDigest`, `diagnosticDigest`, `documentationPolicyDigest` and the chosen `expiresAtMs`. Never automatically echo a preview as a decision. Expiry is limited to two hours and the custody deadline.
3. The function locks the account, checks the custody, role and credential rows again and recomputes the preview digest. Audit bytes, prior revocation, next generation and exact readback share a READ COMMITTED transaction. The service checks permissions, expiry, session and readback before commit. If the outcome is unknown, stop and inspect the authoritative registry and audit before any new decision. Do not retry automatically.

Revoking a custody window prevents new decisions. Already issued registry authority has its own expiry and revocation path. Renewal needs a new window and review. A review never authorizes a release or a trade. The exact worker SHA, stopped serving proof, fresh signed exchange reconciliation, zero reserves and owner-controlled activation remain separate.

## Disposable verification

`node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/direct-review/trust.postgres.test.ts` uses a new loopback-only PostgreSQL cluster and synthetic roles. It exercises drift, direct access denial, identity and evidence rejection, and revocation during a lock wait. The positive database readback uses a separate synthetic evidence pin in that cluster only. The real service refuses this schema. The test forces the deferred audit constraint and rolls back before any decision can commit. It checks zero committed audit and authority rows. This establishes no production role, assignment or approval.
