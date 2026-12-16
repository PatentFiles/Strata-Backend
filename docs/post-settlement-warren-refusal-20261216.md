# December 16 live incident: settlement visibility, Warren no-order recovery, history

## Read-only production evidence

The C52/C53 candidate at 17:42:48 UTC bought 27 YES contracts at $0.52.
Recorded purchase gross: $14.04; entry fees: $0.4718; total cost: $14.5118.
The signed settlement credited $27, for $12.4882 realized net profit.
Configured stake was $15. This is one trade, not three trades: qualification,
dispatch observation and the ledger entry share a source ID.

A durable `production_external_cash_mismatch` block was recorded at
17:45:06.990524 UTC. The next reconciliation at 17:45:09.136047 UTC recorded
cash $109.423, zero positions and the new settlement. The entry-gate event
reported `technical_release_not_current`; this generic diagnostic masked
the account's actual accounting hold. The failed poll rolled back and its
full snapshot is unavailable, so its exact endpoint visibility ordering
cannot be reconstructed from retained evidence. Do not assert otherwise.

The C52/C53 account was enrolled in hold-to-settlement. PR #530 independently
addresses balance-first visibility for its sealed class-price direct orders.
This release integrates that reviewed commit. The additional settlement-first
regression found that the existing bounded deferral excluded standard-exit
accounts; the same read-only rollback is now available in both engines
without requiring a particular exit policy.

The Warren account qualified earlier in the same market at 17:32:21.507 UTC.
Its reference offer was $0.52; PREPARE observed $0.53 and correctly refused
before any intent/reservation/order. An immutable native price-refusal receipt
was committed. Later observations stayed at `market_signal_already_emitted`.
This establishes a strategy-latch defect, not permission to raise the limit
or proof Warren would have filled Brady's later quote.

## Implementation

- Preserve the original strict eight-second settlement bound, exact payout
  equality, finality, account identity, financial conservation and rollback.
  No receipt, reserve release or entry authorization on an incoherent poll.
  Unexplained discrepancies, existing holds and expired evidence still fail.
- Integrate #530's tightly scoped balance-first Champion HOLD deferral and
  coarse cash-block diagnostic. Its class-price/identity proof is unchanged.
- Only in the independently versioned Warren runtime, release the local
  emitted-market latch after PREPARE's no-order refusal transaction has
  definitely committed. Match the exact source/candidate object; reset
  crossing history. A fresh qualifying crossing and quote are mandatory.
  Native two-generation source and one-financial-intent constraints remain.
  Failed/ambiguous commits, partial fills, orders and generic errors never
  authorize a retry. Disabled recovery pins cannot consume a new candidate.
- Report failed flat-account evidence before a generic release label.
- Attribute legacy Champion intents from their exact recorded strategy set
  AND hash, never from today's account selection. Explicit bot identities
  take precedence. Screen and CSV use the same scoped projection.
- Frontend: explain recorded entry-gate causes and exact price refusals;
  distinguish unnamed accounts by their existing account suffix; preserve
  historical status, reason codes and financial values.

No price ceiling, stake, owner policy, position size, fee calculation, live
trade, credential, ledger record, database schema or account control is changed.
No paper trading worker or deployment-maintenance workflow is introduced.

## Qualification and rollback

Regressions use disposable native loopback PostgreSQL and offline transports.
New tests reproduce the standard-exit settlement freeze and exercise the
actual Warren-selected worker through committed refusal, new crossing,
exactly one entry, fills, protective exit and restart without replay.
Negative cases retain STOP/KILL, immutable receipts, source/intent uniqueness,
foreign identity, stale evidence, fee and uncertain-outcome safeguards.
Frontend explanation tests and screen/export attribution tests are included.
The required frozen-Warren PG16/PG17 CI matrix includes all new cases.

Merge only after the exact integrated head passes the required checks.
Software merge is not live activation. Recheck worker/position/intent state
and exact deployment SHA separately. Existing accounting holds require the
existing signed recovery path; this release never clears them automatically.
Rollback to the previous verified image with its matching release pins.
There is no migration or financial-record reversal to perform.
