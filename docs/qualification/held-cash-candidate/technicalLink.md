# Stopped C52/C53 service handoff after signed renewals

This is a narrow operator upgrade for the installed `e03636fb` held gate and the
`d11830dd` private service. It handles a current cash policy with its one
immutable predecessor, multiple consumed stopped renewals, and an unused
terminal slot. There is no boot migration or scheduled action. The ordinary
first-install, one-decision rebind and expired renewal procedures are unchanged.

## Boundaries

The technical link keeps the old expiry, owner, terms, account, credential
identities, commission, policy and held position rules. The planner requires
the actual signer guards, original managed identities, signed and previously
consumed receipts, matching policy and control epochs, contiguous intervals,
and a new, distinct release and source. An abandoned request must be expired,
unclaimed, unconsumed and unlinked. Only the exact account selected by the
currently valid old slot can be considered.

The single new private table contains a SHA-256 commitment over the technical
history and active terms. Only the non-login policy writer receives column
SELECT. No grant on a signing relation is added. The held writer reconstructs
the commitment from existing protected rows. The additional comparison is
limited to a shorter, already expired historical interval. A technical link
never acts as owner consent, proof of current available cash or permission
to trade. All authenticated owner edits still require fresh, separate signed
cash evidence, the existing fee lineage and unmodified business checks.

This operator path is one-use. The precondition query also models subsequent
unused rebuilds for negative/compatibility testing. The actual upgrade requires
the prior slot to be the signed terminal. No automatic second rebuild, retry,
extension or downgrade is supported. An unchanged old class receipt after
cutover cannot be used to renew an unsigned intermediate slot on expiry.
A later ordinary renewal needs an independently eligible current policy or
a separately reviewed continuity mechanism. Do not promote if this recovery
boundary is unacceptable. Do not replace a decision to make preflight pass.

## Offline evidence

Use Node 24 from the repository root. The last two commands print only
disposable fixture SQL. Run the first query in disposable PG17, and the
second via psql with ON_ERROR_STOP, a fresh local database named
`test_isolated` and cluster named `strata_offline_708`, Unix sockets only,
in a container with networking disabled and no production configuration.

```sh
h=docs/qualification/held-cash-candidate
node --test "$h/heldGatePreflight.test.mjs" scripts/held-worker-preflight.test.mjs scripts/railway-review-launch.test.mjs
node "$h/technicalLink.cases.mjs"
node "$h/technicalLink.pg17.test.mjs"
```

The 71-case SELECT must return `71|5|{}|t`. The PG17 test compiles the
pinned successor, applies the generated precondition to synthetic records
and exercises just the changed interval expression and queue policy with
disposable roles. It rolls back schema, role and receipt changes. It does
not run the full hosted installer, authenticate exchange records or invoke
a live stake edit, run grant, worker or order. Synthetic signatures test
data shape only. Cryptographic verification of each retained observation
belongs to the original authenticated operator and must be confirmed
independently before relying on its consumption record.

## Controlled operation after independent review

1. Check the protected merge, exact clean paired images, release and
   independently derived PostgreSQL JSONB binding digest. Check actual
   scoped role, TLS, host and signing custody. Never pass secrets to this
   generator. Do not use fixture values in production.
2. Confirm stopped, released, flat state and an idle maintenance window.
   Drain the private issuer before the handoff. The generator refuses an
   active session, any pending cash operation or incompatible state. It
   takes the same per-account advisory lock as the cash queue and requires
   immediate short schema locks. The new restrictive INSERT policy checks
   the current custody row again. Do not terminate other workers to clear
   contention.
3. `technicalLinkPlan.mjs` is an offline SQL generator. Its inputs are
   `--rollback` or `--commit`, replacement SHA, source SHA-256, new UUID,
   exact UTC deadline, original UUID, old PostgreSQL binding SHA-256, same
   UTC deadline and independently reviewed target binding SHA-256. The
   release must match the separately verified provider and build identity.
   Review and rehearse the rollback form first. An independent operator
   must verify that the commit form changes only the final transaction
   terminator. No database URL or account secret is accepted.
4. Any mismatch must abort. After ambiguous commit, inspect both custody
   rows, the one exact link, unchanged expiry and installed profiles before
   any other operation. Never retry blindly or restore a retired slot.
   Pre-commit recovery is rollback. Post-commit recovery is a stopped,
   separately reviewed forward repair.
5. Only the paired private issuer uses `STRATA_DIRECT_HELD_LINK_SHA` set
   to the exact reviewed serving release. Existing release and role checks
   still apply. Verify the scoped worker preflight, independent issuer
   preflight, original records and saved terms, and zero new authority.
   A successful diagnostic or read is never clearance to start.
