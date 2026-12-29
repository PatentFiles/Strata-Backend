# Champion final-minute matched study — read-only, December 17

Implements Brady's December 17 email, **“Strata: fix the read-only recorder for the final-minute test.”** This is not a live trading feature or the #537 rollout. Nothing here modifies Warren, C52/C53, owner settings, the ledger, credentials, strategy selection, ARM/START or deployment. No production database is imported. The collector signs GET requests only; replay has no network access.

## What is reused, and what is deliberately not reused

The December 3 recorder in `research/warren-matched-20261203/capture.py` supplies its dedicated read-only key verification, bounded/exclusive-create JSONL journal, metadata discovery and independent authority-export handling. PR #465 was inspected, but its one-Hz-only sidecar is not run or merged unchanged. This recorder instead subscribes both BRTI channels and the real-time order book on one authenticated socket and writes one ingestion-ordered journal. It never schedules the old Coinbase reader.

Replay directly imports the existing pure Champion classifier and parameter hash, both official-reference parsers, strike parser, sequence-aware order-book reconstruction and conservative integer cash/fee model. It does not import a worker, executor, signer or Warren strategy. The older matched replay's $5 budget and active exits are not reused.

## Three matched configurations

Every preregistered fee mode/latency scenario receives equal starting hypothetical capital, the same time-ordered market evidence, a **$15 all-in** maximum per entry, at most one filled entry per market, and hold to verified settlement. Only one unresolved position is funded per lane. No market is selected because its result is favorable.

1. **CHAMPION** uses the unchanged C52/C53 crossing classifier, its original 52-cent Scout and 53-cent Confirm ceilings, and the existing 30-second/180-observation velocity calculation.
2. **FINAL_30S** requires a fresh strike crossing during the final 30 seconds, with the latest 5-Hz BRTI price and the already-observed 1-Hz running final-minute average on that side of the official strike. A fresh but lagging 1-Hz instantaneous price is not an additional veto. It cannot wait for a favorable quote after a nonqualifying cross and cannot enter on the closing tick.
3. **COMBINED** preserves Champion priority on a simultaneous eligible signal. An earlier add-on entry can consume the only market slot or capital; such displaced Champion trades are reported, never concealed as additional profit.

Optionally pass `--compare-scout-11` when registering a new plan, or to the one-command runner. This preregisters `scoutChallengerUsd:11` and requires both fee modes. It adds SCOUT_11 and COMBINED_SCOUT_11 alongside the existing three lanes. Only the Champion SCOUT minimum changes, from $8 to $11 of absolute BTC separation. The CONFIRM rule and the standalone final-30-second rule stay fixed. A crossing rejected by the challenger may still independently qualify for the add-on. Each matched comparison lists changed market entries and compares after-cost outcomes at the two floors, holding add-on selection fixed. The original BRTI source must still be at most 3,000 ms old at modeled dispatch. A newer book cannot refresh that clock. Do not retroactively relabel earlier plans.

The handoff did not prescribe an add-on price ceiling or runtime observation cadence. The preregistered defaults are **53 cents** for the standalone add-on and **1,000 ms** between decision observations. These are explicit research assumptions, not optimized choices or new live parameters. Change them only in a new plan before capture. This is unchanged Champion **classifier** behavior on captured data, not a claim to reproduce every production scheduler, database, account permission or wire delay. The report labels full live-worker parity false.

## Evidence and data gaps

The recorder checks adjacent source and application receipt timestamps per
reference subscription. When either interval exceeds 1,500 ms at 1 Hz or
1,000 ms at 5 Hz, the recorder emits a channel-specific GAP before preserving
the original reference. Readiness still requires a fresh sequential observation.
Sequence, stale-data, book and fee checks remain independent. Compare intervals
within each clock. A WebSocket dequeue timestamp cannot isolate network delay
from local scheduling.

Both `cfbenchmarks_value` (roughly 1 Hz) and `cfbenchmarks_value_5hz` must carry authenticated BRTI identity and agreeing raw/parsed source values. Original provider, relay, sending, local receipt and ingestion timestamps are retained. Each subscription has its own SID/sequence and provider clock. The collector retains no auth headers, key-list response, private order IDs or arbitrary upstream text.

The 1-Hz `last_60s_windowed_average_15min` is distinct from the trailing `avg_60s_data`. Its final-minute window is `(close − 60 seconds, close]`; the boundary tick is excluded and the close tick included. Replay verifies the original published count/window against separately received one-second samples before using the running estimate. A missing earlier sample cannot be repaired by a later price, the 5-Hz feed, REST history or Coinbase.

The book starts with a WebSocket snapshot and applies contiguous subscription-sequenced deltas using the existing fixed-point reconstruction. Snapshot refreshes and recovery use the **same authenticated WebSocket**, never REST order-book snapshots. Missing/empty sides mean no measured liquidity, not an assumed offer. Lost frames, incorrect clocks, reconnects and stale evidence close eligibility until new valid coverage exists. Recovering a feed does not retroactively turn a previously incomplete market into a valid common cohort. Subsequent capital-dependent markets are also excluded after an incomplete earlier window.

Coverage validation distinguishes **measured abstention** from missing evidence. During every tradable decision observation in the final 30 seconds, the running-window evidence must be current and valid, even when no crossing qualifies. A transient missing average cannot disappear from the report merely because the field returns before the close. Unknown/malformed outcome or status values exclude the common market rather than producing a misleading valid zero-trade comparison. Known non-tradable states remain measured no-entry observations, and a valid average on the opposite side remains measured disagreement.

The report requires an official finalized exact-market result and settlement timestamp. A provisional running average, 60 observed ticks, a `determined` market or a Bitcoin last tick is not a payout authority.

## Fees, fills and honest performance limits

Supply the continuously refreshed, independently produced authority-export file used by the existing capture path. Each applicable `REVIEWED` or `DURABLE` row must retain its original receipt identity, approved publication digest, market evidence digest, original verification timestamps, validity interval and exact fee/rounding terms. The collector never restamps stale evidence, invents missing fees, creates owner consent or takes rates from a guessed URL. Its preflight requires every preregistered mode to be represented. Replay rejects synthetic fee provenance in empirical captures and checks current clocks, digests and unchanged economics at decision and modeled dispatch.

The supported cash calculation is the existing **CONSERVATIVE_CENTICONTRACT_CASH** stress model, not a claim of direct-member account rounding or actual fragmentation. The maximum includes entry fees, rounding and any known settlement charge. A $15 gross buy plus fees is not allowed.

A modeled fill needs depth visible both at decision and modeled dispatch, at or better than its original price. The model takes the minimum and applies the preregistered liquidity haircut. It processes a pending dispatch **before** a newly arriving message at the same millisecond. Later favorable quotes cannot fill an earlier order; vanished depth can yield a partial or zero fill. A partial fill consumes the one market slot. No hypothetical sales occur before settlement and no fee is subtracted twice.

The report provides each lane's modeled trades, costs, fees, rounding, payout and net result; a common evidence-qualified cohort; excluded markets/reasons; latency/fee-mode scenarios; combined-minus-Champion after-cost difference; added markets; and individual displaced Champion trades. All records say modeled fill, no execution authority, and no established profitability. One qualifying 15-minute capture is an engineering comparison, not a reliable estimate of daily income.

## Official schemas checked on December 17, 2026

- https://docs.kalshi.com/websockets/cfbenchmarks-value
- https://docs.kalshi.com/websockets/cfbenchmarks-value-5hz
- https://docs.kalshi.com/websockets/orderbook-updates
- https://docs.kalshi.com/websockets/websocket-connection

## Setup and bounded foreground run

Use a clean reviewed checkout, Node 24, repository `pnpm install --frozen-lockfile`, and a separate Python 3.13 environment with the existing pinned `research/warren-matched-20261203/requirements.txt`. No production dependency is changed.

The only accepted credential inputs are `STRATA_RESEARCH_KALSHI_KEY_ID` and `STRATA_RESEARCH_KALSHI_PRIVATE_KEY_FILE`. The file must be outside the repository, small and access-restricted. Configure these privately in the isolated runner; never email, commit, log or paste a key in chat. The exact key must be provider-verified as having only `read` scope, and its actual subscriptions must receive both feeds and the book. A successful key check does not by itself prove feed entitlement. No live bot key is reused or created.

Before any network capture, run the **local-only** readiness check from the isolated Python environment. It reports clean-checkout state, pinned dependencies, dedicated key-file availability, and current matched fee-export evidence together. It does not sign requests, connect to a provider, expose key IDs/paths, create outputs or claim that provider scopes and feed entitlements were verified. Omit the fee argument to see all missing prerequisites; exit code 2 means the run is not configured yet.

```powershell
python research/champion-final-minute-20261217/record.py readiness --fee-export C:\StrataCapture\verified-fees.json --fee-modes REVIEWED,DURABLE
```

The fee preflight requires original digest-consistent fields and at least one same-market set with every requested mode verified within five seconds. It does not refresh an observation clock or make independent fee evidence authoritative by changing its label. The exporter must keep refreshing the registered markets during capture. The one-command runner refuses invalid/stale fees before opening a provider connection or creating its output directory.

```powershell
# No output includes credentials. Missing or writable credentials fail closed.
python research/champion-final-minute-20261217/record.py check

# External directory must not already exist; authority export must be supplied.
python research/champion-final-minute-20261217/run_study.py --id champion-final-minute-01 --directory C:\StrataCapture\run01 --fee-export C:\StrataCapture\verified-fees.json --markets 1 --fee-modes REVIEWED,DURABLE
```

The runner registers a future aligned window, records it in the foreground, waits a bounded interval for official settlement metadata, then runs the isolated comparison. It creates `plan.json`, `capture.ndjson` and `report.json` outside Git. It neither schedules a background job nor enables a live worker. Interruptions leave an incomplete journal that cannot qualify.

Separate commands are available for explicit control:

```powershell
python research/champion-final-minute-20261217/record.py plan --id run01 --output C:\StrataCapture\plan.json --markets 1
python research/champion-final-minute-20261217/record.py capture --plan C:\StrataCapture\plan.json --output C:\StrataCapture\capture.ndjson --fee-export C:\StrataCapture\verified-fees.json
node research/champion-final-minute-20261217/run.mjs replay C:\StrataCapture\plan.json C:\StrataCapture\capture.ndjson C:\StrataCapture\report.json
```

Capture and replay require the same clean exact commit recorded in the plan. Keep that commit available when reproducing results after later changes. Outputs use exclusive creation; do not overwrite prior evidence.

## Verification and release

```powershell
python -B research/champion-final-minute-20261217/test_record.py -v
node research/champion-final-minute-20261217/run.mjs test
# From artifacts/api-server:
pnpm exec tsc -p ../../research/champion-final-minute-20261217/tsconfig.json
```

The automated suite uses synthetic fixtures explicitly labeled as such, denies external network access, checks read-only scopes, drives the real recorder with a mocked socket, and replays complete synthetic quarter-hours including fees and official-result fixtures. Imported implementation paths are allowlisted and no DB/worker module is permitted. CI runs the existing Champion/Warren source-isolation checks too.

There has been **no qualifying empirical capture** as part of implementation. The actual runner preflight reported `DEDICATED_READ_ONLY_CREDENTIALS_MISSING`; no socket, order, profile change, transfer or live restart occurred. A genuine dedicated key and original fee evidence are prerequisites, not facts this implementation fabricates. Once configured, the run command completes the bounded capture and three-way report without further code edits.

Rollback is a code revert of this isolated folder/workflow. There is no production schema, flag, account state or financial record to undo. Never copy modeled outcomes into the live ledger.
