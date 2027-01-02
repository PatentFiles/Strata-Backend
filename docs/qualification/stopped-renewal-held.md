# One-use technical renewal with the held schema installed

This maintenance mode replaces the Champion API temporarily. It has no
owner, trading or recovery endpoints. It does not change the database
profile, perform a renewal on boot, or approve new economic terms.

## Before switching

* Verify the reviewed main release and the independently built private
  issuer at that same revision. Compare the private issuer's source digest
  to its own manifest. Do not substitute the API bundle digest.
* Follow [the enrollment checks](stopped-signer.md). Verify the two existing
  evidence migrations and restricted login in place. Exclude concurrent
  starts and promotions. Verify the target is released and the fleet
  stopped and signed flat. Keep unrelated terminal kills in place under
  the [terminal peer checks](stopped-signer.md#terminal-peer-checks).
  Do not replace the serving API if any account needs recovery.
* Use the existing Champion service only, in one coordinated maintenance
  window. Confirm one replica, no automatic restart, no routed handoff and
  no serialized session profile. If these prerequisites do not hold, stop.
  Do not remove an existing deployment guard to make this entry eligible.
* Preserve the installed held profile and its prerequisites. Use the reviewed
  API build, unchanged pre-deploy command `node scripts/railway-launch.mjs check`
  and existing authenticated database route. All three execution flags must
  be explicitly false. Set `STRATA_OFFLINE_ORDERS_DISABLED=true` and the
  one-use `STRATA_STOPPED_SIGNER_SHA` to the exact approved revision for this
  mode only. Do not assign a held hash manually.

## During the window

Use `node scripts/railway-launch.mjs stopped-renewal` as the maintenance start
command. It repeats read-only readiness immediately before startup. The held
schema is checked without starting the held queue. GET /api/healthz returns
200 only after the restricted session subscribes and records its unique
deployment boot. Health is not proof of a completed renewal. Verify the
deployment and public key independently.

Follow [the existing private operator procedure](stopped-signer.md#review-and-confirm)
once. Review the exact plan before confirming it. Keep the 20-second preparation
and five-second redemption limits. No automatic retry. A lost acknowledgement
requires the documented independent inspection. The process exits after one
attempt or expiry. A successful observation alone is insufficient.

## Restore

Require independent CONFIRMED_STOPPED readback for a successful renewal.
On failure or uncertainty, preserve the evidence and reconcile before
any further attempt. Restore the normal API at the same approved revision
with the one-use signer opt-in removed and execution still disabled. Repeat
ordinary preflight before restoration. Check held-reader readiness, the
new custody binding and the matching private issuer's own readiness. Never
reuse a previous boot or transfer an approval to different terms.
