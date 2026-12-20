# STRIKE V4 unresolved DISPATCHED intents

Read-only investigation. No order was resent. No production financial record was changed.

Each row is a reduce-only IOC exit with state `DISPATCHED`, `terminal=false`, no exchange order id, zero fills and zero reserved micros. The parent entry filled. The market later finalized. The account position is flat.

Authenticated lookup used each account's vault-backed restricted owner credential, fingerprint-matched to that account, on subaccount 1 and exchange index 2. The INDEX2 process key was not used. Current and historical order and fill pages completed for every market. The only exchange order and fill on each market belong to the parent entry client order id. The exit client order id is absent from current orders, historical orders, current fills and historical fills.

| Intent | Account | Owner | Market | Exit client order id | Parent client order id | Parent exchange order | Market result | Exit order or fill |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 60c26aba-437d-4695-9248-ac238e9efabc | strata-account-2e3180472d83df50f13ce7f9 | 1ebcd351-f56c-422b-9283-aeec7cfbffab | KXBTC15M-26NOV251345-45 | v13p-60c26aba-437d-4695-9248-ac238e9efabc | v13p-c74d2e00-23c0-4ffc-aff2-03cecfb6c630 | 01a21400-e648-7d4e-8957-5efaf5fe6d0a | no | absent |
| b34b4059-27ce-4894-a160-989815657ec9 | strata-account-1663464183a1c84ffb0c299e | ba4f2a6b-4e9b-4ef0-8ca3-eca60ab8855f | KXBTC15M-26NOV271745-45 | v13p-b34b4059-27ce-4894-a160-989815657ec9 | v13p-cad4f149-78d6-45e3-b4c9-649cb1695ee6 | 01a21f2e-6d10-7044-84fb-3f274f54af5f | yes | absent |
| 1b44385a-3ace-4af9-86ae-2100064cf6f9 | strata-account-1663464183a1c84ffb0c299e | ba4f2a6b-4e9b-4ef0-8ca3-eca60ab8855f | KXBTC15M-26NOV290545-45 | v13p-1b44385a-3ace-4af9-86ae-2100064cf6f9 | v13p-f470cd28-0b9e-4ffc-8981-0b569928cf4c | 01a226da-f6f0-7ba6-b1ea-bcbf9f54cc4e | no | absent |
| f42359de-b343-4b74-9836-55535a3af442 | strata-account-2e3180472d83df50f13ce7f9 | 1ebcd351-f56c-422b-9283-aeec7cfbffab | KXBTC15M-26NOV300330-30 | v13p-f42359de-b343-4b74-9836-55535a3af442 | v13p-11ce811f-9dc9-44e7-a4d1-30cc2c644a59 | 01a22b86-b450-7f68-bc3b-46fd19c4a6a3 | no | absent |
| 94e68738-d3b5-4b07-8dfc-bb10478ef59a | strata-account-2e3180472d83df50f13ce7f9 | 1ebcd351-f56c-422b-9283-aeec7cfbffab | KXBTC15M-26NOV301845-45 | v13p-94e68738-d3b5-4b07-8dfc-bb10478ef59a | v13p-29d7bc2f-778d-4ac3-a1d0-d580078b7b77 | 01a22ece-51b8-7aeb-952a-28efb3be8f6a | yes | absent |
| abd3f619-fe8c-4a47-bb02-b4d7d60873c2 | strata-account-2e3180472d83df50f13ce7f9 | 1ebcd351-f56c-422b-9283-aeec7cfbffab | KXBTC15M-26DEC010115-15 | v13p-abd3f619-fe8c-4a47-bb02-b4d7d60873c2 | v13p-f7cb5fb3-68e8-4903-b80d-42d7efa21442 | 01a23031-6fe0-7a56-a9fb-d2f8f4a2b046 | no | absent |
| 7852627c-36b5-499d-8435-a634f6d93677 | strata-account-1663464183a1c84ffb0c299e | ba4f2a6b-4e9b-4ef0-8ca3-eca60ab8855f | KXBTC15M-26DEC131900-00 | v13p-7852627c-36b5-499d-8435-a634f6d93677 | v13p-069561c5-50fa-475d-acc8-e9d240142802 | 01a271cb-f650-71b7-88df-38ec20471921 | no | absent |

## Recovery proposal, not applied

For each intent, the evidence supports a later authorized terminal correction to `ACK_ABSENT_AFTER_FINAL_SETTLEMENT`:

- owner fingerprint matched
- current and historical order and fill pages completed
- exit client order id absent
- the only market order and fill are the parent entry
- market status finalized
- account position flat
- local fills remain zero and reserved micros remain zero

Do not resend the exit. Do not change cash, reservations or settlement amounts. Do not delete the intent or its history. Production financial writes remain separately unauthorized.
