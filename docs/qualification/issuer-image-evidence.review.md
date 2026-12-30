# Review proposal for a non-serving private issuer image

## What needs independent review

An expired owner binding makes the ordinary held editor ineligible. The stopped
technical renewal also requires an independently deployed private issuer of the
same revision. Decide explicitly whether a successful, independently observed
catalog-only deployment, as defined below, can establish **image identity only**
for that procedure. Until then, it cannot qualify any renewal. Keep the ordinary
serving preflight, its private HTTP self-check, the operator decision and the
independent stopped readback mandatory. Never convert a failed deployment into
an acceptable receipt. A GitHub approval or local test grants no account rights.

## Proposed image evidence

* The new image contains an additional catalog executable. Its application
  dependency list excludes the listener, editor, owner request handler,
  signer, worker and held writer. It imports the actual restricted configuration
  and existing role checks. It opens one verified TLS session in read-only mode,
  checks the catalog, rolls back and closes. It reads no account balances.
* Only the separate `image-check` and `image-hold` commands select the probe.
  Both verify the preflight, owner, held and catalog bytes and their common clean
  build. The ordinary launcher rejects either image-only selector. Its original
  held readiness and startup checks still apply when the selectors are absent.
* Both phases require the provider's protected main SHA for this exact project,
  environment and service, a matching explicit image pin, an absolute UTC expiry
  no more than 30 minutes ahead, held profile and all execution flags off.
  The temporary runtime waits only until that fixed deadline with no database
  session, endpoint, signing request or automatic renewal.
* The event reports evidence only. No listener was checked, no owner was checked
  and no client may use the event to authorize service, account or worker access.
  It cannot replace the signer boot, operator confirmation, independent
  inspection or any live authorization. The stage must never displace a working
  issuer. Leave the service untouched if any owner needs active access or recovery.

## Before a production trial

Require separate protected review of this procedure, the exact release and the
deployment plan. Recheck shared stoppage, absence of obligations, independent
expiry evidence, no pending control or promotion, one private replica, no
automatic restart, no ingress and the ability to restore the last verified
configuration. Require separate Railway evidence for both phases, the actual
deployment identity and private service scope. Match all four artifact hashes
against the reviewed build. Require the live image-hold process, before expiry.
A local receipt, pre-deploy result, log alone or a failed process is insufficient.
Recheck the provider's current active revision, deployment, phase and
no-pending-replacement status immediately before consuming evidence. Reject
when either provider state or the approval record is unavailable. A process
that exits or gets replaced after a read cannot be excluded by a snapshot.
Do not interpret this as continuous process ownership. No polling or
self-reported log can provide that guarantee. If continuous ownership is
required, a separately reviewed atomic fence would be necessary.
Use a separate private operator session for any real renewal. On uncertainty,
stop and inspect. Never reissue a plan. After one confirmed stopped renewal,
restore normal configuration without either image selector. Require the
unchanged check and serve commands, independent private health verification and
current account readiness. Never infer order authorization from any stage.

## Offline verification

From the reviewed dependency set, run the following in a network-denied sandbox
with orders disabled and no inherited credentials.

```sh
node --test artifacts/api-server/scripts/direct-review-image.test.mjs scripts/railway-review-launch.test.mjs artifacts/api-server/scripts/direct-review-held-preflight.test.mjs
```

The image fixture substitutes a PostgreSQL client, role result and synthetic
provider identities. It cannot establish actual provider custody or deployment.
