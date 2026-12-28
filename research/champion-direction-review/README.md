# Direction comparison and separate policy review

This folder contains two **orders-disabled** evaluations. Neither is imported by the worker. They do not change a classifier, strategy hash, active policy, account, order, price, seal, lease, approval, recovery path or execution permission.

## What the comparison measures

1. Replay the recorded qualified source. Preserve the observed UP or DOWN, class, price on each side and crossing clock. Treat the proposed purchase as a separate field. A YES ask consumes the NO bid and a NO ask consumes the YES bid. Never complement the other ask.
2. Freeze all four category choices before checking the book. In order, the categories are SCOUT UP, SCOUT DOWN, CONFIRM UP and CONFIRM DOWN. Each permits Y for a YES comparison, N for a NO comparison or S to skip. This gives exactly 81 fixed mappings. YNYN is unchanged and NYNY is opposite. The experiment does not tune numeric thresholds, change the strategy, extrapolate a missing ladder, or optimize on outcomes.
3. Reuse the original quantity, fresh-source checks, limit and modeled fee lattice from the replay. The pure planner checks the selected top level at the measured price. The limit stress assumes the same entire quantity at the sealed price and is omitted if it cannot fit. Neither a screen nor a stress proves availability, fee authorization or a fill. The fee is estimated as a single aggregate fill.
4. Keep the output immutable before joining market results. For a held-to-resolution comparison, subtract the modeled debit in millionths of a dollar from quantity × 1,000,000 for the winning side or zero for the losing side. Keep skipped or unpriced legs distinct. Separately report the common set where both sides can be priced. A comparison of original submissions is selected by original-side checks. A comparison of original fills also selects on later execution and cannot be used prospectively.

## Opposite after original admission

The independent prospective definition is `CHAMPION_OPPOSITE_AFTER_LOCAL_PASS_RESEARCH_V1`. Its review digest is `2bfeac1962e4a0586511f21ad04a11b63a36f7528a36e81ae9a3bdad3b35d951`. Its definition cannot be substituted by either preparation mapping or a saved live policy. It does not issue a permission. The digest identifies the exact research terms, not trusted provenance or owner consent.

The candidate preselects the comparison from signal-only inputs. The bound observer and planner from the previous review require both original clock checks with the same attempt, policy, original price, book, quantity and cash scope as verified by the private export. An original refusal stays out. Missing evidence is unknown. No submit or fill label is a valid gate. A positive observation records the opposing side on paper only. The public market data and any identity bindings must already have been verified by the trusted exporter. Never make up an observation to fill a missing record.

A future live proposal would be a separate execution release. The current stored request and held position must match the signed order and settlement. A late side mutation would break that invariant. A live proposal would have to preserve the observed crossing, bind the chosen contract to distinct owner-approved terms before reservation, obtain its own independent price, fee and cash evidence, validate the same policy and chosen side through final authorization and reconciliation, and preserve all stop and duplicate controls. A change of release SHA alone is not approval. This review changes none of those checks.

## Reproduction

Use Node 24 and the frozen workspace compiler in a disposable private directory with the network disabled, no credentials and no connected database. From the checkout root run the following. Never commit data or generated output.

```sh
set -eu
umask 077
dir=research/champion-direction-review
out=$(mktemp -d)
artifacts/api-server/node_modules/.bin/esbuild "$dir"/compare.ts "$dir"/review-stdin.ts "$dir"/check.test.ts "$dir"/test-review.ts --bundle --platform=node --alias:@workspace/v13-strategy=./lib/v13-strategy/src/index.ts --outdir="$out" --out-extension:.js=.cjs --metafile="$out/imports.json"
export STRATA_OFFLINE_ORDERS_DISABLED=true
node --permission --no-addons --allow-fs-read="$out" "$out/check.test.cjs"
node --permission --no-addons --allow-fs-read="$out" "$out/test-review.cjs"
node --permission --no-addons --allow-fs-read="$out" "$out/compare.cjs" < "$PRIVATE_ORDERED_ROWS" > "$out/fixed.json"
node --permission --no-addons --allow-fs-read="$out" "$out/review-stdin.cjs" --terms
node --permission --no-addons --allow-fs-read="$out" "$out/review-stdin.cjs" < "$PRIVATE_BOUND_INPUT" > "$out/review.json"
```

For the preparation matrix, pass just the array of positional rows in `../champion-side-replay/replay.ts` order. Each market must have one strictly chronological observation in this study. For the prospective interface, pass exactly `termsDigest`, `rows`, and `checks` as described in the linked comparison README. Scope and diagnostic coverage are separate from actual financial authorization. A missing observation remains missing. Never publish identifiers, private exports, balances or results here.
