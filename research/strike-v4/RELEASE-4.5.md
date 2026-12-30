# STRIKE 4.5.0 execution review

## Reproduce an incident

Join each original entry source to its account, market, exact decision and ledger intent. Check the stored strategy, parameter and implementation digests. With the corresponding checkout, run the pure evaluator on the sealed snapshot, including the original clocks and fees. Require equality of the intent and recorded economics before comparing releases. Multiple signal, dispatch and recovery rows do not imply multiple fills.

For each exit compare the logged fee-adjusted sale estimate, held value, uncertainty, advantage and threshold at decision time. Use actual signed fills for realized amounts. A zero-fill cancellation has no proceeds. Use the official terminal result for any unsold quantity. An alternate quote, evaluation schedule or subsequent fill cannot be recovered from a decision log.

## Review findings

Seventeen native entry decisions reproduced. On the same four losing entry snapshots 4.3 and 4.4 selected the same sides and limits. One 4.4 order gained one contract. The decision timing hint in 4.4 prevents claiming identical wall-clock outcomes. The three losing sales were driven by the shared exit rule. The fourth position expired on the losing side.

The 4.5 changes below are hypotheses. The incident informed the design and cannot serve as an independent validation. On the same inputs all five earlier winning entries still qualify. One losing entry and one unfilled order no longer qualify. All eight sell signals from the loss sequence fall below the revised threshold using the recorded comparisons. Future depth and fills are unknown.

An earlier sensitivity check used 20 markets with an old sell signal in the available observations. It screened the first qualifying quoted entry, then compared the first eligible sale at one-contract depth, using the recorded probability, uncertainty, fees and friction assumptions. Twelve first exits were unchanged. Five changed to a higher later quote. Three lost a qualifying sale altogether, including two contracts that settled worthless. This sparse sample has no queue or fill reconstruction. Delayed sales can increase losses.

## Behavioral boundaries

- Before averaging, undo only the last favorable benchmark change at fixed volatility and remaining time. Require positive marginal value under this perturbation after the usual fees, fill, latency and repeat-entry costs. Do not modify observed settlement samples.
- Retain normal base sizing. Expand only if the uncertainty-adjusted probability still meets the original target. The current fee-inclusive stake, loss budget, reserves and free cash remain binding.
- Compare full-depth sale cash after fees with the remaining position basis. Before the last minute, a discretionary sale at or below basis must beat the full upper hold sensitivity plus the ordinary buffer. A strong exit can still sell below cost. Preserve the original protective STOP, timing and depth rules. Check quantity and basis under the position lock.
- A valid book that expires during the final send check remains blocked. After durable proof of no POST and release of its reservation, one cooldown-limited fresh cycle may run sooner. No order retry, new price tolerance or stale-data exception is introduced.
- Missing historical diagnostics remain absent. Never infer realized gains or losses from the model or the stake.

## Validation and rollback

Run the STRIKE test runner, workspace typecheck, native disposable PostgreSQL runtime and history suites, recovery, owner lifecycle and paired isolated browser acceptance. Review changes in holding time, missed loss-reducing sales, actual fees, partial fills and net results on unseen markets. No profitability claim follows from these checks.

For rollback, stop new exposure through the existing owner controls and reconcile any outstanding orders and positions. Revert this release via a reviewed change with the same test gates. Preserve historical digests and ledger events. Do not replace authorizations, rewrite fees, or auto-start an account.
