# Direct account review on the #497 sizing branch

Only the preview runs in the normal API. Under the existing authenticated user router, POST `/rounding/direct/review` accepts one field, `accountId`. The AAL2 subject must be a currently confirmed ADMIN distinct from the owner. The API uses a read-only transaction and has no confirmation route, issuer connection, venue client or registry write. Prerequisite evidence missing or inconsistent means denial.

## What the reviewer can check

The historical evidence comes from the single `direct_rounding_review_complete` event on [the guarded Railway run](https://railway.com/project/e254aec8-5b93-4938-b344-1020d5f854b4/service/9a58fc83-23bb-470a-9b1d-4be1f7931348?environmentId=76dec66a-693b-41b3-9a28-70278bad6a8f&id=d45975d8-79b5-4a96-b6c5-f4d7a81d5d48) at 2026-12-12 00:53:30 UTC. Its [producer](https://github.com/PatentFiles/Strata-Backend/blob/1d3acdb4841aff475346d48d22d2701377e40c80/artifacts/api-server/src/lib/strata/directRoundingPreflight.ts) authenticated the two read requests and completed the scope check. The diagnostic intentionally did not roll out.

The server retains the deployment, diagnostic revision, observation time and three digests. It reconstructs the exact V1 receipt in producer field order with the current commissioned account, subaccount 1, exchange 2 and both verified credential fingerprints. Neither key, account identifier nor response body is in the retained artifact. A copied digest in a browser request has no standing. The original event did not contain an owner, document, reviewer, validity grant or release authorization. The current owner comes from the account and both owner-scoped credential joins. A passing preview is a comparison with historical evidence, never a fresh runtime receipt.

The reviewer independently checks direct membership and the applicable [Kalshi fee rounding rules](https://docs.kalshi.com/getting_started/fee_rounding). The digest binds the displayed version of the precision and rounding rules. It is a semantic policy fingerprint, not a hash of the provider's web page. Changed rules require a new review. The operator must never infer membership solely from balance formatting or approve an exchange account based on a fee grant.

## Isolated confirmation and renewal

Run `node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/routes/directRoundingReview.postgres.test.ts` with PostgreSQL 17 and the locked workspace dependencies. The test creates restricted local logins and synthetic AAL2 sessions. The issuer fixture accepts only its dedicated disposable login, refuses the actual retained receipt and is absent from the deployed router. No application migration, production grant or runtime capability is supplied.

Before confirmation the authenticated reviewer sees the scope, prior generation, historical evidence and policy. The confirmation binds the exact preview, independent affirmative statement, document digest and requested expiry. The test service limits validity to the shorter of its supplied evidence window and two hours. Under the account lock it checks the current role and credential pair again. Audit bytes, prior revocation, publication and expiry readback share one READ COMMITTED transaction. Duplicate, changed or stale previews cannot consume a generation. An uncertain commit requires a readback before any new decision.

Production still requires trusted custody of the dedicated confirmation component and review validity, a real authenticated reviewer and separate exact-release approval. No isolated record can be promoted. No worker, fee, strategy, selector or order path changes here.
