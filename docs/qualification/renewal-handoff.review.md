# Private stopped renewal handoff for review

The connection adapter has no listener or automatic activation. It neither
provisions credentials nor issues permissions. The offline compiler emits separate operator and collector modules.
The ordinary application and approval service do not import them. No account can trade from a handoff, challenge or consumed receipt.

## Proposed path

* Existing restricted server only, separate from the operator and the private
  approval service. The private approval service must never receive a worker DSN,
  Vault access or an operator DSN. The restricted server already authorized for the
  signed proof must authenticate as itself to the same database. Use one ephemeral
  Ed25519 key generated and retained in that server process for a single attempt.
  Independently verify that process and public SPKI with the deployment operator
  before approval. Do not infer trust from a caller's key, HTTP header, database
  row, ambient runtime login or a log message. The human-selected, exact technical
  renewal digest and correct account scope are separate from exchange evidence.
  No owner decision is created or modified.
* Version 2 requires three separately authenticated direct connections to the
  same primary. The trusted host retains its existing proof and quota session.
  A dedicated delivery session can read only its five-second challenge and
  insert only a matching observation. The managed operator alone redeems it.
  Never share the existing application login with the delivery session.
  The proof host gains no inbox permissions. Both names and role OIDs, the
  verified host, exact build, key and scope bind the approval digest. Old plans
  are incompatible. No execution or approval-service roles gain privileges.
* After protected review, the managed installer can reserve the disabled
  transport identity with renewal-delivery-role.review.sql on an empty inbox.
  Validate the role profile and journal the OID. Existing roles, changed RLS,
  extra grants and unexpected membership cause a rollback. The role is created
  with NOLOGIN, a null password and connection limit one. Only the disposable
  fixture permits a local test login. The production custodian must separately
  configure sealed delivery credentials for the proof host and validate actual
  direct TLS sessions before activation. Never supply credentials in a plan,
  logs, Git or the approval service. Leave the role disabled on any failure.
  Keep all handoff records, including after a lost reply. The bundled profile
  is SELECT-only and rechecks the role when issuing, publishing and consuming.
* The host passes the delivery connection first and proof connection second to
  restrictedHandoff().observe(delivery,proof,pin,approvedPlan), using the same
  handoff instance whose public key was verified out of band. Pin fields login
  and loginOid identify delivery. proofLogin and proofOid identify the already
  approved signed reader. The operator uses its own third connection. It never
  receives a provider credential or a connection for either host identity.
* Separate direct authenticated managed operator only. Match backend and issuer
  Git revision, tree, provider, private bundle and source digests to independently
  checked build records. The candidate has no fixed past production release pin.
  Bind the operator's preview digest to these expected pins including the protected
  observer SPKI and its exact executable bytes. The GUC is a scope comparison,
  never evidence of an approver's identity. The operator must independently
  authorize the exact digest through a controlled channel. Only after that step
  issue a new server-generated nonce and signal that challenge to the prestarted
  restricted process. The operator uses its own existing managed login throughout.
* Production server code calls inspectOwnerSignedExchangeReleaseProof on that
  restricted session with captureMaintenanceFlat. The fixture substitutes the
  generated credential material and exchange reader in the disposable test build
  only. All original eligibility, cash precision, matching full history, stable
  final scope, one event, and signed read outcomes must pass. Unsupported or
  missing data stops the flow. The observer publishes only a bound signed proof,
  never raw balances or an exchange response in application logs.
* The operator checks scope again and burns the exact request claim, including
  on later rollback. It then verifies the signature and identity again under
  locks, verifies the current history commitment, applies only the exact stopped
  correction and runs the full existing renewal SQL inside that same transaction
  as the unique consumed record. The last statement before COMMIT checks the
  original five-second database clock. No lock spans the provider read. A
  response loss requires authoritative readback of the exact linked old/new
  slots, original nonce, scope digest, receipt and account projection. Never
  auto-retry. A missing readback is unresolved, not proof of rollback.
* A successful technical renewal leaves execution disabled and the account kill
  switch set with the released, non-killed lease intact. No automatic re-enable.
  A later ordinary authenticated owner action is required. In particular, a
  saved-stake handler requiring both flags false cannot run in this held state.
  Reconcile that precondition through a separately reviewed owner path before
  any rollout that requires SAVE. No ARM or START clearance follows from this test.

## Reproduce the checks

Use the exact clean review checkout with locked dependencies, Node 24,
PostgreSQL 17 and a Mac with sandbox-exec. The compiler reads the clean
Git commit and tree, compares both manifests, checks the owner bundle bytes
and binds the operator to the observer bundle and the existing plan files.
It does not deploy either role. Do not reuse the generated pair on a different
commit, even when the file contents match.

Use a private temporary directory and deny external IP traffic. Clear ambient
credentials. Set NODE_ENV=test, STRATA_OFFLINE_ORDERS_DISABLED=true and
LIVE_EXECUTION_ENABLED, V13_PRODUCTION_EXECUTION_ENABLED and
FORWARD_TEST_PRODUCTION_WORKER_ENABLED to false. In a clean build directory
run these commands from the repository root.

    (cd artifacts/api-server && node build.mjs && node scripts/build-direct-review.mjs --private-owner)
    node docs/qualification/build-renewal-pair.mjs
    node docs/qualification/renewal-pair.test.mjs
    bash docs/qualification/renewal-quota.sh /absolute/node /absolute/pg17/bin
    bash docs/qualification/renew-reconcile.sh /absolute/node /absolute/pg17/bin
    bash docs/qualification/renewal-integration.sh /absolute/node /absolute/pg17/bin
    bash docs/qualification/renewal-delivery-integration.sh /absolute/node /absolute/pg17/bin

The quota fixture uses synthetic signing material and a local response
transport. It checks the original balance and member budget reservations on
the same PostgreSQL session as the observer. Only those two importers
receive the scoped query adapter. All other ambient pool use fails.
The PG reconciliation fixture substitutes the exchange read and tests the
binding, claim, scope, rollback, single consumption and acknowledgement loss
against a disposable database. The integration fixture joins the two tests,
including the signed GET path with synthetic key material and mock responses,
then checks the committed result from a separate session. It records both
monotonic process elapsed time and the database clock.
A passing fixture proves neither real account
coverage nor end-to-end production timing.

Before activation, verify both host sessions under direct TLS with hostname
checks, signed-reader quota access and delivery isolation. Verify the independent
operator session, the exact scoped plan approval, and the authenticated
delivery of the one-use observer public key. The existing Wallets diagnostic
has no challenge binding. It cannot substitute for this observation. The
database inbox and runtime grants require separate review and are never
installed by these build commands. Do not use the disposable flag, a test
identity or a human-supplied account result as live evidence.

## Direct connection adapter

The existing proof host calls `connectRestrictedHandoff(proof, scope)` inside
the restricted process. The first argument is its own independently authenticated
proof and quota client. The second is a server-verified release descriptor with
no key, nonce, credential or plan. Verify the actual Railway project, service,
deployment and commit independently. The configured host ID is a comparison,
not a self-issued identity. Do not point this at Direct Review or the trading worker.

The host must be explicitly enabled with `STRATA_RENEWAL_RESTRICTED_HOST_ENABLED`,
the reviewed `STRATA_RENEWAL_RESTRICTED_HOST_ID`, and its approved database CA.
Its custodian must first register a dedicated sealed service credential under
`STRATA_RENEWAL_DELIVERY_PASSWORD`. This is a separate operation. Never use
a project-wide variable, a worker login, an operator login or a credential
printed in SQL. The adapter verifies the production origin, pins, proof
session, delivery OID and role profile before trying a new direct session.
It checks the TLS peer before asking for the password. It has no connection
pool or credential fallback. A connection error is reported as a fixed
category only. The host always closes the delivery session after observation
or refusal. Call `close()` on cancellation or expiry before observation.
The host retains responsibility for closing its own proof connection.

The separate managed operator runs `previewConnectedHandoff(client, proposal, pin)`
on an already authenticated, idle managed session. Preview rolls back and
does not set a decision. Verify the ephemeral public key independently. The
approved process still has to request the exact challenge, journal the nonce,
verify the resulting observation and read back the commit on an independent
connection. No deadlines change. The handoff cannot start itself.

Run `bash docs/qualification/renewal-connection.sh /absolute/node /absolute/pg17/bin`
on macOS with the locked dependencies. This checks actual SCRAM and TLS using
a newly generated test identity, a private local database and loopback port
48836 only. It must fail if the port is occupied. The Unix-only integration
test checks both host and operator roles against the complete scoped schema.
The separate tests do not attest production credentials or enable a service.

## Coordinating one managed attempt

The restricted bundle exports `prepareRenewalProofHost`. The managed bundle separately exports `prepareStoppedRenewal`, `openRenewalJournal` and `readBackStoppedRenewal`. The build and verifier cannot activate them. Keep the existing proof process and an independent operator process on their original hosts. Validate the package, source, deployment, direct TLS sessions and the delivery profile before use.

1. On the controlled operator host, open an existing dedicated, owner-only directory on durable storage with `openRenewalJournal`. The journal writes a reservation and a separate challenge reference with exclusive creation and synchronous file and directory flushes. Keep both files private. No journal entry is an approval.
2. On the authenticated proof host, prepare the one-use observer. Independently verify its public key and pins. On the managed side preview the exact plan. Keep the verified proof key, account and release paired with that plan. Cancel and close the observer if approval is missing or expires.
3. After the exact technical digest has been approved through the managed channel, bind both authenticated operator sessions to that digest and account. Start the observer with the verified key and digest. Call the prepared operator's `run` once with the separate readback session, reviewed digest and journal. The original deadlines still apply.
4. Require `CONFIRMED_STOPPED` from the independent reader. A lost response permits readback only. Recover the reference with `journal.recover` and pass it to `readBackStoppedRenewal` on a separate authenticated connection. Missing or damaged records require investigation. Do not retry an ambiguous attempt.

The owner edit, exact fee acceptance, release approval and ARM remain separate. No step grants trading authority.

## Private terminal entry

The two reviewed launchers use a provider SSH session with host checking
and no PTY. No HTTP listener or secret exchange is involved. Neither end
accepts an account, SQL, proof, signature, role choice or nonce over SSH.
The operator verifies the deployment against Railway before opening the
channel. Never trust an instance identifier from a request or a log.

Build the private owner artifact and renewal pair from the same clean main
checkout. Compare the revision, tree, owner source, both bundle digests,
manifest digest and deployed service IDs with independently reviewed release
records. The manifest now also binds the launcher files. Use the same
artifacts on both hosts. Source-only builds and fixture mode are ineligible.

* On the isolated restricted service use `node docs/qualification/renewal-observe.mjs park REVISION MANIFEST_SHA256`.
  This holds the container available for provider SSH without opening
  a database connection. The signed reader must be independently authorized
  on that service. Commission its own `STRATA_RENEWAL_PROOF_LOGIN`,
  `STRATA_RENEWAL_PROOF_OID` and sealed `STRATA_RENEWAL_PROOF_PASSWORD`.
  The separate inbox uses `STRATA_RENEWAL_DELIVERY_OID` and the sealed
  delivery value. Use the approved database CA, member read budget and
  database-owned binding mode (`STRATA_PUBLIC_SELF_SERVICE_ENABLED=true`).
  This process serves no public requests. Only enable the restricted host
  following verification. Never copy the worker DSN or an operator credential.
* On the managed terminal use a registered Railway SSH identity and an
  independently verified known-host entry. Provide the dedicated PostgreSQL
  operator passfile via `PGPASSFILE` on this machine only. The passfile,
  public database CA file and local review descriptor must be owner-only
  regular files (0600) with absolute canonical paths. Keep the existing
  journal directory owner-only (0700) on durable storage. Both machines
  require production mode, all three execution flags set to false and
  `STRATA_OFFLINE_ORDERS_DISABLED=true`.
* The local JSON descriptor contains `account`, `revision`, `manifest`
  (SHA-256 of release.json), `instance` (the Railway service instance ID,
  distinct from service ID), `deployment` (the immutable deployment ID),
  `proofLogin`, numeric `proofOid` and `loginOid` (delivery), `ca` and
  `journal` paths and a reviewed `until` timestamp in ISO UTC with milliseconds.
  No URL, secret or approval belongs in that file. Run
  `node docs/qualification/renewal-manage.mjs renew /absolute/descriptor.json`.
  Match the account, expiry, release and ephemeral key on the authenticated
  terminal before approving the exact digest. An observer acknowledges only
  after checking its two sessions and the empty scoped inbox. The five-second
  budget stays intact. A stale approval cannot create a replacement challenge.
* A private .scope record preserves the plan and public pin for independent
  recovery along with the journal's reservation and challenge records.
  After an uncertain commit use only
  `node docs/qualification/renewal-manage.mjs readback /absolute/descriptor.json DIGEST`.
  It does not start an observer or issue a challenge. Missing records or an
  unconfirmed readback require investigation. Do not retry the renewal.
* After CONFIRMED_STOPPED, follow the existing stopped installation procedure
  in held-cash-candidate/README.md on the same release. Renewal preserves
  the recorded stake. The original fixed preset may transition through the
  owner editor. Later cash renewals require an exact active receipt, amount,
  policy history, account, custody, fee binding and saved revision. A change
  of stake never follows from technical renewal alone.
