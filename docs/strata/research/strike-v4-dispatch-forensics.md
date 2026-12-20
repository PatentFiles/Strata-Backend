# STRIKE V4 unresolved DISPATCHED intents

Read-only investigation. No order was resent. No production financial record was changed.

Each row is a reduce-only IOC exit with state `DISPATCHED`, `terminal=false`, no exchange order id, zero fills and zero reserved micros. The parent entry filled. The market later finalized. The account position is flat. Ledger events for these markets are the parent fill and the parent settlement only.

| Intent | Account | Market | Dispatch UTC | Market result | Local exchange id |
| --- | --- | --- | --- | --- | --- |
| 60c26aba-437d-4695-9248-ac238e9efabc | strata-account-2e3180472d83df50f13ce7f9 | KXBTC15M-26NOV251345-45 | 2026-11-25 18:39:07.898 | no | absent |
| b34b4059-27ce-4894-a160-989815657ec9 | strata-account-1663464183a1c84ffb0c299e | KXBTC15M-26NOV271745-45 | 2026-11-27 22:44:33.297 | yes | absent |
| 1b44385a-3ace-4af9-86ae-2100064cf6f9 | strata-account-1663464183a1c84ffb0c299e | KXBTC15M-26NOV290545-45 | 2026-11-29 10:31:36.778 | no | absent |
| f42359de-b343-4b74-9836-55535a3af442 | strata-account-2e3180472d83df50f13ce7f9 | KXBTC15M-26NOV300330-30 | 2026-11-30 08:19:43.708 | no | absent |
| 94e68738-d3b5-4b07-8dfc-bb10478ef59a | strata-account-2e3180472d83df50f13ce7f9 | KXBTC15M-26NOV301845-45 | 2026-11-30 23:33:31.419 | yes | absent |
| abd3f619-fe8c-4a47-bb02-b4d7d60873c2 | strata-account-2e3180472d83df50f13ce7f9 | KXBTC15M-26DEC010115-15 | 2026-12-01 06:01:36.772 | no | absent |
| 7852627c-36b5-499d-8435-a634f6d93677 | strata-account-1663464183a1c84ffb0c299e | KXBTC15M-26DEC131900-00 | 2026-12-13 23:45:28.892 | no | absent |

Working classification: stale dispatched exit with no persisted exchange acknowledgment. Rechecked 2026-12-20: all seven rows remain `DISPATCHED`, nonterminal, zero fills, no exchange order id. Both accounts are flat with zero reserved micros. Authenticated Kalshi client-order lookup was not completed from this workstation because the owner signing material is vault-held and was not extracted. The INDEX2 process key is not the owner key for these accounts.

## Recovery plan requiring separate authorization

1. For each client order id `v13p-<intent>`, perform an authenticated read-only Kalshi order and fill lookup.
2. If the exchange has no order, no fill and no resting quantity, and the market is finalized with a flat position, an authorized reconciliation may mark the intent terminal with reason `ACK_ABSENT_AFTER_FINAL_SETTLEMENT`.
3. Do not resend the exit. Do not change cash, reservations or settlement amounts. Do not delete the intent or its history.
4. If the exchange shows a fill or resting order, stop and reconcile that exchange record before any local state change.

Proposed terminal-state corrections, not applied:

| Intent | Proposed state if exchange confirms no order, no fill, finalized market, flat position |
| --- | --- |
| 60c26aba-437d-4695-9248-ac238e9efabc | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| b34b4059-27ce-4894-a160-989815657ec9 | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| 1b44385a-3ace-4af9-86ae-2100064cf6f9 | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| f42359de-b343-4b74-9836-55535a3af442 | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| 94e68738-d3b5-4b07-8dfc-bb10478ef59a | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| abd3f619-fe8c-4a47-bb02-b4d7d60873c2 | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |
| 7852627c-36b5-499d-8435-a634f6d93677 | TERMINAL, reason ACK_ABSENT_AFTER_FINAL_SETTLEMENT |

These proposals are not exchange-confirmed. Do not apply them without authenticated Kalshi history and separate authorization. Cash, reservations and settlements stay unchanged.
