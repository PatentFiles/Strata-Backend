# Successive Champion release review

This is a separate issuer and database change. It requires independent review before installation. It cannot change SCOUT, Warren, execution settings, service credentials, any existing decision or the per-run authorization protocol at install time.

## Supported transition

Only an existing unrevoked Champion class policy may be replaced with the same terms on one different, previously unused release. The new service binding must be the immediate technical successor of the expired slot containing that receipt. The old slot retirement and new slot creation must have the same timestamp. The owner, connection, both verified credentials and verification times, fee source, HOLD, scope and retained diagnostic must match. No pending decision is portable between sessions or restarts.

The owner must see both release IDs and deliberately confirm the new one through the private AAL2 client. An unchanged policy may not be copied in SQL. The authenticated gate binds the old decision and new release in the preview digest. At confirmation it rechecks the locked account, credentials, policy, flatness, fee source and custody. A successful decision appends the new receipt and atomically supersedes the old policy. Durable terms preserve the document and original release and require a separate affirmative model binding. The old receipt remains immutable. Approval never issues release or run authority.

## Controlled release

1. Wait for a protected merge with a known final tree and successful checks. Review the complete change from both serving builds. Confirm the shared outage window, freeze new starts and submission, and inspect actual financial, pending funding, worker, deployment and credential status. Never use the rehearsal values for a real plan.
2. Verify the old and target digests and an atomic rollback or forward recovery plan. Rehearse the managed non-superuser role path separately. The PG17 superuser loopback case does not prove the managed operator role. Apply `champion-v2-successor.sql` only via the controlled installer, in its entirety. This replaces two pinned function bodies in one transaction. The account and lease locks prevent a claim during that transaction. Keep the external freeze beyond the transaction. All accounts must be financially clear, released and unarmed with no active requests or unsettled funding. Unrelated coherent saved preferences are left untouched. All accounts under active technical custody must also pass the stricter disabled Champion view. No account is killed, disarmed or otherwise edited by this SQL.
3. Reread the exact function identities, inventory and grants. Run the ordinary restricted worker checks, `champion-v2-worker-preflight.sql` and the additional `champion-v2-successor-preflight.sql` through the real inherited worker session. Require every result true. A legacy gate may pass general inventory but will fail the successor probe. Do not use an administrator to stand in for that session.
4. Bind the final reviewed build only after the previous technical deadline using the existing exact-predecessor `direct-review-plan.mjs renew` transaction. No intervening slot, unused-slot shortcut or credential change. Keep all submission disabled. Verify private issuer preflight and worker release pins against provider revision, Git tree and clean runtime metadata. Confirm actual serving identity, existing scope and signed flatness before any owner decision.
5. In the private owner session review the previous and new SHA, terms and time limit. A deliberate **Approve Champion pricing for this release** after the acknowledgement is required. Read back the single decision and disabled HOLD. Check whether an explicit bot selection needs owner reauthorization. Preserve separate fresh fee evidence and release authorization. Only the owner can ARM. After fresh READY, the distinct Direct approval for the run is still required before START.

On any failure, keep execution disabled. An aborted installer leaves both old functions unchanged. Reconcile a lost commit by reading catalog and receipts before retry. After a committed upgrade the legacy private service may refuse the new gate. Do not reset old approval history, delete audit rows, substitute another release or automatically resume an old worker. Use reviewed forward recovery. If the sole new binding expires before a decision, refuse a disconnected chain and investigate before further renewal.

## Isolated regression

From the API directory, use the normal PG17 disposable launcher with `STRATA_TEST_CHROME` and `STRATA_FIXTURE_ISSUER_DIGEST` for a clean checkout. Require an external order-transport fence. For each approved test mode run

```sh
node scripts/run-v13-disposable-postgres.mjs src/lib/strata/directNativeCombined.postgres.test.ts "$MODE" "$(git rev-parse HEAD)" controlled-run fee-window 5000 successor
```

The fixture models a technical replacement using distinct synthetic releases and the same account and signing pair. It checks actual expiration and linked timestamps, the default refusal with legacy SQL, an armed-worker refusal, repeat install, stricter catalog probe, owner session and consent, late rollback, replay, revocation and retention. It exits before a worker claim. Browser authentication uses synthetic keys, local JWKS and mocked password and MFA endpoints. These tests do not establish live provider identity, production custody, ARM readiness or execution.
