# Reviewed API fee consent for an unchanged scope

This is a separate opt-in change after the Direct run upgrade. It applies only to the reviewed API policy. The durable owner fee model and the separate single-owner standing source retain their own rules. Nothing here creates a policy, chooses a fee mode, arms a worker or signs an approval.

## Controlled rollout

1. Stop, reconcile and drain the affected deployment first. Require the exact release and a fresh independent qualification for that revision. Confirm the current restricted API role, RLS, Auth view and the existing migrations 0030, 0034 and 0042. Use the reviewed [transaction](reviewed-api-fee-standing-v2.sql) through change control. It changes constraints and adds immutable terms without granting permissions, updating records or issuing consent.
2. With orders disabled verify exact source, deployment, database and transport. The feature requires `STRATA_REVIEWED_API_STANDING_SHA` to equal the full current Railway SHA. Leave it absent on the preceding Direct-only release. No V1 consent or review is extended. A current V1 review or non-revoked delegation can prevent enrolment. Use the existing explicit revocation process if migrating such a scope. Never edit deadlines or repurpose a prior row.
3. In authenticated AAL2 sessions, read `GET /me/fees/standing/readiness` under the Strata API. Display the full SHA, rate digest and policy hash, original grant and reviewed model IDs. Show each decision separately, including that its term ends at revocation or a scope change. This patch covers the backend API. Existing clients that submit the original text still request only finite terms.
4. A confirmed technical ADMIN must independently review the official source for this release. Only after review use `POST /me/fees/standing-model/review` with the existing official evidence URL, evidence SHA-256 and note, exact `expectedSha`, `rateDecisionDigest` and the explicit `MODEL_UNTIL_REVOKED` confirmation defined in [the terms](../../artifacts/api-server/src/lib/strata/reviewedApiStandingTerms.ts).
5. A distinct owner must explicitly choose `POST /me/fees/standing-delegation/consent` for that model using its ID, their original grant ID, `expectedSha`, `expectedPolicyHash`, `rateDecisionDigest` and the separate `OWNER_UNTIL_REVOKED` text. A mismatched model or policy, revoked signer, missing provenance or failed provider observation denies authorization. No model or owner action may be simulated in production.

## During a run

Every stage and order checks current official market evidence. Only the bounded 15-minute observation lease can renew automatically. The original signed review, explicit owner delegation and model are immutable. Entry and protective verification require matching terms, policy, fee model and deployed SHA. The protective path still uses its independent release and fresh fee proof. The current consent is checked again with transaction locks before dispatch. A decision already transmitted to the venue cannot be undone by revocation.

The owner can withdraw at `POST /me/fees/standing-delegation/revoke` and an authorized reviewer can withdraw the technical model at `POST /me/fees/standing-model/revoke`. The existing revocation confirmations and reasons apply. Keep access to authenticated STOP independent. A V2 record blocks fallback to the original bootstrap grant even while it is current. A changed release needs a new review and consent. Unknown evidence keeps entries closed.

## Orders-disabled verification and rollback

Follow [the disposable clock setup](direct-owner-controlled-run.md) using this branch's updated PG17.11 patch. Use a clean checkout and an isolated environment without exchange credentials. Run each mode sequentially.

```sh
sha=$(git rev-parse HEAD)
runner=artifacts/api-server/scripts/run-v13-disposable-postgres.mjs
for fee in reviewed durable
do
  node "$runner" src/lib/strata/directNativeCombined.postgres.test.ts "$fee" "$sha" controlled-run 31-days
done
```

Check for the 744-hour horizon and native passes, plus the reviewed-scope pass for reviewed mode. The tests use synthetic AAL2 signatures, the actual signing and consent handlers, restricted PG roles, a single SQL and JavaScript time jump, mock exchange reads and a disabled transport. Hosted MFA, the browser, a complete ARM rehearsal and a real-time soak remain separate checks.

To roll back, stop entries, reconcile outstanding exposure and drain workers. Withdraw the affected consent and model through the supported authenticated controls when appropriate. Keep the additive schema and immutable history. Do not restore the old constraints over V2 rows or remove revocation history. Never treat pin withdrawal alone as an exposure recovery procedure.
