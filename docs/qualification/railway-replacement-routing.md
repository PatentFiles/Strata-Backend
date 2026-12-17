> Split-runtime integration, December 17: this optional SQL uses one global
> routing pointer and must NOT be installed or enabled alongside the separate
> Warren runtime. Champion launch/readiness now ignores this feature in WARREN
> and ROUTER roles. Use the ordinary stopped, signed-flat deployment path for
> C52/C53. A service-scoped native successor requires separate review; do not
> turn on the current global trigger for this installation.

# Optional Railway API replacement routing

This protection is limited to a coordinated replacement on the same Railway
service. It does not authorize trading, resume an account, override recovery
or modify owner choices. It applies to both engines through the API connection
pool. It does not apply to the feed proof, review service, or other services.

## Before a controlled stop

1. Keep automatic promotion off. Verify the service uses protected main,
   one replica and the repository's railway-build.mjs api, railway-launch.mjs
   check and railway-launch.mjs api commands. Require an HTTP health check
   on /api/healthz that keeps the incumbent until HTTP 200. A TCP check is
   insufficient. The provider must give the pre-deploy and runtime containers
   the same deployment ID, environment ID, service ID, verified revision,
   clean tree and build source digest.
2. Verify direct, host-validated PostgreSQL TLS to the Supabase project, port
   5432. Require the existing restricted strata_api_runtime login and an
   unmodified application_name on all @workspace/db connections. The opt-in
   launcher refuses pooler hosts, startup overrides and missing identifiers.
   The application name is a process routing label. It is neither cryptographic
   attestation nor a substitute for role protection and owner authorization.
   If provider routing, IPv6, TLS, role visibility, or HTTP cutover is
   unverified, keep automatic promotion off and do not enable the switch.
3. Run the normal protected checks. The targeted native test is
   node --test scripts/railway-replacement-guard.postgres.test.mjs with
   STRATA_OFFLINE_ORDERS_DISABLED=true and PG_BINDIR set to a disposable
   PostgreSQL 17 bin directory. It uses private Unix sockets only. Synthetic
   TLS status in the listener fixture cannot prove provider TLS.

## Once the shared service is stopped and reconciled

1. Verify zero worker ownership (even stale), live ARM requests, nonzero
   position or reserve, unresolved intents and funding operations. Confirm
   signed stopped evidence through the existing operator process. Abort on
   any disagreement. Never clear an obligation to make the check pass.
2. Apply docs/qualification/railway-replacement-routing.sql exactly once via
   the authorized migration owner. The script is transactional. It adds an
   initially empty active pointer, immutable candidate identities, a private
   aggregate view, two triggers on the existing lease and request tables,
   and one NOLOGIN writer. The runtime receives function execution only.
   Verify no account or order data changed. No prior accounts require action.
3. Enable STRATA_RAILWAY_ROUTED_CUTOVER=true for the reviewed API release
   only. Without this opt-in and without the installer, the launcher uses
   the existing read-only pre-deploy checks. Those checks are snapshots.
   Enabling without a complete installer must refuse promotion.
4. Run one protected deployment. The separate pre-deploy transaction stages
   its provider identity after readiness. Staging does not divert requests.
   The new listener returns 503 until a transaction locks the routing row,
   rejects conflicting starts, checks the stopped fleet again and commits.
   Earlier admissions take a shared row lock and win against replacement.
   Later ones check the committed route and retire on the old connection.
   The old process can still heartbeat, disarm, kill, reconcile and release.
   No lock persists across a provider call. No timer clears an obligation.
5. Verify /api/healthz, runtime revision and tree, provider branch and
   deployment identity, old container retirement and stopped signed state
   again. Confirm no order, transfer or owner approval was submitted by the
   deployment. Only the owner may subsequently initiate ARM and START.

## Failure and rollback

* Before switching, a rejected stage, failed startup check or transaction
  rollback leaves the current route effective. Superseded candidates cannot
  take it back. No account control, grant or worker lease is restored.
* If acknowledgment of commit is lost, reject readiness and let the exact
  same deployment restart. It can recognize its own current identity even
  during recovery of a retained position. A committed switch followed by
  process failure can briefly deny new starts on the previous instance.
  Recover the active instance or roll forward under a fresh deployment ID.
* Once routed, retain the routing code, installer and switch on every
  replacement, including rollback. Revert affected application changes on
  protected main under the same wrapper. Do not roll the service back to an
  untagged legacy process or remove the switch. Prior deployment identities
  cannot be reactivated. Keep automatic deployment paused. The guard does
  not cover provider-forced termination, a direct restart, an older image
  that omits these scripts, or privileged configuration changes.
* This is an interlock for worker admission. Account balance and funding
  checks are snapshots, so continue to serialize capital operations and
  releases through old-container retirement. A rejected active session
  must never be auto-restarted.
