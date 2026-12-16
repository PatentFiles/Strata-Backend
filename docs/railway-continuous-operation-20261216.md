# Railway release continuity and always-on worker scheduling

## Failure and replacement

The failed deployment of main `5f141c39` was stopped by the Railway service's
custom build command, which required an older literal Git commit. The service
source and inline/base64 pre-deploy command also retained deployment-specific
pins. Those are deployment configuration defects, not an exchange failure.

Use these repository-owned commands for the API service:

- Build: `node scripts/railway-build.mjs api`
- Pre-deploy: `node scripts/railway-launch.mjs check`
- Start: `node scripts/railway-launch.mjs api`

The source follows protected main without `source.commitSha`. Build provenance
is taken from the checkout Railway actually supplied. Where Railway omits .git,
the build obtains that commit's index and compares it to the existing source;
it never substitutes another commit's source or contains a commit allowlist.

Existing enabled features use explicit boolean switches. `railway-launch.mjs`
creates their legacy release-identity fields from the verified running image.
Those compatibility fields are not manually configured allowlists. Missing or
false feature switches do not enable features. This does not create owner
consent, change risk policies, write account state, start a bot or grant an
order permission. Old fixed SHA variables should be removed from Railway.

Pre-deploy checks TLS and the existing restricted database role/privilege
proofs using read-only statements. There is no maintenance window, all-account
freeze, owner-maintenance confirmation or fixed-commit gate. Operationally,
verify users are stopped before a requested software replacement; do not
silently restart an owner who pressed STOP or KILL.

One replica, application sleeping disabled, and ALWAYS process restart support
continuous hosting. A process restart is not permission to restart trading or
resubmit an uncertain order. Normal lease recovery and explicit owner controls
still apply. Automatic deployment during a live collection window is not a
zero-interruption promise; ship fixes after the users stop their bots.

## Scheduler behavior

Ordinary signed-read outages, rate limiting, stale quotes and the bounded
settlement-visibility pending result abort only the affected tick. The
serialized scheduler continues and uses fresh evidence on its next poll.
The previous settlement and Warren refusal fixes are included in main.

A separate reproducible bug was found: a throwing diagnostic sink could
terminate the scheduled loop while reporting a recoverable error. Reporting
is now contained in both independent runtime constructors. The original
error still drives all safety decisions. STOP, KILL, loss of lease and
unresolved exchange-history failure remain fail-closed.

## Verification

The actual scheduler is exercised through 34,561 serialized cycles spanning
24 virtual hours for each engine, with repeated recoverable errors and no
order transport. Additional cases prove reporter failure cannot stop the loop
and STOP/KILL/lease/unknown-history rules still stop unsafe execution. These
are accelerated scheduling tests, not a claim of 24 hours of live performance.
Existing ledger, uncertainty, isolation, typecheck, build and CI gates remain.

Rollback uses the previous verified image and its complete previous configuration.
No database migration or financial-history change is part of this patch.
Private issuer consent/custody records remain immutable historical authority;
this patch does not rewrite or falsely reissue those owner decisions.

## Existing C52/C53 financial terms across software releases

The original class-policy approval and successfully started owner-run claim
remain immutable. A new authenticated ARM/START may reuse those unchanged
financial terms, provided the original policy, both credential incarnations,
fee evidence, stake, account, provider and unrevoked authority all still match.
The current request/epoch and fenced lease, not the old run, supply current
execution identity. Missing or tampered original claims, financial changes,
revocation, STOP/KILL and missing current START continue to refuse.

This removes a software-release-only blocker without issuing fresh owner
consent, rewriting a policy or extending technical/private-issuer custody.
The private review service is not required for this routine saved-policy restart.
The native restricted-role regression exercises both accepted continuity and
its financial/identity/lifecycle denials. No production database writes occur.

## Saved C52/C53 terms are not software-release permissions

The saved class policy keeps its original approval ID, policy hash, fee source,
stake, credential incarnations and revocation status. A new authenticated
owner START has its own current epoch and worker lease. It can use unchanged
saved terms after a software update without repeating the historical private
issuer approval. The old immutable START claim and class review must exist;
missing, tampered, revoked or changed terms still cannot authorize execution.
No grant, consent, policy or historical financial row is rewritten.

Native read-only-runtime tests cover both the saved approval path and refusal
of foreign scope, STOP/KILL, changed stake/fee/policy, revoked credentials,
missing or tampered original claims, stale leases and absent current START.
The current execution ceiling still must match the saved 52/53-cent terms.
