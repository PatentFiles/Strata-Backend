# Warren Independent Value v3 — implementation and test surface

## Release boundary

**This version is implemented for no-order evaluation, not live selection.** It does not replace the currently running Warren bot. The existing C52/C53 and frozen Warren financial implementations are unchanged. No API key, balance, reserve, fee authority, approved policy, ARM/START state or strategy selection is modified.

The independent code is under `artifacts/api-server/src/lib/warren-value/v3/`. Its ID is `warren-independent-value-v3`, semantic version `1.0.0`. A generated implementation SHA-256 covers every independent non-test source module. The strategy specification hash includes that implementation hash, so changing code invalidates old qualification artifacts even when someone forgets to change a numeric parameter. The review command `node scripts/update-warren-independent-manifest.mjs --check` verifies that identity without rewriting it. Developers explicitly regenerate reviewed changes with `--write`; CI never does so. The reviewed manifest and AST import-boundary tests reject unreviewed source or imports of Champion, baseline Warren, signer, ledger, database libraries, network libraries or shared mutable strategy logic. Read-only owner status accepts a database query port; it has no financial write method.

**Outstanding before live testing:** the production ledger/source schema and executor currently admit IOC and a first-entry generation. They have not been replaced with a qualified v3 binding for passive GTC orders or repeated entries. This release includes the deterministic lifecycle and current V2 request encoder, but no live transport consumes its effects. A successful unit test or a calibration JSON marked `qualified` cannot create a trading permit. The status API and dashboard state this explicitly; there is no hidden enabled flag or fake selectable dropdown.

## Implemented behavior

- Independent benchmark-based settlement-average valuation, including covariance among future Bitcoin prices and already-observed final-minute accumulation. This is a zero-drift baseline, not a claim of predictive alpha.
- Exact integer microdollar fee and balance-grid calculations for verified direct/non-direct precision. Hypothetical expected trading fees and worst-case cash/exit reserves are distinct. Unreceived rebates are not counted as profit or spendable cash.
- After-cost evaluation of YES and NO for independently qualified IOC and passive modes. There is no 52/53-cent ceiling, C52 crossing trigger, raw-dollar separation threshold or inherited momentum exit.
- Exit comparison uses executable bid minus actual expected sell costs versus conservative settlement value. A risk reserve is not subtracted as though it were an exit fee. An unverified model returns HOLD/monitoring, not authority to clear exposure.
- Explicit adaptive-downward sizing under an owner cap, verified cash and remaining loss capacity. Initial cap is one contract, with at most 1% of verified liquidation equity and 5% aggregate loss capacity; the 10% drawdown gate is an initial versioned test assumption, not an optimized parameter or a promise of protection. Fixed-cap mode still refuses unfunded capital. No existing owner is moved to either setting.
- Sequence-aware WebSocket book reconstruction, exact centicontract arithmetic, invalidation on gaps/reconnects, and snapshot-only recovery. Repeated market clocks do not discard distinct sequence updates. Empty or missing depth is not invented liquidity.
- Passive quote lifecycle with expiration, partial fills, ACK-not-fill semantics, unknown-send reconciliation, cancel/fill races, restart replay and cancellation-on-control changes. Re-entry requires terminal order evidence, no position/reserve, a later flat reconciliation, the cooldown, and a fresh decision.
- Decision/preparation/wire/ACK/fill timing and 1/5/30-second markouts. Missing horizon evidence stays null. A logged fill stage is not independent proof of a real exchange fill.
- Chronological train/validation/untouched-test qualification by distinct market and independent day, market-price benchmark comparison, supported probability cells, after-cost execution evidence, maker queue evidence and adverse-selection diagnostics. Zero-trade test days remain in daily statistics. The three-standard-error daily stress statistic is not a formal guaranteed confidence interval.

## Offline runner

Use the existing repository Node 24 and pnpm environment. The runner compiles only the independent graph, strips credential-bearing environment variables and disables outbound sockets, fetch and WebSockets, including loopback database connections. It never starts the production API or a worker.

```powershell
# From repository root:
node research/warren-value-v3/run.mjs test
node research/warren-value-v3/run.mjs inspect
node research/warren-value-v3/run.mjs demo C:\StrataEvidence\warren-v3-demo.json
```

The demo writes an explicitly **SYNTHETIC_TEST** report: an unqualified decision correctly abstains, while a synthetic lifecycle demonstrates unknown-send handling, cancellation and reconciliation. Preview effects are not sent to Kalshi; any modeled P&L is not live performance. The file is created exclusively and cannot overwrite prior evidence.

For supplied evidence:

```powershell
node research/warren-value-v3/run.mjs decide C:\StrataEvidence\decision-input.json C:\StrataEvidence\decision-report.json
node research/warren-value-v3/run.mjs qualify C:\StrataEvidence\qualification-input.json C:\StrataEvidence\qualification-report.json
node research/warren-value-v3/run.mjs replay C:\StrataEvidence\lifecycle-journal.json C:\StrataEvidence\lifecycle-report.json
```

Inputs are capped at 64 MiB and validated. See the exported TypeScript contracts for exact schemas:

- `decide`: `{input: SettlementInput, book: ValueBook, fees: FeeEvidence, risk: RiskSnapshot, qualificationArtifact?, qualificationArtifactDigest?}`. The current market and account evidence must be contemporaneous; missing qualification yields PASS. No file can authorize an order.
- `qualify`: `{dataset: QualificationDataset, evaluatedAtMs: number}`. The dataset has one prespecified observation per distinct market, immutable source digests, original timestamps, chronological cutoffs, outcomes known only after closing, and execution evidence when claiming execution performance. Data crossing a split boundary are purged. Synthetic input always remains unqualified.
- `replay`: `LifecycleJournal`, with original event IDs, sequence, previous hashes and final seal. Replay reconstructs from initial zero model state rather than accepting a caller's final claimed balance. Hashes detect edits/truncation; they do not prove provider authenticity.

The recorded execution statistics must originate from a verified source archive, not chosen winners or a relabeled demonstration file. A schema tag, matching checksum, passing Brier score, or positive sample does not authenticate an exchange record. The test fixture intentionally fabricates data to exercise parser paths; it is never supplied as a live artifact.

## Current documented wire semantics

Reviewed December 18, 2026:

- https://docs.kalshi.com/api-reference/orders/create-order-v2
- https://docs.kalshi.com/api-reference/orders/cancel-order-v2
- https://docs.kalshi.com/getting_started/fee_rounding
- https://docs.kalshi.com/websockets/orderbook-updates

The preview encoder uses canonical YES prices and bid/ask sides; post-only is GTC with a Unix-seconds expiration, not IOC plus a `post_only` flag. IOC has no expiration field. A cancel acknowledgment is not a full signed order history, and a wrong-shard cancellation error does not mean the order is absent. Any future native adapter must retain the exact acknowledged exchange/account identity and read back finality.

## Dashboard and protected API

`GET /api/strata/me/warren-independent` uses the existing verified AAL2 owner middleware and isolated Warren routing. It reads only the owner's existing selected Warren account. Foreign owners, C52 accounts, ambiguous accounts, extra query parameters and mutations are refused. No customer IDs or cohorts are hardcoded. The read-only panel displays exact version/hash, implemented evaluation capabilities, qualification counts and outstanding native binding requirements. It cannot select the new strategy, submit uploaded proofs or start a worker.

An operator may provision original qualification evidence through `STRATA_WARREN_VALUE_V3_EVIDENCE_FILE` and `STRATA_WARREN_VALUE_V3_EVIDENCE_DIGEST`. This only recomputes the independent report; it does not enable live trading. No such evidence or new environment variable was fabricated or installed by this release.

## Remaining native qualification work

Before this version can become an owner-selectable live bot, the following production integration must be implemented and tested together: immutable owner selection/parent bindings for v3; native order intent/reservation accounting accepting GTC and conservative fees; at-most-once POST claim under account/lease locks; exact order/fill/cancel reconciliation including late fills and out-of-order ACKs; original signed cash reconciliation before reserve release; explicit repeat-entry admission without bypassing UNKNOWN; current exact market fee-precision evidence; deployment/runtime qualification and a rollback that preserves all financial records. Reuse the tested financial invariants, not unreviewed direct exchange calls.

No test in this release is claimed to establish profitable live returns, uninterrupted live operation, or completion of these remaining production bindings.

## Rollback

Revert the read-only route/panel and independent package. No production migration, strategy selection, order, balance or financial-history repair is required to roll back this evaluation release. Do not delete existing financial records, weaken C52 constraints, or point live account credentials at the offline runner.
