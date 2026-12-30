# STRIKE V4.2 review and release checklist

**Review candidate only. Keep live authorization unchanged.** The probability function and win target stay fixed. No improvement in realized returns has been demonstrated. The strategy configuration, parameter digest and implementation digest all change. A release approval for an earlier build cannot approve this one.

## Decision and custody behavior

- For each side evaluate executable depth only. Apply uncertainty, fees, latency, adverse movement, cancellation risk and the marginal price constraint. Report the gross cost, sweep fees, fee-inclusive break-even probability, reward per dollar risked, expected return, limit exposure and fragmentation bound separately. The payout band is descriptive. It never authorizes a purchase.
- Limit the whole-contract quantity to the smallest applicable budget. For binary payout one, the half-Kelly ceiling is available cash times max(0, (conservative probability minus stressed cost) / (1 minus stressed cost)) / 2. Nonpositive edge or a cost of at least one gives no budget. The saved fee-inclusive stake, allocation, reservations, market exposure, depth and exchange limits remain binding. The approved stake floor and STOP behavior remain in force. Half Kelly is a candidate risk ceiling, not an optimum established by the archive.
- For a subsequent purchase after a terminal filled sale on the same side of the same account, strategy and contract, require additional edge for another crossing, including current sale fees and friction. A prior loss never increases size. There is no time lockout.
- Require a full executable sale ladder. Compare net proceeds and modeled hold value with the existing buffer and a quarter of the upper uncertainty band adjusted for fill probability. Preserve the original protective STOP threshold. Test the failure case where less churn also delays a valuable protective exit.
- Recheck existing exposure under the account transaction before reservation. An unresolved order follows signed recovery. A quote can be logged during recovery without qualifying a second order. Hold, kill, owner, release, price freshness and dispatch proofs remain required.
- The intent decision carries the audit calculation. The decision log separately exposes estimates and decision time. Settlement and signed fill facts alone establish realized returns. Historical rows with missing values stay missing. No database migration is required.
- Public capture writes market evidence only. The account-free recorder no longer values positions against fixture balances. The old research fixture lives in a test file. Do not use legacy recorder decisions as authenticated forecasts.

## Offline acquisition

Use Python 3.11 or newer and a maintained requests 2.x in an isolated environment. Run from this directory. Use a private local volume outside the repository with space monitoring. The public clients use no exchange credentials. No production worker imports these scripts.

~~~sh
python -m pip install "requests>=2.32.5,<3"
python -B archive.py /data/kxbtc inventory
python -B daily.py /data/kxbtc
python -B archive.py /data/kxbtc candles
python -B archive.py /data/kxbtc trades --max-pages 1000
python -B archive.py /data/kxbtc books --samples 60
python -B spot.py /data/kxbtc
python -B measure.py /data/kxbtc
~~~

Use one writer per lane. Inventory walks both market tiers to cursor exhaustion and refreshes the venue cutoff and series terms. Re-run it after a long pause or tier change. Rerun candles for missing minutes, or use --recent-only for the recent tier. The optional daily job prioritizes one deterministic market per UTC day. Put any priority tickers in priority.txt, one per line. Public trades resume at the last committed cursor per endpoint and ticker. Omit the page limit only with adequate storage and supervised rate limits. The trade lane pauses below 10 GiB free. A repeated cursor, changed final label, conflicting trade ID or invalid schema stops that pass. Investigate the source before retrying. Back up a running SQLite database with its backup API, never by copying the main file alone.

The archive stores original API fields in compressed JSON, retrieval times, source URLs, page hashes, progress, open gaps and request/receipt times for REST books. Receipt times do not establish exchange sequence. A batch may omit an archived contract. Retry that ticker individually. Missing minutes remain missing. No queue reconstruction, inferred fill or portfolio replay is supported.

The report is a point-in-time SQLite read. Its complete-minute cohort can overweight recent markets while backfill continues. Separate systematic daily results help expose that bias. Use finalized exchange labels only. Coinbase prices provide contextual basis diagnostics. Inspect reference conflicts and strike-rule mismatches before fitting. The cost screens use a 7% quadratic fee sensitivity per contract before rounding, historical fee exceptions, latency or depth. They are descriptive diagnostics.

Optional private forecasts.json rows are arrays of ticker, version, actual evaluation epoch milliseconds, YES probability, YES and NO ask in USD micros, remaining milliseconds and uncertainty. Supply only original timestamped authenticated decision observations. Exclude retries, stale observations and post-close information. The scorer retains the earliest eligible row per version, market and five-minute interval. It separates contracts chronologically 60/20/20, selects weights on training Brier score, then requires validation Brier and log loss improvements. A favorable holdout alone cannot authorize promotion. Evaluate independent windows and regime coverage before changing parameters.

## Verification from repository root

~~~sh
python3 -B -m unittest discover -s research/strike-v4 -p test_archive.py
node research/strike-v4/run.mjs active-identity
node research/strike-v4/run.mjs test
pnpm run typecheck
pnpm --dir artifacts/api-server run test:strike-recovery-unit
pnpm --dir artifacts/api-server run test:strike-runtime-native
pnpm --dir artifacts/api-server run test:owner-arm-lifecycle
pnpm --dir artifacts/api-server run test:stop-control-safety
pnpm --dir artifacts/api-server run test:warren-runtime-isolation
~~~

The older identity command intentionally reports the frozen research implementation. Use active-identity for this release. Run the paired orders-disabled browser checks and PostgreSQL history and Champion ACK matrix. Verify cash and reserved amounts before and after unchanged ARM, account switches, STOP, restart, a rejected stale authorization, partial-fill recovery, repeated settlement evidence and session exports. Confirm missing archives cannot widen an export.

## Release and rollback

1. Require a separate review of evidence, tests, current main branches, production service routes, executable identities and active approvals. Retain the prior approved artifacts and record the current per-account release and reconciliation state. No live testing is part of this change.
2. Before any separately approved rollout, stop new entries using owner controls, let protective and reconciliation work finish, verify flat positions, zero reservations and matching signed cash, and disarm. Resolve discrepancies from original exchange evidence. Never clear a hold by editing financial rows.
3. After explicit authorization, verify the actual merged commit, active hashes, shared service compatibility, correct account isolation and the single existing order path. Keep duplicate execution services disabled. Validate recorder health independently. Verify deployed bytes and the owner-published frontend. Keep settings and sessions intact.
4. The owner must approve the exact release and saved terms, reconcile and use ARM and START. Monitor confirmed acknowledgments, fill lag, fee variance, open exposure, stale evidence, reconciliation cadence, service leases, decision-log size and net drawdown. Never auto-start on deployment.
5. On any divergence, prevent new orders, preserve recovery, use the existing protective controls where required and reconcile against signed exchange state. Once flat and disarmed, restore the prior compatible backend and UI artifacts under separate approval. Verify their identities and ledger continuity. Never rewind the ledger, delete events, replay an order or carry approval across versions. Leave the account stopped for owner review.
