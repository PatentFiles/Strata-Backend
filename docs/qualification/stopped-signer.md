# One stopped, account-scoped renewal using the existing signer

This operator path runs on the current Champion API service and the authenticated
managed PostgreSQL channel. It has no public endpoint. It does not require SSH
or a second copy of an application, exchange or administrator credential.
The previous delivery-only service stays disabled. The Wallets diagnostic
remains read-only and cannot trigger renewal.

## Enroll a stopped release

1. Verify the approved commit on main, the independently deployed owner issuer
   revision and source digest, the held policy, released target lease and
   empty reservations. Verify all other leases are released or meet the
   [terminal peer checks](#terminal-peer-checks). Keep all three execution
   flags false. Run the rollback fixture
   on disposable PG17 and check the results before applying
   `stopped-signer.review.sql` and then `stopped-prepare.review.sql` as separate managed migrations. Skip an already installed migration only after confirming its tables, roles, policies and triggers. These migrations install
   only the evidence channel. It requires the existing, authorized API login
   and grants only the listed columns. No role creation, new Vault access,
   custody writes, stake edits or changes to workers are included.
2. On Strata-Backend only, enable `STRATA_STOPPED_SIGNER_SHA` for the exact
   approved SHA using an orders-off deployment. Only the one-use signer opens a dedicated direct TLS connection with the existing project login and CA. The normal API pool stays unchanged. The direct client is destroyed on success or failure. Check the new deployment ID,
   service, repository, SHA and serving process independently on Railway.
   Compare its public key digest with SHA-256 of the DER public key in
   `private.stopped_signer_boot_v1` under the managed operator login. Never
   accept a key from an owner request, notification, unattended log or database
   record alone. Never publish an operator record. The session label limits
   visibility and the empty notification only wakes the waiting process.
   The authenticated database role and the separately verified release and
   deployment identify the source. There is one signing attempt per boot.
   It closes after 30 minutes or on failure.

## Terminal peer checks

This is idle maintenance only. A killed lease must belong to another
owner, match its account and retain its release time, positive fence, kill
flag and cleared ARM request. Keep the target released and unarmed. Verify
the complete account and lease roster independently before preview, including
any accounts that have never acquired a lease. Stop on an unexplained absence,
an active worker, an account needing recovery, or a concurrent start.
Never change a peer to make this check pass.

The signer checks the held installer’s idle criteria, disabled execution,
account kill switches and transfers when a terminal peer is present. The
technical plan binds every lease and every other account to its row version.
A changed roster invalidates the reviewed scope even if values are restored.
The operator checks it under the original transaction locks and again after
deferred constraints. NOWAIT refuses contention at acquisition. These locks
can still block later writers, so exclude concurrent use throughout.

Use a fresh preview after upgrading the operator. Do not reuse a previous
confirmation. The existing claim is single-use even if the locked check
then refuses. Follow the independent inspection procedure on ambiguity.
Historical readback still checks the original target and receipt.

In a clean, isolated PG17 test checkout run `stopped-handoff.fixture.sh`
with the checkout, PG17 bin directory, Node 24 binary and one case per fresh
cluster. Use `terminalPeer`, `peerRace`, `peerDelete`, `peerTrigger`, `ok`
and `negative`. No provider or production credentials are needed.

## Review and confirm

Use `stopped-signer-operator.mjs` on a private operator host from the reviewed
checkout. The managed connection must honor explicit transaction boundaries.
Obtain `account`, expired custody ID `old`, UTC expiry `expired` and
`previous` (SHA-256 of the PostgreSQL JSONB text for that binding) from the
single eligible predecessor. Choose a new UUID `next` and review a bounded UTC
expiry `until`. Use ISO timestamps with milliseconds. Pin the authenticated
boot's `revision`, `deployment` and `spki` against `backendRevision`,
`backendDeployment`, `publicDigest`, `issuerDeployment`, `issuerRevision`
and the private build digest `source` and `issuerSource`.

* Execute only `previewSql(p)` first. Require one row. Compare scope, build,
  policy, current amount, stake revision, epoch and expiry. Require a specific
  technical decision on this exact plan. A PR review grants no such decision.
  Preserve the reviewed inputs, `plan`, `scope` and explicit
  `RENEW STOPPED <plan>` confirmation in the private operator workspace.
* Precompute `prepareSql(p)` and `timedIssueSql(p)` from
  `stopped-prepare-operator.mjs`. Prepare the original signature verification,
  journal and redemption code before issuing either batch. Submit the preparation
  once. It rechecks the approved inventory and asks for a bounded, account-only
  history read. There is no signing key lookup, exchange sample or trading
  approval during this step. Require one READY receipt for the same plan, scope,
  deployment and revision. Both timestamps must be ordered and within 20 seconds.
  A lost reply permits only `prepareReadbackSql(p)`. Stop on ambiguity.
* Immediately submit the timed batch once for this same verified preparation.
  It rechecks the live inventory, inserts the challenge, commits and waits for
  one observation. This starts a new five-second window at the database clock.
  All exchange reads, the final locked history comparison, signature validation
  and stopped-account change must finish in that window. Never accept a
  preparation receipt as exchange evidence or try to reuse the preparation.
  If acknowledgement is lost use `timedIssueReadbackSql(p)` for inspection only.
  Require a single matching observation. In the same automated attempt pass
  it to `redemption(p, observation)`. That helper verifies the Ed25519
  signature and binds it to the precise request. Save the unique claimant
  and inspection query to the operator journal before submitting `write`
  once. The managed channel must commit the claim separately before applying
  the locked transaction. The five-second window starts in PostgreSQL and
  covers the entire attempt including the original binder and final check.
  Do not retry after any loss of acknowledgement or ambiguous result.
* Execute `inspect` on an independent authenticated session. Require exactly
  one record and `confirmReadback(p, row, claimant)` returning
  `CONFIRMED_STOPPED`. On any failure leave the account stopped and review
  the existing immutable request, signed observation, claim and final receipt.
  Remove the opt-in setting after the attempt. Never resubmit the same plan.

The sole successful account correction disables execution and sets the kill
switch while preserving the worker, policy, owner decision and saved amount.
Follow the paired held-cash installation and independent worker checks for this
same build before the authenticated private owner edit. Confirm fee terms,
release qualification and owner approval separately. No technical receipt is
permission to trade.
