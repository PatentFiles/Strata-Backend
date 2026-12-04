# Warren matched replay — orders-off research

Implements the December 3 handoff on top of PR #418's research prototype and
main's #450 protections. This directory is **not a trading service**. Nothing
here selects a user's strategy, grants consent, arms an account, changes a
production flag, connects to a database, or submits an order.

The immutable Champion parameter hash remains
`314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161`.
The only addition to the existing Warren state machine is an explicitly named
research-only operation that clears a pending cross without discarding its
velocity history. Existing callers keep the prior retain-on-momentum-loss
behavior. The old guide's contradictory description is corrected.

## What is compared

One timestamped journal is replayed through Champion-only and four combined
variants: retain or clear on lost directional momentum, each with all delayed
signals or delayed Confirm only. Champion retains priority. Scout and Confirm
ceilings remain 52 and 53 cents, the gross stake is at most $5, and the final
wire reference cutoff remains five seconds. The fifteen-second crossing
window is not a fifteen-second quote permission.

The baseline uses the immutable Champion evaluator inside PR #418's
continuous same-market observation wrapper. This is not a claim to reproduce
every timing, retry, or scheduling detail of the deployed worker. Separate
native executor tests protect the actual live path.

Every latency scenario and reviewed/durable fee mode has independent,
equal-starting hypothetical cash. Both decision-time and dispatch-time depth
must support a fill. The model takes their minimum, applies the registered
liquidity haircut, and never assumes hypothetical consumed liquidity refills
merely because another snapshot arrives. Whole-contract IOC requests can have
fractional partial fills or no fill. Cash, fees and rounding use integer
micro-dollars. Both trade legs are charged. Each minimum hundredth-contract
fill is conservatively rounded against the trader; this is a stress model,
not a promise of actual fragmentation or execution.

Held-side exits use the unchanged Champion exit classifier. An empty opposite
ladder does not prevent selling visible held-side depth. Settlement requires
an observed finalized exact-market result and settlement timestamp; a
`determined` result, future BTC price, last trade, or later favorable book is
not treated as an execution or payout. Unresolved positions have unknown net
results, never zero cost or a fabricated closing price.

The report distinguishes truly added filled markets, displaced Champion
opportunities, and shared Champion entries. Its common cohort is the
intersection across variants, not a different favorable sample for each.
Missing planned market windows are explicit. Missing heads/tails, sequence
gaps, stale evidence, unsupported fees and unresolved positions exclude the
window; downstream capital paths that depend on an incomplete window are
also excluded. Development and preregistered holdout markets are separate,
with paired after-cost differences by UTC day. A positive count of signals
or a small positive modeled sample is not evidence of live profitability.

## Standalone capture and credentials

`capture.py` uses the actual Champion BTC source, Coinbase Exchange's BTC-USD
ticker, on its own one-second schedule. Exact Kalshi market metadata has an
independent schedule. Full-depth Kalshi WebSocket snapshots and deltas are
recorded immediately in real-time mode, with subscription sequence numbers,
market exchange clocks, provider timestamps, local receipt times, monotonic
time and ingestion availability. A bounded writer queue persists original
JSONL bytes and a closing SHA-256 receipt. Clock jumps, queue exhaustion,
disk failure, discontinuity and truncated journals are never silently healed.

Periodic replacement snapshots provide freshness headroom without changing
the five-second evidence limit. Sequence gaps mark the window unusable and
request fresh snapshots for subscribed markets. Connections recover with
bounded backoff. Historical samples are never sorted by provider time to
manufacture advance knowledge. Replay dispatches an intent before any new
message arriving at the same millisecond.

Only these separately supplied environment variables are considered:

- `STRATA_RESEARCH_KALSHI_KEY_ID`
- `STRATA_RESEARCH_KALSHI_PRIVATE_KEY_FILE`

The private key must be a small file outside the repository. The tool
verifies that the exact key has **only** `read` scope before connecting. It
does not load application `.env` files, reuse trading keys, create keys,
access balances, or search for secrets. Signed GETs are restricted to the
scope-verification endpoint and WebSocket handshake. Both HTTP and WebSocket
redirects are denied; unknown public-frame fields and account/order metadata
are stripped. Do not put a private key, key ID, capture, or authority export
in Git, email, or a chat message.

Use an isolated Python 3.13 environment with the pinned requirements.
The WebSocket pin includes the upstream fragmented-message memory-exhaustion
fix; the crypto pin uses the current stable wheels. No production Node or
Python dependency is changed.

## Reproduce local verification

From the repository root, with Node 24 and the repository's pnpm installed:

```powershell
pnpm --filter @workspace/api-server test:warren-matched-replay
pnpm --filter @workspace/api-server test:warren-buffett
pnpm --filter @workspace/api-server test:warren-buffett-native
pnpm --filter @workspace/api-server test:one-sided-protective-exit
pnpm --filter @workspace/api-server test:v13-production-ledger
pnpm run typecheck

python -m venv ..\Strata-Warren-Research-venv
$py = (Resolve-Path '..\Strata-Warren-Research-venv\Scripts\python.exe').Path
& $py -m pip install --only-binary=:all: -r research\warren-matched-20261203\requirements.txt
Push-Location research\warren-matched-20261203
& $py -B -m unittest -v test_capture.py
Pop-Location
```

The resolved `$py` path remains valid when changing directories. On Windows, Git's `bin`
directory must be on PATH for repository install scripts. The disposable
PostgreSQL runner requires local PostgreSQL binaries; it does not use an
ambient database URL. No production database or live order is required.

The offline TypeScript runner strips ambient credentials, denies network
connections (including local databases), and allowlists the bundled source
graph. The Python transport tests are mocked and use ephemeral synthetic
signing keys. Passing synthetic tests proves software behavior, not economic
performance.

## Preregister, capture, replay

These commands are **explicit foreground operations**, not an installed
background job. Run from a clean checkout of the exact reviewed commit.
Place experiment, fee-export, capture and result files outside the repository.
The plan command performs no network request and starts at a future whole
market boundary. The cash amount below is a hypothetical $25 scenario seed,
not a claim about any real account balance. Choose the primary ablation
before observing holdout outcomes; do not promote whichever variant happened
to win a small sample.

```powershell
& $py -B research\warren-matched-20261203\capture.py check
& $py -B research\warren-matched-20261203\capture.py plan `
  --id warren-prospective-001 --primary CLEAR_CONFIRM_ONLY `
  --cash-micros 25000000 --development-markets 96 --holdout-markets 192 `
  --output C:\ResearchEvidence\experiment.json
& $py -B research\warren-matched-20261203\capture.py capture `
  --experiment C:\ResearchEvidence\experiment.json `
  --fee-export C:\ResearchEvidence\fee-export.json `
  --output C:\ResearchEvidence\capture.jsonl
pnpm --filter @workspace/api-server research:warren-replay `
  C:\ResearchEvidence\experiment.json C:\ResearchEvidence\capture.jsonl `
  C:\ResearchEvidence\result.json
```

A capture refuses an already-started planned window or dirty/different build.
Replay refuses a different source commit, missing or changed journal bytes,
unsupported schema, trailing data, and output overwrite. Running from the
exact recorded source commit is intentional; compare code changes in a newly
registered experiment rather than silently relabeling an old dataset.

### Fee evidence input is not financial authority

`--fee-export` is a JSON array refreshed by an independently authorized fee
export process. This change does **not** invent an authority export or grant
permission to the existing platform fee records. Every new record must have
both entry and exit rate/multiplier, market, mode, publication and API-evidence
digests, receipt identifier, effective period, original observation and market
verification timestamps, settlement fee per hundredth contract, provenance,
and canonical `termsDigest`. See the runtime-validated `FeeTerms` contract in
`artifacts/api-server/src/lib/strategies/matchedReplay/schema.ts`.

Rates and multipliers are integer parts per million; amounts are decimal
integer strings in micro-dollars. `termsDigest` is SHA-256 of recursively
key-sorted compact JSON for every normalized field except `termsDigest`.
The only supported rounding model is
`CONSERVATIVE_CENTICONTRACT_CASH`. Observed/verified times are never refreshed
by ingestion. Missing or older-than-five-second market verification rejects
the affected fee decision. Reviewed and durable records are not substituted
for one another. Synthetic provenance is forbidden in an empirical capture.

A self-consistent digest only detects content changes; it does not prove
issuer or platform approval. Report output therefore retains the explicit
`FEE_EXPORT_PROVENANCE_REQUIRES_INDEPENDENT_VERIFICATION` release block even
when a supplied export is mathematically valid. No PDF collector, consent,
release authorization, or admin-upload behavior is changed.

## Release decision and rollback

All report outputs have `executionAuthority: NONE`,
`liveRolloutEnabled: false`, and `KEEP_WARREN_ROLLOUT_DISABLED`. No statistical
or sample threshold in this tool can authorize a live variant. Removing a
release block requires independent evidence and a separate reviewed change,
not editing a result file or enabling a hidden parameter.

The capture preflight found no designated research key in the implementation
session. No contemporaneous independently verified fee export was supplied. No empirical matched
full-depth capture or holdout profitability claim is included in this change.
Before any rollout: obtain authorized read-only capture, verify fee provenance,
complete comparable unseen market/day coverage, examine added versus displaced
after-cost outcomes across latency/liquidity assumptions, qualify the exact
release with orders off, and require each owner's separate deliberate opt-in.
The existing Champion, $5 stake ceiling, #450 protections, account selections,
production flags, and historical financial records remain untouched.

Rollback consists of stopping a standalone capture (if explicitly running)
and reverting this research-only change through the normal protected-branch
flow. Do not rewrite journal or financial history. No migration, allocation,
ARM, order cancellation, strategy switch, credential rotation, or transfer is
part of this rollback.

## Primary protocol references

Verified December 3, 2026:

- https://docs.kalshi.com/websockets/orderbook-updates
- https://docs.kalshi.com/websockets/websocket-connection
- https://docs.kalshi.com/api-reference/api-keys/get-api-keys
- https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-ticker
- https://websockets.readthedocs.io/en/stable/project/changelog.html
- https://cryptography.io/en/latest/changelog/

## Optional interpretation of the price-reconsideration comparison

The report now includes `priceRetryComparisons`, a separate within-Warren A/B
on the preregistered primary variant. The earlier Champion comparisons are
unchanged and do not include these lanes in their denominator. Both added
lanes model an independent PREPARE event halfway through the fixed
signal-to-wire scenario latency. This is explicitly a timing assumption, not
a measured live PREPARE timestamp. An event at the same millisecond is not
available to PREPARE or dispatch.

The control consumes an above-reference PREPARE refusal without a simulated
order. The reconsideration lane keeps watching one still-valid crossing
after that same price-only refusal, then may qualify once using a fresh
sequence, fresh matching fee evidence and at most the original price.
Absent or stale evidence, interruption, changed fee terms, recross and loss
of qualifying momentum close the watch. Attempts that reached the simulated
wire, including zero or partial fills, are never reconsidered as PREPARE
refusals. The original freshness clock also bounds the later send.

Both shadow lanes retain the same Champion priority, account/cash treatment,
fee modes and exits, and compare only complete common market windows. No
simulation result is a live fill or authorizes any deployment to the trading
worker. Use a new sealed experiment bound to this reviewed source commit.

Follow-up checks for the reconsideration comparison: the two PREPARE lanes now
invalidate a pending Warren buy if an intermediate BTC observation crosses
against it, even if the quote and direction recover before the next modeled
stage. Older baseline lanes remain unchanged. The baseline report separately
counts a Champion fill missing after a Warren no-fill; this is an observed
pair difference in replay, not a claim that displacement always harms P&L.
