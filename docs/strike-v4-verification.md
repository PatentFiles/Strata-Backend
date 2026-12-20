# Strike V4 verification — backend regressions, 2026-12-20 phase 3 router console

- Parameter hash remains `052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e`.
- Implementation hash remains `88fd8f7a2c60919a024e7f71d2d612fe08e6bef5e29d9daf4804f9f684a38d5d`. The Router console path is outside the strategy core.
- The production owner selection is Warren. Router `/api/strata/me/*` forwards to the saved bot, and the running Warren release does not host STRIKE routes. Authenticated GET `/api/strata/me/strike-v4` and `/console` are now served by the Router process and are not forwarded.
- Console recorder status may be read from a redacted recorder health origin. Invalid origins, credentials, or financial writes stay `UNAVAILABLE`.
- Live activation remains disabled. Warren and Champion release identities are unchanged by this routing change.

# Strike V4 verification — backend regressions, 2026-12-20 phase 3 recorder

- Parameter hash remains `052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e`.
- Implementation hash after the closed sizing and restart helpers: `88fd8f7a2c60919a024e7f71d2d612fe08e6bef5e29d9daf4804f9f684a38d5d`.
- `node research/strike-v4/run.mjs test` passed 56/56. API typecheck and build passed.
- A live public capture of `KXBTC15M-26DEC200845-45` stored strike `47204.76`, an ascending REST book, Coinbase, and eight later-unmatched finalized results. BRTI stayed missing. Orders submitted: 0.
- Kalshi REST `orderbook_fp` ladders are ascending, so the executable bid is the maximum price. The recorder now selects that price.
- The recorder service refuses database and Kalshi credentials. Live activation remains disabled.

# Strike V4 verification — backend regressions, 2026-12-20 phase 3

- Parameter hash remains `052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e`.
- Implementation hash after the closed production binding: `b85ac6976e2ed1b95ba7b1e20fd2a8b69a1e43a6838d6171f6fcfa90ceda75e6`.
- `node research/strike-v4/run.mjs test` passed 55/55. Typecheck passed. Production dependency audit reported no known vulnerabilities.
- Public KXBTC15M series record still reports `fee_type=quadratic` and `fee_multiplier=1`.
- Live activation remains disabled. No production migration was applied.

# Strike V4 verification — backend regressions, 2026-12-20

Phase 2 local checks, Node 24 via `fnm exec --using=24`:

- `pnpm run typecheck` passed.
- `node research/strike-v4/run.mjs test` passed 54/54, including review-defect regressions, scale-in, recorder, calibration and attribution.
- Implementation hash after the phase 2 source set: `77ddc9d758341bccdee17038f4ec6ad7cfd07a88366d08004a2a67b3f5032037`. Parameter hash unchanged: `052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e`.
- One public recorder capture stored market `KXBTC15M-26DEC200630-30` with order book, 100 trades, Coinbase BTC and three finalized results. BRTI and model fields were recorded missing. No credentials, orders or financial writes.
- Public historical survey of finalized `KXBTC15M-26DEC200615-15` returned result `yes` and 13 one-minute candles. Order-book history and BRTI history remained unavailable, so executable-price validation is unsupported.
- No matched out-of-sample STRIKE decisions with costs exist, so calibration scores and fee-adjusted expectancy are not established.

# Strike V4 verification — backend regressions, 2026-12-19

## Candidate results

Node 24.22.3, pnpm 9.15.9, PowerShell. Backend root:

```powershell
fnm exec --using=24 corepack.cmd pnpm install --frozen-lockfile
fnm exec --using=24 corepack.cmd pnpm run typecheck
fnm exec --using=24 corepack.cmd pnpm run build
fnm exec --using=24 corepack.cmd pnpm audit --prod --audit-level moderate
fnm exec --using=24 node research/strike-v4/run.mjs identity
fnm exec --using=24 node research/strike-v4/run.mjs test
fnm exec --using=24 node research/strike-v4/collect.mjs 100
```

Install, typecheck and build passed (dashboard sourcemap and chunk warnings).
No known production dependency vulnerabilities reported. No root lint script;
IDE diagnostics clean for changed code. 47/47 STRIKE tests passed including
admission, settlement, event replay, two-user AAL2 HTTP, validation and the
end-to-end local CLI study/report and monetary precision regression. During
development fixed a readonly mutation in a fixture and a mistaken assertion:
a 41¢ NO offer with p≈0.5 need not abstain. Added regression coverage for late
risk/fee receipts and marginal fill-adjusted edge. No live evidence in tests.

`strike-quantitative-v4` 4.0.0 parameter hash
`052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e`.
Anonymous page digest `fdd6cc549fbb39d52f86a526d9ab6dc86f91c27cea113d26514a0885ecce6902`:
100 distinct finalized labels with closes 2026-12-19 00:15 through 2026-12-20
01:00 UTC. Zero matched V4 observations or reconciled attempts: no Brier, P&L,
fill, risk or edge estimate. Local outcome file ignored, not a training set.

Additional checks in `artifacts/api-server`:

```powershell
fnm exec --using=24 node scripts/run-v13-disposable-postgres.mjs src/lib/strata/championAcknowledgedSnapshotRetry.test.ts
fnm exec --using=24 node scripts/run-v13-disposable-postgres.mjs src/lib/v13-production/championPostAckWorker.postgres.test.ts
fnm exec --using=24 corepack.cmd pnpm run test:warren-buffett
fnm exec --using=24 corepack.cmd pnpm run test:protective-recovery-deadline
```

ACK suites passed 8+1 on PG17. Warren ran 49+7+7, all passed.
After correcting test-only path expectations with `node:path`, the last
command passed all 12 launcher and 121 recovery cases, resolving the three
Windows failures recorded below. The production runner was unchanged.

## Existing regression campaigns (before Windows fixture correction)

**1,085 passed, 0 failed, 2 skipped** across test invocations, including repeated ledger coverage. These were existing regression tests, not a direct Strike V4 execution test.

Windows PowerShell, `artifacts/api-server`, Node 24.22.3, pnpm 9.15.9, PostgreSQL 17.12. Commands below show the test processes, omitting PowerShell process wrappers and redacting local paths. Corepack networking was disabled (`COREPACK_ENABLE_NETWORK=0`, `npm_config_offline=true`); the independent runner also used `GIT_OPTIONAL_LOCKS=0`. Database runs used credential-stripped environments and disposable loopback clusters only. No application build, typecheck, live database, exchange or trading activity.

## Commands and results

All commands below exited 0. Counts are passes unless marked skipped.

```powershell
fnm exec --using=24 corepack.cmd pnpm run test:offline-regression-gaps # 110
fnm exec --using=24 corepack.cmd pnpm exec node ../../research/warren-value-v3/run.mjs test # 58
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/v13-production/acceptance.test.ts # 230
fnm exec --using=24 corepack.cmd pnpm run test:stop-control-safety # 153 (75 + 66 + 3 + 9)
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/warren-execution/v3/native.postgres.test.ts # 38
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/warren-execution/v3/legacyCompatibility.postgres.test.ts # 230
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/warrenIndependentStatus.postgres.test.ts # 2
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs --live-decision-history # 23
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/userExecution.isolation.test.ts # 8
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/userScopeDatabase.test.ts # 27
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/restrictedPlatformAuth.postgres.test.ts # 12
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/restrictedPlatformVault.postgres.test.ts # 9
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/routes/strata.auth.test.ts # 3
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/supabaseAuth.test.ts # 1
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/accountCredentialStore.test.ts # 10
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/accountCredentialLifecycle.test.ts # 9
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/accountCredentialReplacement.postgres.test.ts # 1 skipped
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/accountCredentialLifecycle.postgres.test.ts # 1 skipped
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs --renewal # 120
fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-v13-disposable-postgres.mjs src/lib/strata/botRuntimeRouting.test.ts # 7
fnm exec --using=24 corepack.cmd pnpm exec node --test scripts/warren-native-boundaries.test.mjs scripts/warren-independent-boundaries.test.mjs scripts/warren-runtime-boundaries.test.mjs scripts/champion-warren-nonregression.test.mjs # 14
```

Both credential SQL fixtures reported `disposable PostgreSQL is not installed`: their local path requires optional `@electric-sql/pglite`, which was unavailable. Their native path is CI-only. The STOP/KILL counts came from the full log after console truncation.

## Windows mixed-history fixture

```powershell
fnm exec --using=24 corepack.cmd pnpm exec bash --noprofile --norc ../../docs/historical-activation-native/run-history109.sh
```

Exit 1 before tests. Windows treated `-k ''` literally: `FATAL: could not create lock file "''/.s.PGSQL.55486.lock": No such file or directory`.

The retry reused only that newly initialized cluster after confirming port 55486 was free. `$pg` denotes the PG17 bin directory and `$d` the temporary cluster directory. The child used `NODE_ENV=test`, API `node_modules` for `NODE_PATH`, the repository root for `OWNER_FINAL_SOURCE_ROOT`, and `DATABASE_URL` pinned to the disposable database below. No source changes.

```powershell
& "$pg\pg_ctl.exe" -D $d -l "$d\server.log" -o "-h 127.0.0.1 -p 55486" -w start
& "$pg\createdb.exe" -h 127.0.0.1 -p 55486 -U agent owner_activation_disposable
fnm exec --using=24 corepack.cmd pnpm exec esbuild src/lib/strata/durableMigrationHistory109.native.test.ts --bundle --platform=node --format=cjs --outfile=$d\history109-native.cjs --external:pg-native --external:pino --external:pino-pretty --external:pdfjs-dist
fnm exec --using=24 corepack.cmd pnpm exec node --test "$d\history109-native.cjs"
& "$pg\pg_ctl.exe" -D $d -m immediate -w stop
```

Retry exited 0: **21 passed**, included in the total. All disposable clusters stopped.

## Additional safety and Warren runs — 2026-12-19

Separate from the earlier totals. Warren: **69 passed**. V13: **3,018 Node tests passed, 3 failed**, plus **14 direct-rounding SQL checks passed**. Counts retain the final outcome per step, exclude superseded attempts and count only the newly covered quota case on rerun. Repeated coverage across different groups is included.

From `artifacts/api-server` on the same Windows toolchain:

```powershell
fnm exec --using=24 corepack.cmd pnpm run test:warren-experiments          # 55 passed
fnm exec --using=24 corepack.cmd pnpm run test:warren-experiments-postgres # 14 passed: selection 12, source 1, performance 1
```

`test:v13-safety-all` chains 52 groups with `&&`. The full-suite wrapper sets CI/GitHub Actions flags and requires port 5432; neither the wrapper nor the aggregate was run. **51 groups exercised:** 48 covered successfully (including split runs), two partial, one with failures; one omitted. This is not a green aggregate run.

V13 used temporary source/fixture copies with separate `dist` directories, existing installed dependencies, Node 24, offline pnpm, an allowlisted environment, loopback-only network guards and fresh PG17 clusters. No ambient DB URL, CI impersonation, live credentials, external requests, application builds or live orders. All clusters stopped.

### V13 results

Each entry below is `pnpm.cmd run test:<name>` with its Node pass count. Exceptions and individual commands follow.

```text
offline-regression-gaps 110             owner-protective-history-preview 30
audit-remediation 18                    personal-execution 236
worker-discovery 8                      producer-worker-recovery-replay 28
producer-commit-wake 11                 runtime-role-matrix 19
restricted-protective-runtime 13        restricted-recovery-gaps 42
restricted-platform-boundaries 33       restricted-combined-worker 17
owner-unknown-recovery 262              owner-unknown-recovery-postgres 51
signal-audit-cursor 18                  audit-maintenance-regressions 269
owner-sha-renewal 120                   owner-sha-restore 17
held-primary-balance 12                 worker-trace-sweep 34
execution-stage-timing 99               owner-transient-recovery 34
held-exchange-timing 7                  protective-prepared-recovery 25
producer-cadence 100                    entry-book-qualification 55
worker 12                               db-resilience 64 (partial)
v13-final-snapshot 81                   supabase-auth-token 1
production-control 8                    strata-auth 3
v13-handoff-diagnostics 8                v13-production-all 408 (+14 SQL)
micro-live-safety-only 34 (partial)     v13-commissioning-core 21
v13-commissioning-postgres 6            v13-commissioning-sql (omitted)
stop-control-safety 153                 technical-renewal-deferral-postgres 21
public-prefetch-prototype 96            public-metadata-prefetch-config 32
final-public-metadata-phases 30         reconciliation-head 5
pool-checkout-timing 79                 protective-exit-proof 105
final-public-supervisor-wiring 16       protective-recovery-deadline 130 (+3 failed)
protective-recovery-deadline-postgres 18
member-read-budget-postgres 2           balance-quota-fusion 14
telemetry-fk-isolation 3
```

### Failures, exclusions and retries

- **Windows failures:** `pnpm.cmd run test:protective-recovery-deadline` exited 1. `node --test scripts/run-protective-recovery-deadline.test.mjs` passed 9, failed 3. Both esbuild launcher mocks (JavaScript and ELF) expected `/test/api/node_modules/esbuild` but got `\test\api\node_modules\esbuild`. The discovery mock only accepts `/test/pg/`, so Windows paths produced `PostgreSQL binaries required; no connected-database fallback exists`. The short-circuited `fnm exec --using=24 corepack.cmd pnpm exec node scripts/run-protective-recovery-deadline.mjs` passed 121 separately. For `protective-recovery-deadline-postgres`, used the runner's `bundleTests` and port-specific `networkFence` with Windows-safe PG startup, then `node --test <temp>\protectiveRecoveryDeadline.postgres.test.cjs` (18 passed). The stock `--postgres` launcher was not verified.
- **CI-only or unsafe locally:** omitted `test:v13-commissioning-sql` (requires `CI`, `GITHUB_ACTIONS` and `v13_ci`). For `micro-live-safety-only`, ran `test:micro-live-guard` (5), `test:micro-live-fee-artifact` (28) and the isolated `node --test dist/pairCommissioningApproval.test.cjs` route step (1). Skipped the seven database legs `micro-live-fees`, `micro-live-fee-verification`, `micro-live`, `micro-live-authorization`, `micro-live-pair-key-attempt`, `micro-live-pair-funding` and `micro-live-pair-commissioning`: they require a pinned development database or the CI service. No destination guard was overridden.
- **Windows socket restriction:** ran the `db-resilience` steps `test:paper-analytics-maintenance` (5), `node --test dist/poolErrors.test.cjs` (1), `node --test dist/forwardTestStatusAnalytics.test.cjs` (2), `node scripts/run-v13-disposable-postgres.mjs src/routes/forwardTest.integration.test.ts` (2) and `test:analytics-drain-unit` (54). Omitted `test:analytics-drain-postgres`: its owned Unix socket is mandatory and it explicitly rejects loopback TCP.
- **Restricted supervisor:** 11 passed before `durable_no_send` hit `native supervisor timeout` (~28 s, zero simulated posts). `node scripts/run-v13-disposable-postgres.mjs src/lib/strata/restrictedProtectiveNoSend.postgres.test.ts` and the same command with `restrictedProtectiveAmbiguous.postgres.test.ts` each passed separately. The original chained run exited 1.
- **Quota skip recovered:** `balance-quota-fusion` passed 13 and skipped one native debit test without its dedicated fixture URL. `node scripts/run-v13-disposable-postgres.mjs src/lib/strata/kalshiBalanceQuota.test.ts` passed all 8, including that case; seven were repeats.
- **Fixture setup:** `owner-unknown-recovery-postgres` initially hit `ENOENT` for `supabase/migrations/20261125205247_owner_arm_preparation.sql`, then `docs/durable-fee/schema.sql`. Copying the missing fixtures yielded 51/51. `v13-production-all` first passed 80 and failed two strategy-research cases against the intentionally unused `127.0.0.1:1` endpoint. The full retry passed with a separate disposable DB. Two temporary Windows `pg_ctl` launches held output pipes open; both clusters were stopped and replaced using uncaptured `pg_ctl` output. `worker` and `v13-production-all` used `pnpm.cmd --filter @workspace/db exec drizzle-kit push --force` **only on newly created disposable databases**. No source or legacy runner was changed.
