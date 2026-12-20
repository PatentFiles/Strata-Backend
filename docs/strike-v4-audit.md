# Strike V4 research: what the existing bots actually execute

Source audit, 2026-12-19. Baseline: local `main` at `2982c822`. This is a
comparison of existing behavior, not a V4 release, trading recommendation or
change to either engine. Public Railway `/api/healthz` readbacks identified
WARREN at `e7ffef71` and ROUTER and CHAMPION at `2a966be4`. The engine health
reports identified the authenticated 5 Hz source, not an account's active
profile, financial authority or the 1 Hz settlement evidence for a decision.
**No raw decision export, private service configuration, signed exchange history
or per-account runtime trace was available.** The code establishes
the conditions below, not which profile ran, why a particular trade was missed,
how often a condition occurred, or what it cost.

## Revision evidence and impact

Checked `git rev-parse`, `git log`, `git diff --name-status`, implementation
diffs and `git ls-tree` locally. These revisions identify historical evidence;
they are not configuration values or required release pins.

- **Warren** `e7ffef71502e5cdee61337eba803de614548360c` → `main`
  `2982c822c608beaccfd2142c4b4cc9e665aacb41`: 31 paths changed. The frozen
  `warren-runtime/v1` tree (`88eea83d`), independent `warren-value/v3` core
  (`161e5c55`) and `lib/v13-strategy` (`74c617da`) match at both ends.
  The changes add a separate native V3 candidate, staged SQL and supporting
  fixtures/checks, the **Champion** supervisor ACK recovery below, and final-minute
  research. Warren V1 execution, its V2 model, experiment profiles and the
  owner router did not change. No live session was wired to V3.
  The new SQL is not evidence of a database migration.
- **Router / Champion** `2a966be4b79a5a41123b314c39b9ff90948c4b0a` → that
  same `main`: only five paths under `research/champion-final-minute-20261217`
  (contract, recorder, replay engine and two tests). Replay now checks strike
  usability and matched fee batches, and invalidates fee evidence on lifecycle
  gaps/overrides. This can change study results, not live dispatch. The ACK
  change was **already present** at the supplied Champion revision.
- The services are independently versioned. Neither comparison indicates a
  need to align deployments. Equal strategy trees do not prove identical
  builds, effective flags, evidence, account terms, clocks or runtime health.

## Which code owns the decision?

Paths below are relative to [the API library](../artifacts/api-server/src/lib)
unless noted. `strata/executionRouterSurface.ts` and `warrenRuntimeBoundary.ts`
route authenticated owner requests using DB selection. The router runs no
trading worker. `strata/sharedPersonalTradingControls.ts` composes separate
sessions; `botRuntimeRouting.ts` and `ownedRuntimeScope.ts` check owner,
account, selected bot and open-position origin. A missing historical selection
defaults to Champion; an unrecognized bot is not a substitute. An isolated role
closes the other engine. STOP targets the actual running session.

Champion uses `strata/` and `v13-production/`. Warren uses its own
[frozen copies](../artifacts/api-server/src/lib/warren-runtime/v1) of both,
plus `base-strategy/`, `strategies/` and `experiments/`. The `strategies/warren*`
re-exports and the pure classifier's research labels alone do not establish
execution authority. Both engines use the owner's existing account and journal,
not duplicate cash balances. A selection is not START.

### Strategy identities

The following are spec identities, not deployment or owner money-policy hashes.
Checked the constants and evaluated the identity exports locally in memory.

- **Champion**: V1.3 `v13-champion-2-c52-confirm53`,
  `314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161`.
  [Parameters, classifier and entry policy](../lib/v13-strategy/src) match
  Warren's base identity. `v13-first-qualifying-cross-v2` is the entry policy,
  not the first observed cross, Warren V2 valuation or a money-policy approval.
- **Warren V1**: `warren-buffett-delayed-cross-v1`,
  `611b003a4fa72f2a40468a2b72649dc7634bbbfdbd613b35a365f894b79e5df2`.
  `strategies/warrenBotIdentity.ts` binds the base hash, clocks, parameters,
  exit policy and `WBPENDING_V1`. Warren receipts retain the Champion parameter
  ID/hash **and** add `bot_strategy_id`/`bot_spec_hash`. Attribute by the
  sealed bot and original experiment, not the base hash or `SCOUT` label alone.
- **V2**: `warren-buffett-settlement-ev-v2` is a model, not another selectable
  bot. `experiments/profiles.ts` separately fingerprints `baseline_v1`
  (`f113dcf3…`), `persistent_exit_v1` (`c610882e…`) and `settlement_value_v1`
  (`fb135f31…`). Selection revision, policy and any calibration digest are
  distinct from the profile hash.
- **Independent V3**: `warren-independent-value-v3` 1.0.0,
  `73584f5d84af983c6f146484c9f8ce1cd5cd16d95014b53e69c4fc17b73e96a1`.
  `warren-value/v3/spec.ts` includes the implementation digest in this hash.
  The separate `warren-execution/v3/manifest.json` identifies native binding
  1.0.0, not a new live bot.

## Live path: observation to final accounting

1. **Session and reconciliation.** The selected `personalExecutionSupervisor.ts`
   verifies owner scope, account, policy, signed state and worker custody;
   `accountProductionSession.ts` binds exchange, ledger, executor and worker.
   `ProductionWorker.tick` serializes work and reconciles first. Recovery-only
   ticks cannot open entries. Held positions take precedence over flat entry
   evaluation. A verified hold-to-settlement policy skips discretionary exits
   while held; it never skips reconciliation. The normal poll targets 2,500 ms
   start-to-start with at least 250 ms delay; feed frequency is not tick frequency.
2. **Direct source.** `DirectEntrySource.marketObservation` and `capture` use
   parallel BTC and current Kalshi KXBTC15M reads, not paper signals. Concurrent
   current-market reads in the same quarter can share an in-flight GET, not a
   cached success. The qualified BRTI path waits for a new authenticated 5 Hz
   event; `brtiDecisionPublisher.ts` separately limits source age to 3 s.
   Legacy mode reads Coinbase. An invalid enabled BRTI configuration does
   not silently fall back. Market, clock, target and continuity checks
   precede pricing. Provider and receive times must increase with gaps ≤5 s;
   rollover, discontinuity or restart cannot fabricate a crossing. Velocity
   is first-to-last BTC change per minute over up to 30 s of receipt history.
3. **Signal and quote.** With `buffer = BTC − target`, Champion needs a fresh
   nonpositive→positive UP or nonnegative→negative DOWN cross **now**, with
   strictly supporting velocity. SCOUT requires absolute separation $8–$15
   and offer ≤52¢; CONFIRM requires ≥$20 and ≤53¢. The gap between $15 and
   $20 is not a signal. UP buys YES at `1 − best NO bid`, DOWN buys NO at
   `1 − best YES bid`. These are observed offers, not guaranteed fill prices.
   `needsV13EntryPrice` only gates the book read.
4. **Warren's difference.** `strategies/warrenBuffett.ts` can qualify on the
   crossing tick **or later**, strictly before `min(cross + 15 s, close)`.
   It retains a pending cross through insufficient separation or unsupportive
   velocity, but requires the same side, supporting velocity, the same bands
   and caps, and a new valid quote for the candidate. Returning to target
   invalidates it; a new crossing can replace it. The 15 s is neither a fixed
   wait nor a freshness extension: the original 5 s evidence budget and
   confirmation deadline still apply at send. V2's exception is below.
5. **Claim and PREPARE.** The producer seals the original clocks, quote, worker
   and decision, claims the account/ticker `:first` source in
   `strata_direct_entry_source`, then reads it back. `sourceReference.ts` and
   `readExact` validate the corresponding classifier and custody. Duplicate
   claims are not reusable. A qualified Warren pre-intent price-refusal receipt
   can reset its latch for a **new cross**; Champion has separately gated class
   refusal and terminal-zero recross paths. None permits resending an uncertain
   order. `executor.ts`, `v13LiveMoneyEntryPreflight.ts` and `v13EntryCashRisk.ts`
   recheck policy, stake, cash, applicable loss limits, current depth and
   fee/rounding evidence. Whole entry contracts and all-in reserve come from
   those checks. `SIGNAL_REFERENCE_OFFER` is distinct from a separately
   approved Champion class IOC ceiling (`v13ClassIocTerms.ts`); the classifier
   cap alone is not permission to pay up. PREPARE persists request, client ID,
   decision, reserve and position row together.
6. **Dispatch and ACK.** The executor commits the one-use PREPARED → DISPATCHED
   claim before a possible POST. FINAL re-locks and verifies the same intent,
   current owner/lease/fence, STOP/KILL, account, fee, depth, source and wire
   clocks. `AccountScopedExchange.submit` encodes the IOC and signs the
   owner-scoped request. Proven pre-wire aborts can block and unwind; an ACK, timeout or
   ambiguous result is not a fill. A `POST_ATTEMPT` with
   `GET_RECONCILIATION_REQUIRED` leaves the intent UNKNOWN. Neither UNKNOWN
   nor an interrupted DISPATCHED claim authorizes another POST.
7. **Fills and exits.** `personalExchangeRead.ts` maps scoped signed current
   and historical orders/fills, positions, settlements and exact cash to owned
   requests. `ledger.ts` checks identities, digests, quantities and balances,
   posts fills once, tracks fractional residuals, fees, basis and reserves.
   For an actively managed holding, `captureIndependentExit` reads its pinned
   ticker. Baseline exit is ≥$8 wrong-side recross or non-supporting known
   velocity (including zero). Warren nonlegacy exits use the **parent** profile.
   A live exit needs separate protective reduce-only dispatch and floor/depth
   checks; STOP closes entries without turning a signal into a sale. An
   expired market is not an exit fill.
8. **Settlement.** For remaining exposure, ordinary `reconcileInternal`
   matches the signed settlement to the exact held market, side and quantity,
   terminal parent and resolved child orders. Winning payout is 10,000
   microdollars per contract hundredth; loss pays zero. Cash delta is payout
   minus settlement fee; realized P&L subtracts remaining basis. The ledger
   records the settlement once, zeros quantity/basis, recalculates reserves
   and checks signed cash and positions. Visibility gaps do not justify a
   guessed balance or release of an unresolved reserve. Warren's stopped
   `knownFilledSettlementService.ts` is a separate proof-bound recovery path,
   not a restart. Neither spot BTC nor a modeled average settles a position.

## Why valuation usually does not choose the trade

`strategies/warrenSettlementV2.ts` uses the published BRTI 1 Hz reference and
matching provisional accumulator when inside the final minute. The modeled
window is `(close − 60 s, close]`. With observed sum `S` and `r` samples left,
the required remaining average is `(60 × target − S) / r`; the forecast uses
the latest level for the remaining samples. A zero-drift random-walk variance
retains covariance, using ≥20 valid changes over 120 s, a $0.50/√s floor and
3 s reference age limit. This is an uncalibrated estimate, not a settlement
receipt. The worker does not turn 5 Hz decisions into missing settlement ticks.

For ordinary Warren, `capture` gates quotes on `WarrenBuffettResearch.observe`,
not on this estimate. Quote-stage edges are gross. Only after the existing
preflight sets the request does `assessWarrenV2Entry` attempt a counterfactual
HOLD comparison with matching hold policy, cash, depth and fee proofs. Its
5-point probability haircut, 3¢ minimum edge and quarter-Kelly capped at 5%
do **not** select, veto or resize that order. A missing assessment does not
become a zero probability. `persistent_exit_v1` still uses crossing entries.

**Exception: `settlement_value_v1`.** `experiments/selection.ts` requires an
explicit stopped, flat, unreserved Warren selection without an owner HOLD
policy, the isolated service, matching policy/profile revision, verified
precision sizing and a calibration artifact. `calibration.ts` recomputes the
digest-bound report: at least 400/200 chronological training/validation markets
over 14/7 days, Brier improvement >0.001, calibration error ≤0.05, age ≤7 days
and a supported horizon/probability cell (≥30 in each split, rate gap ≤0.10).
Missing current bounds block new value entries; there is no crossing fallback.

With bounds, the source ranks both sides without requiring a fresh cross,
encodes a candidate as SCOUT with `fresh_cross=false`, and checks the bounds
again on readback. `valuePolicy.ts` uses the conservative side bound, a 5-point
haircut, ≥4¢ edge, ≤85¢ ask, ≤6¢ spread, ≥1 contract, ≤3 s quote age and ≥5 s
remaining. Initial ranking passes zero fee/slippage; `verifyEntryValueAfterCosts`
rechecks the planned price and fee/debit bound at PREPARE. The normal financial
and wire gates remain. `exitPolicy.ts` compares net sale with the owned-side
hold interval using a 2¢ margin; missing calibration falls back to legacy exits.
Nonlegacy profiles can exit on a hard adverse move (greater of $24 and three
settlement standard deviations, or $24 without a valid deviation) or persistent
reversal (≥3 samples over ≥2 s, gaps ≤5 s). No supplied evidence shows this
exception was selected, qualified or profitable.

## V3: independent value, no live composition

`warren-value/v3/model.ts` checks 1 Hz history, official-terms identity and
accumulator coverage; `qualification.ts` separates recorded training,
validation and test markets (≥400/200/200 over ≥14/7/7 days), calibration and
mode-specific after-cost execution evidence. Synthetic fixtures cannot qualify.
`economics.ts` ranks both sides for supported IOC or post-only GTC modes, with
no C52 crossing/velocity rule. It requires ≥3¢ conservative edge after a
2-point haircut and costs, ≥10 s remaining, current book/fees and risk budget,
initially at most one contract. Exit compares full-depth net sale with the
upper hold value plus 2¢. Missing proof yields PASS or continued monitoring.

`lifecycle.ts` models submission uncertainty, cancellation, partial fills,
settlement and reconciled re-entry. The [native candidate](../research/warren-value-v3/NATIVE-EXECUTION.md)
adds transactional reservation, committed one-use claims, signed transport
and snapshot reconciliation into existing money tables. It still needs
production evidence/financial adapters, selection, scheduling, staged database
qualification and recovery integration. The existing API exposes status, not
this coordinator. `runtimeStatus.ts` reports `RECORDED_DATA_EVALUATION_ONLY`
and `liveActivationReady: false`. Starting Warren V1 does not start V3.

## Recorded reason codes: classification, not incident attribution

Both direct sources record observation failures via `liveDecisionAnalytics.ts`.
These are safety refusals, not ordinary strategy PASSes, proof of a venue
rejection or evidence of an order. At capture they reset prior crossing and
velocity history and Warren's tracker. Inspect stage before inferring effects.

- `direct_entry_exact_market_expired_during_read` — **current-market rollover**.
  In `forwardTestFeeds.ts`, let `W` be the UTC quarter-hour boundary preceding
  the current-market read start. The matching exact detail has open `W` and
  close `W + 900000`, but its receipt clock falls in
  `[W + 900000, W + 1800000)`. The old route is discarded if still current;
  `ExactMarketExpiredDuringRead` maps to this code at `feed_read`. Explicit
  held-ticker reads bypass this branch. It does not identify provider latency,
  scheduling delay or clock behavior, nor imply a missing strike.
- `direct_entry_market_or_feed_invalid` — **composite evidence validation**.
  After the paired read, `capture` requires nonnegative safe integer times,
  exactly 900,000 ms duration, `open ≤ cycle` and `now < close`, ticker
  `^KXBTC15M-[A-Z0-9-]{5,90}$`, open/active status, null result, finite positive
  BTC, `provider ≤ received`, `cycle ≤ received` and `cycle ≤ fetched`.
  Cycle, provider, receipt and fetch must each be no later than `now` and
  at most 5,000 ms old. Any failed conjunct suffices. Target readiness is
  **subsequent**: an initially pending null target can wait through 15 s from
  open; target invalid/unavailable, continuity and book expiry are distinct.
- `direct_live_worker_lease_changed` — **custody/fence refusal**. In
  `#assertDatabase` the locked join must return exactly one verified account
  for the owner, holder, fencing token and fingerprint; lease owned and not
  killed, account enabled and not killed, linked restricted credential matching
  provider/vault/account, verified and not revoked. Ordinary reads also require
  heartbeat in `[DB now − 5 s, DB now]`. Locked final held custody already
  checks age at the sender; transferred holdings add disarm, linkage, fee and
  policy constraints. `#readSource` also rejects invalid live-custody mode or
  missing locked proof. A missing source alone is distinct. This code can
  arise before reading feeds, at readback or on subsequent custody checks;
  it does not uniquely identify expiry, takeover, STOP or a restart.

To resolve an occurrence, correlate redacted per-event stage, source ID,
service build, ticker, cycle/start/detail/close clocks, feed ages, status/result,
lease and control transitions against DB time, and any linked intent, dispatch
and signed reconciliation evidence. Some fields are not in the normalized
analytics row. Absent that evidence, historical causes and execution outcomes
remain unknown; the codes do not justify longer deadlines or weaker fences.

The supplied counts (11,852 rows, 11,673 valuations, 9,945 no-pending-cross,
four qualified, four errors) are observations, not independent bets. The single
reported round trip is consistent with direct precision: 22 × (50¢ − 51¢)
minus $0.3849 entry and $0.3850 exit = −$0.9899. This arithmetic is a regression
fixture, not verification of signed fills, the selected profile or profit potential.

## Database and access scope

Read-only catalog checks on the linked deployment found RLS on production
account, intent, position, event and inspected private lease/selection,
credential and decision tables. No direct authenticated update on those
public financial tables, anonymous SELECT or authenticated USAGE of the
private schema was observed. The V3 candidate runtime was not installed.
The retired private maintenance table lacked RLS but was outside client
schema access. Inspected privileged MFA functions checked AAL2 and global
ADMIN; pending-fee access checked ADMIN. Leaked-password protection was
reported disabled. Recheck the current grants, function bodies and auth
settings with the operator before production qualification; this sample is
not a certification of every RPC. STRIKE adds no table, RPC, migration,
provider key, browser signing path or change to grants.

## ACK regression coverage

Warren already has its own `strata/acknowledgedSnapshotRetry.ts` inside the
frozen tree. Champion's separate `championAcknowledgedSnapshotRetry.ts` and
`championAcknowledgedSnapshotScope.ts` handle a proven fill visible before its
acknowledged order in a currently armed direct session. They require a unique
recent UNKNOWN entry, exact ACK/request, unchanged fills and current authority,
with up to three serial GET reads at offsets 0/1,750/3,650 ms inside 5,500 ms.
STOP/KILL aborts the retry. Success returns evidence for normal reconciliation,
never a POST, lease rearm or ledger mutation by the retry helper. Unproved
gaps retain the held fallback; abandoned transport fences the worker.

The [dedicated workflow](../.github/workflows/strike-ack-regression.yml)
invokes each test separately because the harness bundles only its first
test-path argument. Local Windows verification used Node 24.22.3, pnpm 9.15.9
and two fresh PostgreSQL 17.12 loopback clusters. The retry suite passed 8/8;
the worker suite passed 1/1, none skipped. The latter uses a simulated exchange,
mock ACK binding and a fixture evaluation with a real worker and PostgreSQL
ledger: one POST, one fill, one settlement before the next evaluation and no
repost. This is not a live supervisor/transport test. PostgreSQL 16 and hosted
CI were not run locally. Commands are in the [source guide](CURRENT_SOURCE_GUIDE.md).
