# Direct rounding for the commissioned owner

The sole decision maker for the retained diagnostic is the current authenticated owner of the commissioned account. The service records `OWNER_APPROVED` or `OWNER_REVOKED`. It does not ask for a second reviewer, an ADMIN role, an approval reference or an assignment. No other account can use this receipt. Other accounts retain the existing registry rules.

## What binds this account

[The retained event](direct-rounding-review-intake.md) came from the order-disabled diagnostic. Both PostgreSQL and the service recompute its SHA-256 digest with the current account ID and two distinct verified credential fingerprints. The account ID must reproduce the existing commissioning derivation from the provider connection, subaccount 1 and exchange 2. Both credentials must belong to the same owner, financial account and provider. A caller cannot provide the diagnostic, an identity, a key or a worker release.

The private service accepts only a signed, unexpired Supabase AAL2 token for the configured issuer, authenticated audience and role. The locked SQL path checks the confirmed, unbanned owner and the credential pair again. The worker independently matches the retained commitment, applicable policy, provenance, generation, expiry and revocation. It still needs fresh signed venue evidence for Direct sizing and the existing release and execution gates.

## Controlled setup

| Boundary | Required state |
| --- | --- |
| Database | Verify the existing [registry](direct-rounding-authority.sql) and serialization triggers. Use the [controlled installer and binding](direct-review-provisioning.md) for a separately authorized change. The installer incorporates audit storage and the owner gate. Do not separately run the included SQL fragments. |
| Worker | Preserve existing registry SELECT and restrictive runtime privileges. No decision rights, issuer membership, custody or audit access. Use [the read-only inventory](direct-native-worker-preflight.sql) in a read-only transaction as the ordinary worker login. |
| Service | Isolated `strata_direct_review_service` LOGIN NOINHERIT. Only private schema usage and EXECUTE of the single gate. The service holds its own credential and trusts the project's public JWKS. No trading, Vault, admin or general application secrets. |
| Function | `strata_direct_review_writer` NOLOGIN NOINHERIT owns only the guarded function. Follow [the exact column inventory](../../artifacts/api-server/src/direct-review/preflight.ts). Require immutable Auth view, lock-only update restrictions, insert-only audit and narrowly constrained registry insertion and revocation. No access to role assignments. |
| Binding | The private technical binding contains the exact build and service identity, Auth issuer, pinned diagnostic and policy, commissioned owner/account, financial and provider connections, key fingerprints and a finite window. It is deployment metadata. It cannot confer approval. The owner decision creates the first approval generation. |

Neither service role gets privileged memberships, schema creation or RLS bypass. RLS must limit new registry records to owner provenance with matching actor and constrain updates to revocation. Protect the isolated service login and its same-host ingress. Never log tokens, bodies, credentials or connection strings.

Build with `node artifacts/api-server/scripts/build-direct-review.mjs`. Compare the full revision and source digest to the exact review commit. Verify direct Supabase DNS address family, TCP 5432, certificate trust and hostname verification from the intended Railway service. An IPv6-only endpoint needs working outbound IPv6 there. Keep the service disabled while preparing infrastructure. Do not substitute a pooled identity or disable TLS verification.

Use the provider's Railway identity and commit metadata, production mode, `STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN`, opaque technical `STRATA_DIRECT_REVIEW_CUSTODY_ID` and the isolated `STRATA_DIRECT_REVIEW_DB_PASSWORD`. The binding must match [configuration](../../artifacts/api-server/src/direct-review/config.ts) byte for byte in content, including `mode=OWNER_ONLY`. The read-only command `node artifacts/api-server/dist/direct-review.cjs --preflight` opens no listener. The default binary cannot serve. The separately built [private owner client](direct-review-provisioning.md) requires its own explicit start command, enablement and publishable Auth key. The old reviewer switch cannot enable this route.

## Owner actions

The private service exposes three POST endpoints beneath `/rounding/direct/owner/`. All require the owner's verified AAL2 session. The ordinary API preview remains read-only and cannot supply a confirmation digest for the issuer.

1. Send only `accountId` to `preview`. Check the displayed account, subaccount, exchange, evidence timestamp and [rounding rules](https://docs.kalshi.com/getting_started/fee_rounding). The preview expires at the next two-minute boundary or the binding deadline, whichever comes first.
2. If approving, explicitly choose the owner statement and an expiry. Send `accountId`, `confirmation`, `previewDigest`, `diagnosticDigest`, `documentationPolicyDigest` and `expiresAtMs` to `confirm`. Never auto-confirm a preview. Validity is at most two hours and cannot outlast the binding.
3. To withdraw an existing approval, obtain a fresh preview and explicitly choose the revocation statement. Send the same fields except expiry to `revoke`. The original entry becomes revoked and a new revoked generation preserves the withdrawal. If service access or credentials change, stop execution and use the controlled registry revocation process. Revoking service access alone does not invalidate a published generation.

Each decision locks the commissioned account, reconstructs the preview, inserts immutable audit bytes, retires any prior approval, writes the next generation and verifies readback atomically. A commit with an unknown outcome requires authoritative readback before retry. The owner decision cannot authorize a release or send an order. Keep [stopped proof, exact release authorization and owner ARM/START](direct-native-combined.md) separate.

## Disposable tests

The runner retains the former intake and native recross paths. Its `src/direct-review/trust.postgres.test.ts` target checks the actual pinned service, restricted roles and refusals. The `src/direct-review/owner.postgres.test.ts` target compiles a synthetic diagnostic into a disposable test bundle only and pins the matching throwaway schema. It exercises AAL2 approval, audit rollback, worker readback and revocation on loopback. The production build cannot select that diagnostic. No fixture decision can be promoted.
