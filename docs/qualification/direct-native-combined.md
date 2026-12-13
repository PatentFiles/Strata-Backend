# Direct sizing and native recross qualification

The [combined baseline](https://github.com/PatentFiles/Strata-Backend/commit/6119ef0ba2c7d733121ad4111b1601cdb541bdd4) passed both fee modes. This branch adds [owner-only Direct authorization](direct-rounding-issuer.md). Keep its issuer and release proofs separate. The baseline was built over [#497](https://github.com/PatentFiles/Strata-Backend/commit/4a5e65b215af04a822fd34176ad2ee962df317c5). The two inputs are [native registration](https://github.com/PatentFiles/Strata-Backend/commit/2a10327ee7fbe89c06b47f8a4d3af3733209662c) and [the disabled issuer](https://github.com/PatentFiles/Strata-Backend/commit/ccde205b9a5f76bf47cf4c1936291278c1e5433a). Neither input SHA authorizes the combined tree. Resolve the full commit of the candidate under review. Requalification is required if its bytes change.

## Evidence and limits

Only the new combined test runs here. From a clean checkout with local dependencies and PostgreSQL 17, supply the actual candidate commit to the disposable runner.

```sh
revision=$(git rev-parse HEAD)
for mode in reviewed durable
do
  node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/directNativeCombined.postgres.test.ts "$mode" "$revision" || exit 1
done
```

The worker first proves the real registry read returns no authority. In this version, a test-only compiled event matches an ephemeral signer pair. A synthetic AAL2 owner uses the private issuer. The actual gate records a disposable OWNER_APPROVED decision, and both the registry and audit are checked before and after native recross. No registry query is intercepted. The fixture replaces order and cancel methods, denies mutations at the exchange transport and blocks external connections. Nothing establishes production approval or venue acceptance.

The expected result is one independently reconciled terminal zero fill, a distinct fresh BRTI crossing and one native recross at 51¢ for 28 contracts, reserving $14.84 within $15 all-in and $45 capital under hold-to-settlement. The second response stays UNKNOWN in the throwaway database. Direct release withdrawal and a different transaction token after FINAL must each fail before transport. An orphan source, native release change or duplicate must fail closed. The older review-only rows stay ineligible.

## Provisioning and release record

| Stage | Required evidence before proceeding |
| --- | --- |
| Database | Compare [issuer isolation](direct-rounding-issuer.md) and [registration SQL](terminal-zero-native-registration.sql) with the controlled schema. Use [this read-only inventory](direct-native-worker-preflight.sql) in a READ ONLY transaction as the worker. All four checks must be true. It does not authorize provisioning or verify the service login. |
| Service | Match issuer revision, build digest, retained [V1 receipt and policy](../../artifacts/api-server/src/lib/strata/directRoundingReviewEvidence.ts) and service identity. Check the direct Supabase address family, verified TLS and Railway egress, including IPv6 if required. Keep short validity unstarted until ready. The service preflight and an authenticated decision remain separate from release authorization. |
| Worker | Record the exact full candidate SHA, tree and affected test results. Keep Direct, BRTI, [native selection](terminal-zero-native-registration.md) and existing technical approval bound to the actual serving SHA. No CI, role or trading permission follows from this document. |
| Stopped proof | After authorized release, require the exact serving revision, stopped and disarmed state, active Direct and recross selections, fresh signed flat reconciliation and zero reserves. Use **Verify signed exchange evidence (read only)** in Wallets. Status refresh alone does not collect that evidence. Only the owner can ARM or START. |

## Combined account scope

When the release advertises both Direct precision and native recross, the two selectors apply together only to the champion session whose current owner-bound registry and credential pair reconstruct the retained diagnostic. Both switches and both exact release pins must match. A remaining pin keeps the session scoped if a switch is withdrawn. The existing individual release paths retain their own controls. No owner or account variable is introduced.

The PG17 combined test also commissions a separate disposable owner and supplies a valid independent registry entry. The test first proves this account qualifies for the standalone precision selector. It then checks that the paired rollout preserves this account's original sizing and single-attempt behavior and does not select Warren. Neither the control nor the owner fixture is persisted.
