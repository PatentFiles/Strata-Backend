# Champion side reversal • offline comparison

This research tool compares the recorded direction with the opposite buy side on **the same cohort of original qualifying signals**. It does not discover signals missed by the original classifier. No service or worker imports it. There is no order path, credential input, or runtime flag for live reversal.

1. Supply a de-identified, owner-scoped export on stdin. Prove the source, account, release, clock and market bindings privately before export. Every row must be a fresh qualified observation linked to one prepared entry. Never include IDs, authorization data or raw venue payloads other than the public market ticker. The schema excludes the original fill, profit and outcome.
2. Evaluate the existing Champion classifier with the original buffer, velocity and two offers. Reject a source, side, class or offer mismatch. Keep the original class and quantity. For the comparison, an UP observation maps to a NO purchase and DOWN maps to YES. Price that side from its actual signal offer and the complement of the selected-side bid at preparation. Complementing the selected ask would remove the spread.
3. Require the same sealed limit without widening it. An entry without class repricing is also bounded by the new reference. The top level must cover the whole quantity. An incomplete top level is inconclusive even when deeper levels may exist. Check gross against the recorded stake and aggregate debit against the retained cash budget. The hypothetical fee uses the standard quadratic formula and a single combined debit rounded up on the original cash lattice. It is not an issuer decision or an actual fee.
4. After screening the entire batch, join each market outcome once. The hypothetical net assumes a full fill at the preparation price and a hold to settlement, including on positions that actually exited early. A missing or ineligible snapshot is left unpriced. No original send, recovery, fill or settlement is assumed to transfer to a different side.

The study stops at preparation for executable evidence. Clock checks use the latest available preparation read timestamp. That timestamp is not necessarily read completion. No synthetic order is sent. Signal classification, dry comparison and settlement arithmetic can be tested without a venue. A missing timed book or queue position cannot be replaced with an older price. An execution claim would require separately verified timing, depth, fill, authority and accounting evidence.

## Local reproduction

Use Node 24, the frozen workspace dependencies, an empty environment and an OS sandbox denying network access. From the checkout root, put build output in an empty private directory outside the checkout. Never commit source data, results or build artifacts.

```sh
out=$(mktemp -d)
artifacts/api-server/node_modules/.bin/esbuild research/champion-side-replay/{stdin,replay.test}.ts --bundle --platform=node --outdir="$out" --out-extension:.js=.cjs --metafile="$out/imports.json"
node --permission --no-addons --allow-fs-read="$out" "$out/replay.test.cjs"
STRATA_OFFLINE_ORDERS_DISABLED=true node --permission --no-addons --allow-fs-read="$out" "$out/stdin.cjs" < "$PRIVATE_INPUT"
```

Input is a JSON object with exactly two arrays, `rows` and `outcomes`. Each row follows the positional `columns` export. Outcomes are unique [ticker, YES or NO] pairs. Prices use 1/10,000 dollars, book quantities use hundredths, requested quantity is whole contracts, budgets are cents, and clocks are milliseconds. All returned monetary amounts are in USD millionths. A result of `snapshot_only` never means submitted or filled. See the synthetic row in `replay.test.ts`.

## Opposite purchase after the original local checks

The separate `afterGate.ts` switch implements UP → buy NO and DOWN → buy YES **on paper**. It keeps the original BTC direction, trigger, class and reference as observed. It does not flip the market result or rewrite a position. It never submits an original order to find out whether it would fill.

The input to `gated-stdin.ts` is a JSON object with `rows` as above and exactly one of these arrays, in the same order:

* `checks` is for prospective simulation. An `ORIGINAL_REFUSAL` or `UNKNOWN` produces no choice. Only `ORIGINAL_PASS` can reach the paper planner. It requires a final paired observation and the original ask as of the decision. It rejects any post-attempt marker.
* `gates` is for historical diagnosis. Preserve every `PROVEN_NOT_POSTED` as a skip. A recorded `POST_ATTEMPT` is only a retrospective proxy for passing local gates. Include attempts that later received zero contracts. Missing evidence is `UNKNOWN`. This cannot recreate which side the exchange would have filled.

Each item has exactly `ticker, evaluatedMs, gate, admissionMs, originalAsk, final`. For prospective inputs, admissionMs denotes the local decision clock before sending anything. For historical inputs use the retained admission clock, never the response time. A refusal or unknown requires null admissionMs and final. Use null for any unavailable historical ask, clock or final frame. The original ask is in ticks. The final frame is the unmodified OBSERVED FINAL_MARKET_READ from pairedBooksV1.final. The exporter must verify owner, account, release, intent, market and source before removing private data. An unbound frame is unavailable. The file format cannot attest that export process.

The switch only accepts unique markets and never accepts ACK, fill or settlement labels. `snapshotSide` describes a preparation comparison. Only `selectedSide` on a `paper_depth_only` result passes the full simulation. An old signal, contradictory book, incomplete price ladder or unaffordable full quantity cannot produce that result. Neither result predicts a fill. The original read-only planner uses the stricter of the class, stored limit and applicable reference, with independent reversed book depth and one modeled debit at the marginal limit. The comparative fee is not an authenticated fee or risk approval.

From the same network-denied workspace as above, run these additional checks and read an owner-scoped input file.

```sh
dir=research/champion-side-replay
artifacts/api-server/node_modules/.bin/esbuild "$dir"/{gated-stdin.ts,afterGate.test.ts,capture.test.mjs} --bundle --platform=node --alias:@workspace/v13-strategy=./lib/v13-strategy/src/index.ts --outdir="$out" --out-extension:.js=.cjs
node --permission --no-addons --allow-fs-read="$out" "$out/afterGate.test.cjs"
node --permission --no-addons --allow-fs-read="$out" "$out/capture.test.cjs"
STRATA_OFFLINE_ORDERS_DISABLED=true node --permission --no-addons --allow-fs-read="$out" "$out/gated-stdin.cjs" < "$PRIVATE_GATED_INPUT"
```

Keep the output fixed before attaching any outcomes. Only the historical preparation-only estimate can be calculated from incomplete final books. A missing paired read remains unknown. This variant has no worker import or dispatch permission. The current Champion final check requires the request side to equal its source direction. A real policy change would require separate release review and approval binding the new side choice to its own source, pricing, risk and final checks. Never relabel an existing approved source or fee proof.
