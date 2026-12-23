# Restricted SAVE inspection under disposable PostgreSQL

## Scope

The ordinary API role cannot read or lock private service custody. This fixture exercises the SAVE and confirmation as two independently authenticated steps. Each uses the existing AAL2 verifier in its own request context. They share the owner and exact authenticated session. The two PostgreSQL login sessions have no membership in each other's roles. Separate NOLOGIN function owners use constrained RLS and pinned search paths. No hosted migration, registration, customer data, worker permission, active-run row or order transport is supplied.

1. The API runs the existing serializable stake amendment. Within the transaction that invalidates prior release approvals, the gated test collector calls a restricted function. The function must find the original row versions for both the saved stake and audit alongside the same released lease and service custody. It can append a provisional, inert fact only. The ordinary login has no direct read or write permission on custody or either receipt table. A provisional fact proves no independent approval.
2. A separate service verifies an independent AAL2 owner request. Preview and confirm both recheck the exact original SAVE, audit hash, policy hash, current strategy, session, lease, fee fingerprint, service scope, release, expiry, and revision under locks. Preview rolls back. Confirmation of the immutable preview can append one nonexecuting attestation in its own transaction. A lost COMMIT acknowledgment remains unknown. No automatic retry occurs.
3. All receipt rows retain false execution authority. Existing fences at START, claim, PREPARE and FINAL remain unchanged. This test cannot make a V2 account eligible for adjustable V3 execution. No evidence can be backfilled from a previously configured amount.

## Private owner operations

The handler chain validates a separate AAL2 request for each of SAVE, preview and confirmation. Each request uses a single scoped port. The owner signs in once on the private page and must explicitly approve the new amount before a fresh SAVE. A separate sign-in after a Wallets SAVE cannot reuse that receipt. No bearer, cookie or session proof is sent between services. The handler accepts no caller-supplied owner or service identity.

The fixture runs the middleware and transaction code in process, using simulated HTTP objects and separate disposable PostgreSQL logins. It also tests a forwarded request, external address, wrong origin, duplicate authorization header, AAL1, missing or changed session, stale service binding, and an ambiguous database response. Production builds exclude the SAVE collector. No managed listener mounts these actions. A reviewed private original-SAVE capability and restricted confirmation port are required first. Never supply an API or worker database connection to the private issuer.

## Reproduce

Use the #611 source tree 3135b23e7b6111f251f361a6fc59ba11c9f89214 plus this review patch and previously installed locked dependencies. From the repository root on macOS with sandbox-exec, local Node 24, the native esbuild 0.28.2 executable and PostgreSQL 17.12, run

```sh
/bin/sh docs/operations/flex-issuer-candidate/pg17/restricted-save.sh /absolute/path/to/node /absolute/path/to/esbuild /absolute/path/to/pg17/bin
```

The runner creates a new mode-0700 temporary directory and private Unix-only cluster. Local trust is confined to that disposable socket. Host connections are rejected, TCP listeners are disabled, credentials are synthetic, the environment is emptied and the process is sandboxed to the temporary socket. The fixture probes native IPv4 and IPv6 denial before using PostgreSQL. A setup principal creates disposable schema projections, seeds test data, drives adversarial changes, and checks retained states. It cannot substitute for the caller of either function. The fixture stops and removes only the cluster it created.

## Boundaries

The 68 checks include $20.01 and $25.03 confirmations, $20.17 simulated acknowledgement loss, concurrent confirmations, concurrent revocation while a lock is pending, same-owner session changes, old releases, wrong owners, rehashed strategy changes, immutable receipts and zero orders. The source build, service coordinates and login names are synthetic test constants. The two login sessions are exercised from one sandboxed test process. A synthetic standing-fee predecessor does not prove the deployed owner-specific fee path.

Do not apply fixture SQL to a managed database. Do not configure the gated collector on the live API. Separate production review must cover authenticated service deployment, trusted deployment identity, managed role ownership and RLS, real account policies and consent, a fresh credential-bound decision over an actual committed revision, and the unchanged issuer and worker fences. XIDs in this disposable test are not a portable identity across restore or wraparound. No trading clearance follows from this fixture.
