# Direct Review: verified main releases without fixed commit settings

## Incident
The Railway service retained both a source commit pin and a shell build command that compared every build to an older revision/tree. This rejected newer protected-main deployments before compilation. The two legacy SHA feature variables would also reject startup after the build issue was removed. The existing account custody window was expired, independently of code or infrastructure health.

## Managed private service configuration
Apply only to `Strata-Direct-Review`, not the API, router, Warren, or the qualification service:

- Source: `PatentFiles/Strata-Backend`, branch `main`, no source `commitSha` override.
- Build: `node scripts/railway-build.mjs review`.
- Pre-deploy: `node scripts/railway-review-launch.mjs check`.
- Start: `node scripts/railway-review-launch.mjs serve`.
- Preserve existing dedicated database secret, CA, Supabase origin, private publishable key and custody identifier. Do not copy application/worker DSNs or exchange keys.
- Set `STRATA_DIRECT_OWNER_RUN_ENABLED` and `STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED` to their previously enabled feature states (`true` for both in the incident service), then remove the two obsolete manually maintained `*_SHA` variables. The launcher derives compatibility fields from the verified image and does not enable a feature absent its explicit switch.
- Retain `STRATA_DIRECT_OWNER_REVIEW_ENABLED=true` for the separately built private owner listener. `STRATA_DIRECT_REVIEW_ENABLED` is not a new public-serving switch.
- Keep network ingress private and the listener on `127.0.0.1`; do not add a public domain, proxy header authorization, shared issuer URL or binding on all interfaces merely to pass a hosted HTTP check.

The build reconstructs and checks the actual provider checkout, not an older allowed hash. Each distinct bundle has a manifest with actual commit, source digest, tree, clean Git provenance and SHA-256 of the emitted executable. Startup checks all of these and the main-branch provider identity before importing or opening the service. This is artifact verification, not permission to trade.

## Two different readiness states
`--service-preflight` and `--serve-managed` verify the dedicated database connection and exact restricted roles, grants, RLS and expected gate definitions. Permission drift or a database error still prevents readiness. They separately perform the unchanged owner preflight and report `ownerReviewReady` plus its refusal reason. A missing, changed, revoked or expired custody binding can leave the infrastructure healthy while owner review remains unavailable. This does not authorize an account or cause a SQL write.

The prior `--preflight` and `--serve` modes retain their strict custody semantics for historical callers and tests. The preflight-only binary still cannot become a listener. Every owner preview/confirm/revoke request still uses the original authenticated AAL2, exact binding, unexpired evidence, policy, account ownership, lock, digest and deliberate confirmation checks. No approval or custody record is rewritten or renewed by this deployment.

The managed listener exposes `/healthz` only on loopback. It rejects forwarded headers, foreign hosts and query parameters, makes read-only checks, and returns infrastructure status separately from owner review eligibility. Startup performs its own bounded HTTP GET to that private endpoint and records `privateHealthVerified=true` only after the real route passes. A failed self-check closes the listener and fails the process. This supports real verification without making the service public or registering new SSH keys.

## Verification and rollout
Run launcher identity/feature tests, workspace typecheck, build both targets, native owner tests (including unknown/expired custody and denied worker roles) and managed-PG provisioning tests. The exact CI-reviewed merge must be deployed with the service's updated settings. Read back build identity, successful pre-deploy, actual private HTTP self-check, Railway deployment success, and absence of public ingress.

When `ownerReviewReady=false`, do not describe the account as approved or ready to trade. Use the existing account-specific reconciliation/approval process when genuinely necessary; do not edit technical custody to manufacture financial consent. Starting a bot remains the account owner's separate action.

## Rollback
Keep the preceding successful deployment available. A configuration/build rollback must preserve dedicated secrets and financial history, and be judged against the same current database permissions. Reinstalling the obsolete fixed-commit shell command is not a durable repair. No migration or financial-state rollback is part of this change.
