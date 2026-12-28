# Current Strata source and verification guide

Reviewed against backend main `9e6ed0a108f5fc169d81d2573827b5a979cd61ba`
on December 28, 2026. This is a source map, not evidence of a deployed build,
active strategy, account state or permission to trade. Start with
[AGENTS.md](../AGENTS.md) for current product and release constraints.

## Verified execution layers

- The original browser paper dashboard is in
  [`artifacts/btc-paper-dashboard`](../artifacts/btc-paper-dashboard).
  The active external Strata frontend is maintained separately in
  [PatentFiles/TradingApp](https://github.com/PatentFiles/TradingApp). A frontend build
  or backend merge does not prove either published deployment is current.
- The server paper producer is
  [`forwardTestWorker.ts`](../artifacts/api-server/src/lib/forwardTestWorker.ts).
  Paper results, optional research, and shadow observations are not signed
  exchange fills or realized live returns.
- The legacy, bounded development micro-live harness is
  [`microLive.ts`](../artifacts/api-server/src/lib/microLive.ts).
  Its development-only guard is not a description of the separate production
  execution path and must not be relaxed to enable production.
- Current Strata authentication is implemented in
  [`supabaseAuth.ts`](../artifacts/api-server/src/lib/strata/supabaseAuth.ts).
  Legacy Clerk routes elsewhere in this repository do not define the current
  owner authentication or authorization contract.
- The [router](../artifacts/api-server/src/lib/strata/executionRouterSurface.ts)
  forwards authenticated owner requests according to the DB-owned bot selection.
  It does not schedule trading. [Session composition](../artifacts/api-server/src/lib/strata/sharedPersonalTradingControls.ts)
  and [runtime routing](../artifacts/api-server/src/lib/strata/botRuntimeRouting.ts)
  keep Champion and Warren independently configured, with shared owner-account
  custody and cash conservation.
- **Champion C52/C53** uses [V1.3 parameters and classification](../lib/v13-strategy/src),
  the [Champion supervisor](../artifacts/api-server/src/lib/strata/personalExecutionSupervisor.ts)
  and [production modules](../artifacts/api-server/src/lib/v13-production).
- The [frozen Warren V1 implementation](../artifacts/api-server/src/lib/warren-runtime/v1)
  remains available for isolation tests and existing session controls. The owner
  router refuses new legacy Warren starts with `warren_strike_upgrade_required`.
  It does not automatically select a substitute.
- **STRIKE V4** has a gated [owner session](../artifacts/api-server/src/lib/strike/v4/ownerSession.ts)
  on the Warren or combined runtime. The [production host](../artifacts/api-server/src/lib/strike/v4/productionHost.ts)
  supplies observations to the [worker](../artifacts/api-server/src/lib/strike/v4/worker.ts).
  A selected account, enabled runtime and owner authorization are required.
  Startup recovery reads already-owned sessions. The V5 data-only selection
  uses a separate session. Source availability does not establish activation.

For Champion, follow `strata/personalExecutionSupervisor.ts` through
`strata/accountProductionSession.ts` to `v13-production/worker.ts`.
Follow `directEntrySource.ts` for observations, `executor.ts` for locked
preparation and dispatch, and `strata/personalExchangeRead.ts` plus
`v13-production/ledger.ts` for signed reconciliation. A scheduled worker
has no implied cycle count. A dispatch return, an acknowledged order,
a recorded fill and a settlement are four distinct facts. For STRIKE use
the V4 modules above and the [source audit](strike-v4-audit.md).

## Current process and data boundaries

The [API entrypoint](../artifacts/api-server/src/index.ts) activates the paper-free
runtime. The separate [paper entrypoint](../artifacts/api-server/src/paperWorkerMain.ts)
runs research with a restricted role; owner live evaluation uses its
own producer and execution lifecycle. Shared pure strategy calculations do not make
paper decisions live orders. Read [the November 25 remediation](operations/audit-remediation-20261125.md)
and source entrypoints before changing these relationships.

Dashboard ARM prepares the authenticated owner's account, while START remains an
explicit operation. Wallets is one-time setup and intentional money management, not
a second restart wizard. STOP/KILL increments the control fence and cancels pending
ARM preparation. An unresolved exchange outcome or financial hold is not cleared
by a cache refresh, a source merge, or an expired local worker heartbeat.

## Safety and release references

- [Historical continuous owner-grant review](reviews/continuous-grant-20261027.md):
  standing consent, short technical renewal and revocation. Its release
  procedure is historical, not current configuration guidance.
- [Owner renewal history](commissioned-never-posted-release-renewal.md) and
  [`reconciledReleaseRenewalHistory.ts`](../artifacts/api-server/src/lib/strata/reconciledReleaseRenewalHistory.ts):
  never-posted and reconciled historical activity are distinct proofs.
- [Book-priced entry evidence](live-entry-book-evidence.md),
  [cash bounds](live-entry-cash-bound.md), and
  [selected-depth fee proof](selected-depth-entry-fee-proof.md).
- [Fractional protective exits](fractional-protective-exit.md),
  [actual protected dispatch review](reviews/protective-actual-authority-dispatch-20261103.md),
  and [provider freshness review](reviews/protective-provider-freshness-20261103.md).
- [BOTH-prefetch qualification](reviews/both-prefetch-qualification-20261103.md):
  public read overlap is not authority, cached order-book permission, or a
  freshness extension.

Release from tested protected main using the repository
[build](../scripts/railway-build.mjs) and [launch](../scripts/railway-launch.mjs)
entrypoints. They derive compatibility identities from the actual image.
Verify each service's build, stopped/reconciled state and applicable candidate
checks independently. Do not force revision alignment, maintain manual SHA
allowlists, request cross-owner deployment approvals or copy financial consent.
Build provenance alone cannot activate a feature, authorize an order or resolve
exposure.

## Local checks

Use Node 24, pnpm 9.15.9 and installed workspace dependencies from the backend
root. For database tests use only disposable PostgreSQL tools on PATH.

```sh
pnpm run typecheck
pnpm --filter @workspace/api-server run test:offline-regression-gaps
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/strata/championAcknowledgedSnapshotRetry.test.ts
node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs src/lib/v13-production/championPostAckWorker.postgres.test.ts
```

The offline regression runner uses synthetic credentials, an inert database
stub, and loopback-only network access for local HTTP route tests. It does not
start a database or read the shell's database/exchange credentials.

Each ACK command creates and tears down a separate loopback PostgreSQL cluster.
The runner takes **one** test path relative to `artifacts/api-server` per invocation.
The [ACK workflow](../.github/workflows/strike-ack-regression.yml) runs both
on PostgreSQL 16 and 17. For the broader database-backed safety aggregate,
`node artifacts/api-server/scripts/run-v13-disposable-postgres.mjs --full-suite`
requires an unused local port 5432. Do not point tests, schema pushes or
migrations at an existing account database.

The [V13 workflow](../.github/workflows/chatgpt-v13-diagnostics.yml)
includes the safety aggregate, PostgreSQL 16/17 BOTH-prefetch jobs and isolated
Warren checks. The [independent V3 workflow](../.github/workflows/warren-independent-value.yml)
checks the separate research and native candidate. These do not substitute for
the ACK workflow. The [CI usage policy](GITHUB_ACTIONS_RUNNER_COST_POLICY.md) explains path
filters. A skipped workflow is not a passing check. Inspect every relevant job
for the exact candidate SHA before release.

## Interpreting old issues and documents

Many October issue bodies record an incident-time SHA, expired receipts, an old
account snapshot, or a proposed implementation. Those are historical evidence,
not assertions about today's account or deployment. Check the latest code,
merged successors, dated comments, and fresh authorized runtime evidence before
closing an operational acceptance issue.

Passing tests establish only their stated behavior. They do not prove current
exchange exposure, actual live fills, protective-exit execution, net profitability,
or capacity for more than the owner-approved position/risk limits.
