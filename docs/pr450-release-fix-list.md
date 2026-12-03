# PR 450 release fix list

## Saved runtime candidate
- One-sided held-exit depth: accept a usable bid on the held side without bypassing freshness or fee checks.
- Acknowledged entry with a signed fill but temporarily missing order row: recover only from the exact bound order and verified scoped history; otherwise leave new entries blocked.
- Protective evaluation after an entry-grant history read fails: preserve already verified held protection; do not authorize a new entry or bypass failed signed reconciliation, authority renewal, or an uncertain economic commit.
- Owner History: show a scoped exchange acknowledgment, dispatch time and quote ages separately from confirmed fills and accounting. The Wallets display change has its own release.

## Release sequence
1. Use the stopped owner's accounting workflow on the prior settled order. Read back the exact committed accounting receipt, terminal intent, and zero remaining reserve. Do not adopt a prior receipt or delete an unresolved row.
2. Qualify the exact release build in isolated Railway staging with real orders disabled. Across an observed restart and deployment replacement, both fee modes must close one mock position exactly once, open zero new entries, and leave verified flat accounting. Local tests are not Railway evidence.
3. Publish the qualified backend and matching Wallets artifacts through the release gate. Verify the deployed build, signed flat account, and current approvals before presenting owner controls.

## Separate follow-ups
- Durable trace links for live direct sources and child exits, independent of the legacy evaluation ID.
- Measure the tail of protective-exit and entry timing with fresh, priced depth; keep the five-second limit. Distinguish data staleness from exchange rate limits and venue rejection.
- Keep fee-adjusted profit-taking, Warren and stake scaling outside this execution recovery release until independently qualified.
