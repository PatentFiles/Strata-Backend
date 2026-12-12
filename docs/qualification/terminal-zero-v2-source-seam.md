# Terminal-zero successor: durable boundary implementation and schema seam

This is a review-only, default-off candidate. The SQL is intentionally under docs/qualification, not the migration loader. Nothing is granted to the worker role, and nothing invokes the staged candidate in production. The witness checked at commit must be terminal BLOCKED and explicitly carry executionAuthority NONE. No new order authority or sender is in this candidate.

## What exists

- The candidate puts a durable unique account/market/original-intent slot behind the actual account row lock, worker lease, explicit eligible owner/release/policy and reviewed expiry, fresh committed account digest, and signed terminal-zero evidence matched to the exact original market/order/credential.
- A deferred FK and same-transaction witness constraint require a newly created, non-orderable immutable audit intent. The helper checks these constraints before returning. A failed or absent intent must roll back the claim. SQL revokes public access; review-candidate and role grants are deliberately separate.
- The already-tested scratch concurrency harness proves competing shadow requests can reserve at most one slot; this does not prove an actual second live intent creation is possible under current source rules.

## Concrete existing constraints that prevent a valid positive native successor

1. Migration 0046_strata_direct_entry_source.sql restricts source crossing_key to market_ticker||':first'. The readExact worker also enforces this equality.
2. The composite intent source FK binds direct_source_id, account_id, crossing_key. It does not allow reusing the original source with a different key.
3. v13_production_direct_source_unique additionally prevents reusing the same direct source for a second ENTRY; v13_production_crossing_unique prevents a second ENTRY with the existing per-market crossing key.
4. The pre-intent price-refusal migration’s generation-two allowance requires no prior financial intent and cannot be reused after an actual IOC. The first version of a post-IOC successor should decline cases that already used that route.

## Intended separately reviewed source shape (not implemented)

Keep every existing `BTC15M-TICKER:first` source, receipt and native intent untouched. Introduce a distinct immutable source protocol, e.g. `terminal-zero-successor-v2` with separate source ID and reserved typed key `BTC15M-TICKER:terminal-zero-candidate`. A future reviewed schema should permit that key only for a named predecessor and a verified one-use claim, or store V2 in a separate typed relation and extend the composite intent FK without weakening existing V1 constraints. Never allow arbitrary suffixes or an old source ID with a new key. For example, `first=src-A` and newly sealed `successor=src-B` under the same account/market may qualify once; reusing src-A, a third source, different account/lease/market/policy, old source timestamp, UNKNOWN, or any nonzero fill must keep refusing. Source must include fresh executable book and fee evidence; current decision-log observation is diagnostic, not a trading source. Preserve the existing five-second boundary, stake/price/fee/fence constraints and explicit user controls; both fee paths and concurrency/restart would need exact-worker orders-off verification before considering launch.

