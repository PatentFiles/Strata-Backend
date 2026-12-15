# Shared drain scheduler prerequisites

This integration is disabled by default. It does not provision its own trust, observer login, provider inventory or production authority. Use it only with the [managed release procedure](shared-managed-release.md).

## Production operator checks

1. Independently verify the exact provider deployments, clean build revisions and Git trees for the two distinct main commits. Freeze rollout and remove all order-capable replicas after controlled shutdown and reconciliation. Verify there is precisely one API scheduler process on one replica and no previous or pending deployment can resume. A process log or database connection count alone cannot establish this.
2. Establish an independent deployment controller with a protected Ed25519 private key, provider inventory access and private atomic delivery to the actual process. The controller must attest the scheduler's process boot as well as its deployment. Review the public key fingerprint out of band. For the exact immutable drain plan, the controlled operator records one `private.strata_drain_trust_v1` row with the same window UUID, bridge SHA, target SHA, bridge tree and target tree, followed by the verified project, environment and service UUIDs and the lowercase SHA-256 of DER SPKI. The controller and observer cannot modify these pins. The signing key stays outside Strata.
3. Arrange the service-only observer credential using the controlled secret channel. Authenticate directly as `strata_maintenance_observer` with NOINHERIT and no privileged memberships. The installer leaves it NOLOGIN. Use a separate sealed `STRATA_SHARED_OBSERVER_DATABASE_URL` with the exact observer username, password, matching database host and port, path `/postgres` and only `sslmode=verify-full`. Use verified TLS for both direct sessions, a checked database CA and a restricted worker with the existing runtime permissions. No admin proxy, bearer token, pooler substitution or fallback to the worker credential is supported. Never log the URL. The observer is a trusted evidence writer. PostgreSQL checks its scope, locks and expiry. The application verifies signed inventory and signed exchange evidence.
4. On the cold bridge only, set `STRATA_SHARED_DRAIN_ENABLED=true`, pin base64 DER SPKI in `STRATA_SHARED_INVENTORY_PUBLIC_KEY` and use the exact PIN build settings, target tree and three explicit false execution switches in the managed release procedure. New ARM and START admissions are blocked before any worker opens. The existing health and STOP paths remain available. Ordinary monitoring and withdrawal startup are skipped. A clean new process is required to leave this mode. Never enable execution at closure.

## Signed inventory interface

The scheduler emits a nonsecret, random UUID named `boot` with `awaiting_signed_inventory`. Independently confirm the process and provider identity before using it. A new process invalidates an old boot. Once the operator opens PIN, take the real window UUID and positive decimal generation string from the database.

Sign UTF-8 bytes of the exact `canonical(payload)` used by `lib/v13-production/types.ts`. Use the following fields and no extras.

- `version` equals `STRATA_DRAIN_INVENTORY_V1`. Use a new lowercase UUID `id`, current integer UTC epoch milliseconds `observedAtMs` and the verified `boot`.
- `bridge`, `bridgeTree`, `target`, `targetTree`, `windowId` and `generation` must match the operator plan and the open phase.
- `project`, `environment`, `service`, `deployment` and `replica` are the independently verified lowercase provider UUIDs. `activeReplicas` contains only that replica. Require `processes` equal to 1 and both `previousReplicasDrained` and `deploymentFrozen` true.

Atomically deliver a single JSON document containing `payload` and its base64 Ed25519 `signature` to `/run/strata/shared-drain-inventory.json`. The file must be regular, single-link, at most 4096 bytes and protected against group or other writes. Protect its parent and make the mount read-only to the scheduler. The controller must keep the deployment frozen through the handoff. No private delivery facility or live provider signature has been demonstrated here.

The scheduler polls every 150 ms with one operation at a time. Keep the file stable through the transaction. Each signed UUID gets at most one collection attempt per process. At most 32 distinct signed requests are admitted per boot. The first success or ambiguous commit halts collection. Read back the exact observation before any recovery. Only the separate controlled operator can consume its ID, with the original five-second deadline including signed reads, file delivery and both database checks. If delivery or receipt consumption cannot fit, remain stopped. Never extend the deadline or trust a local fixture result as a provider receipt.

## Focused qualification

Run `node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs --managed-scheduler` inside an external network-denied sandbox with loopback permitted. It creates a disposable PG17 cluster, ephemeral TLS certificate, synthetic inventory and synthetic signing credentials. The test uses the same startup function, timer, dual-engine session, quota and evidence checks. It redirects only the protected input pathname and replaces fetch with a signed GET verifier. No external transport, operator disable, real approval or production health check occurs.
