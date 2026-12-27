> **Deployment update — December 17, 2026:** for routine protected-main builds, use the [managed private release procedure](../operations/direct-review-managed-release-20261217.md). It replaces historical operator-maintained commit/tree pins with actual build and bundle verification. Service readiness is distinct from owner review eligibility; no custody, expiry or financial approval is bypassed. The original one-shot and owner-decision boundaries below remain preserved.

# Commissioned owner service setup

The [preflight job](../../artifacts/api-server/railway.direct-review.json) is specific to Strata-Direct-Review in the [pinned production environment](../../artifacts/api-server/src/direct-review/stagedService.ts). It has a separate config path, runs once, opens no port and never restarts. Do not point a backend service at this file. No step starts a worker.

## Controlled change

1. Start from the exact reviewed commit. Use locked dependencies. Build with `node artifacts/api-server/scripts/build-direct-review.mjs`. Compare the full revision, target, source and bundle digests with the qualification record. The target must be `preflight-only`. Never use a floating branch as the release identity.
2. Generate the inert SQL offline with `node artifacts/api-server/scripts/direct-review-plan.mjs schema`. Review it as a single transaction. It requires the managed PG17 database owner and the existing registry and Auth bridge. It creates two NOLOGIN roles, transfers ownership inside the transaction, removes temporary SET and CREATE, installs column and row restrictions, and creates no binding or authority. Do not run the source fragments separately. Partial installs and unexpected privilege changes must stop the change.
3. PostgreSQL 17 automatically gives its non-superuser creator an ADMIN link. Only the bootstrap grant from `supabase_admin` to `postgres` with both SET and INHERIT false qualifies. It conveys no membership usable by the worker. No runtime or service grants are made to either principal. The writer can read only the Auth ID, confirmation and ban status. It cannot read email, role assignments, Vault or secrets.
4. Login activation and secret delivery are separate controlled infrastructure actions. Only the service role may receive LOGIN. Use a dedicated, privately managed credential confined to the isolated service. The writer remains NOLOGIN. Do not copy a worker DSN or expose keys in the SQL, command history or logs.
5. When the service is ready, generate the technical binding with `node artifacts/api-server/scripts/direct-review-plan.mjs binding "$REVISION" "$ISSUER_SOURCE_DIGEST" "$TECHNICAL_ID" "$UTC_DEADLINE"`. Supply an opaque UUID and an explicit UTC timestamp ending in milliseconds and Z. The controlled database session must already have the exact commissioned account in the session-local setting `strata.direct_review_account`. The plan derives and verifies the owner, provider, account, both fingerprints, diagnostic and policy in the database. Repetition preserves the original deadline. A changed or revoked binding refuses. This technical metadata cannot record a decision. Do not begin a short approval window during setup.
6. Keep the service on the exact commit, with the reviewed config path and only the [isolated settings](direct-rounding-issuer.md). Confirm direct database DNS, trusted TLS and address-family reachability from the actual Railway service. The PG17 rehearsal checks the TLS settings but substitutes a loopback transport. A successful real run must return `issuer_preflight_only`, `reviewRecorded=false`, `executionAuthority=NONE` and exit zero. A missing or mismatched dependency stops the job.

## Private owner action

The one-shot binary cannot start a listener, including with the former service switch or a changed start command. A separate, explicitly authorized private build from the same reviewed commit uses `node artifacts/api-server/scripts/build-direct-review.mjs --private-owner`. It produces `dist/direct-owner-private.cjs` in the API package. Its `--serve` mode requires the exact service binding, the owner switch and `STRATA_DIRECT_OWNER_PUBLISHABLE_KEY` containing only the Supabase publishable key. Keep ingress private with an authenticated loopback forward. No public domain, shared proxy, forwarded headers or public network listener.

Open `http://127.0.0.1:<local-port>/rounding/direct/owner/` in the owner's private browser. The page signs in directly to the pinned Supabase project and verifies the enrolled authenticator. It uses an in-memory session with no token import, storage export or shared Wallets session. Enter the execution account ID and use **Preview evidence**. This reads the issuer's digest. Review Direct membership, the displayed policy and chosen duration before checking the box and selecting **Approve Direct rounding**. Preview expiry clears the decision and requires a new preview. Revocation requires another explicit action. If the response is ambiguous, inspect the authoritative audit before retrying. Sign out after use.

The [separate release gates](direct-native-combined.md) still require exact stopped serving proof, fresh signed exchange reconciliation and zero reserves. Only the owner may ARM or START.

## Qualification only

Use `node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs` with these targets on loopback PG17. The order transport is disabled. The alternate diagnostic and temporary Auth service exist only in the test bundles.

* `src/direct-review/provision.postgres.test.ts "$REVISION"` tests the installer and binding twice, management-only and forbidden memberships, withdrawal and the actual one-shot entry with a test-only diagnostic and local DB transport.
* `src/direct-review/ownerClient.test.ts` uses an isolated Playwright Chromium context, intercepted Auth endpoints, signed test tokens and the real restricted SQL gate. Provide installed Playwright modules and Chromium via `STRATA_TEST_PLAYWRIGHT_MODULES` and `STRATA_TEST_CHROME` if they are outside the default search paths.
* `src/lib/strata/directNativeCombined.postgres.test.ts reviewed "$REVISION"` and the same invocation with `durable` exercise the actual owner-issued registry through native worker FINAL. The earlier simulated projection is removed.

## Strata C52/53 owner access with MFA

The managed, held-cash issuer can also serve an isolated review at
https://strata-backend-production-e38b.up.railway.app/c52/ without an SSH tunnel.
Only the first-party Champion API serves the page. Never add a domain, TCP proxy,
or general forwarding rule to Direct-Review. Its owner app stays on loopback.
An opt-in adapter accepts encrypted requests on one private IPv6 interface at
port 18453. Before displaying sign-in, the tab checks the encrypted POST and
reply path using an empty message without a token. That check has no access to
owner handlers or the database. The browser sends only its origin on same-site
encrypted requests. An absent or null Origin still fails. The six named owner
operations independently require AAL2 and validated inputs. No ARM, START,
account selection by URL, or order route is available. Use one issuer instance
so each tab's public key and one-use nonce checks stay together. A restart
requires a new login. Check saved state before retrying any uncertain result.

1. Keep execution off. Verify the clean protected-main build, stopped account,
   source manifest and existing unused custody. For the installed predecessor,
   run `node docs/qualification/held-cash-candidate/upgradeHeldCustody.mjs --rollback`
   with the seven exact rebind arguments from the private deployment plan.
   Review and rehearse that SQL on PG17. Only after success use the identical
   arguments with `--commit`. This updates the stake gate and replaces unused
   technical custody atomically. It cannot extend the deadline, move a decision
   or approve new terms. Verify the old slot is revoked and the policy unchanged.
2. Set the replacement custody ID on Direct-Review. Enable
   `STRATA_C52_OWNER_PORTAL_ENABLED=true` only on the managed private issuer and
   matching Champion API. Check the issuer listener, stopped signed reader,
   qualification, HTTPS page and same-revision config. Disable both switches
   to remove this access. Do not roll an old worker across a new SQL digest.
3. The owner signs in directly to Supabase with an enrolled authenticator.
   The saved stake loads automatically. Enter the fee-inclusive amount, then
   select **Review change**. Verify the capital change, full allocation and fee terms before
   confirming. A second read checks the saved revision. This is separate from
   owner ARM, the Direct decision for the matching armed run, and owner START.
