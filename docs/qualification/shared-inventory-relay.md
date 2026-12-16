# Operator inventory relay for the PostgreSQL inbox

This is a transport prerequisite for the cold maintenance bridge. It has no
private key, signing function, HTTP endpoint, background loop or executable
upload command. It cannot approve a release, create a plan, disable an account,
consume evidence, or start a worker. It runs outside the Strata application.
A missing controller is a hard stop.

## Trust boundary

A protected controller independent of the app must first verify the exact
clean bridge and target, an exclusive rollout freeze through consumption,
prior deployments drained, exactly one scheduler process, and the identity
of that process boot in the named deployment and replica. It must retain
its Ed25519 private key outside Strata. Review the public fingerprint through
a separate trusted channel. The independent controller must originate the
signed inventory described in [the scheduler contract](shared-drain-operator.md)
with the original observation time. Never derive that signature from this
relay, an application log, database membership, or a fixture.

Railway's API can corroborate a deployment, instance and a labelled boot
challenge. An instance ID does not identify a process within it. An empty
deployment trigger list permits manual actions. The public API does not
supply a trusted process count or a lock against manual rollout. An app log
cannot prove who launched a particular process. Without independent evidence
covering those claims, do not issue an envelope or continue a maintenance PIN.

## One-shot interface

A reviewed, protected operator launcher can import `relayOnce` from
`artifacts/api-server/scripts/inventory-relay.mjs`. There is no launcher
with live credentials in this package. The launcher must provide the following.

- A new dedicated node-postgres client already connected as the restricted
  `strata_inventory_uploader` role, with a pinned direct host, validated CA,
  certificate hostname verification, short timeouts and no open transaction.
  The credential belongs only to the uploader. No worker, observer, operator
  or service role may be substituted. Destroy the physical client on return
  or error. Never pass a password or connection URL on a command line.
- Independently checked, non-secret pins `{scope, previous, spkiSha256, host, port}`.
  The scope includes exactly `project, environment, service, deployment,
  replica, boot, windowId, generation, bridge, bridgeTree, target, targetTree`.
  Generation is a positive decimal string from the current PIN. The previous
  deployment UUID is a required cross-check. The independent controller must
  still account for all other deployments. Bind the release pair and public
  key fingerprint to the immutable plan and trust row. Never use a field of
  the incoming document to populate expected pins.
- A base64 DER Ed25519 public key and the original compact, unique-key JSON
  document `{payload,signature}` from the authenticated independent controller.
  Keep the original bytes, including the timestamp. Do not log either input.
- A dedicated, trusted operator profile with an independently verified Railway
  CLI in the operator home under `.local/bin/railway` and authenticated read
  access to the pinned service. No production profile is opened by the tests.
  Restrict the launcher and CLI profile separately from all application
  credentials. Only a fixed metadata and filtered challenge query runs.
  Partial or denied responses, duplicate boots, conflicting instance labels,
  stale data, a source change or an enabled trigger block the insert.

Keep execution off. The client checks server-side TLS and authority and the
relay checks the signature and exact deployment. The only possible write is
one parameterized INSERT of the original document column. The cold scheduler
must still verify it independently with PostgreSQL transport selected. The
operator alone checks the committed observation and consumes it before the
original five seconds expire. An upload receipt is not a disable receipt.
On an uncertain result never retry. The separate operator must verify the
exact envelope, observation and disable receipt before deciding recovery.
A new boot, missed deadline or interrupted freeze invalidates the handoff.

## Disposable qualification

With external egress blocked, a clean environment and PostgreSQL 17 on PATH,
run from the repository root.

```sh
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs --managed-handoff-relay
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs --managed-handoff-relay-uncertain
```

These modes use an ephemeral TLS database, synthetic signatures, a mock of
the Railway CLI and signed read-only exchange fixtures. The second mode drops
the acknowledgment after the insert actually commits. Neither certifies a
production signer, boot, network latency or an eligible trading account.
