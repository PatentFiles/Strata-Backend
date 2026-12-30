# STRIKE 4.4.0 | Trade size and payout

## Entry and funds

Keep the existing probability, fee, uncertainty, price ladder, fill and reentry screens. Select the original qualifying limit before sizing up. No new eligibility by sizing alone. The direct, zero-settlement-fee path can add whole contracts at that limit only if stressed value, sweep value and conditional settlement profit all improve. Preserve STOP, exits, partial fills, reconciliation and one-use dispatch.

The loss cap is the existing fractional Kelly budget computed at the stressed limit. An entry at the limit fragmented into hundredths bounds the purchase debit. The quadratic purchase cost is increasing over this price grid and rounding up is monotone. A sale cannot increase that loss because even the minimum fragment returns nonnegative cash after fees. The full exit fee remains locked in custody. There is no credit for a future rebate.

The order quantity must satisfy all of the following.

- Worst fragmented purchase debit at the selected limit fits the loss budget.
- Full reserve including worst entry and exit fees fits the current approved stake and all-in ceiling, available cash, remaining allocation and exposure limits.
- Depth, exchange quantity and per-order limits hold. Only one flat-to-open order is permitted.
- Recheck the locked account policy at reservation and immediately before allowing a BUY. A changed policy cannot authorize the old entry. Protective exits remain available.

This can increase realized downside even with unchanged limits. A higher conditional payout does not establish better realized returns. Stake is a ceiling and follows the saved account policy. It is never a target debit.

## Lower-price observations

One earlier fresh check can follow a flat pass at up to 80 cents when the modeled probability meets 67% and the cost shortfall is within two cents, or when probability is within two percentage points below target and the cost gate clears. Keep the prior one-cent watch elsewhere. Never carry a signal or order into that check. All bands share the same single-account rate floor and ten-second cooldown. Timing may change the subsequent decision in either direction.

Run quote_study.py on the read-only Kalshi archive. From 35,990 settlements and 537,450 minute candles, 33,113 markets had verified terms and outcome labels. The favorite at an ask up to 80 cents with five minutes remaining showed the following settlement differences after modeled direct taker costs and 0.45 cents of friction per contract.

| UTC opening period in 2026 | Quotes | Win rate | Mean difference in cents | Day-clustered SE in cents |
| --- | ---: | ---: | ---: | ---: |
| Jan 13 to Jul 31 | 6,611 | 65.936% | -2.343 | 0.585 |
| Aug 1 to Oct 31 | 3,445 | 65.080% | -3.350 | 0.765 |
| Nov 1 to Dec 30 | 2,275 | 65.626% | -2.802 | 0.975 |

The most recent period is a chronological comparison previously used in research. These results argue against buying by price alone. Candles have no verified queue, size or signal state. No fills are inferred.

The separate payout_recheck.sql screen found 21 of 578 additional price observations and 5 of 32 probability observations cleared both numerical gates at the next priced check within four seconds. Only four of these transitions were on 4.3. Checks repeat within markets and can include held positions. These results establish neither causal timing gains nor profitability. Compare future independent markets by realized net, drawdown, execution lag, partial fills and fee variance. A daily profit floor cannot be inferred.

## Release checks

Use the 4.3 archive and strategy test commands, the native STRIKE runtime and decision-history suites, and paired isolated onboarding. Confirm exact release identity, health and no unresolved custody before owner activation. No automatic approval or startup. For rollback, prevent new entries, allow protection and reconciliation to finish, verify flat exposure, then revert through the tested release process. Preserve all receipts, balances and approved settings.
