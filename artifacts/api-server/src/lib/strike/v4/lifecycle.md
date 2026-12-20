# Strike V4 offline order journal

For `strike-quantitative-v4` version `4.0.0` research fixtures only. No API client, signing,
execution permit, worker, database, cash balance, P&L or settlement posting. A `claimed`
result is a simulated event, **never** a reason to transmit an order. `executionAuthority`
is always `NONE`. Local hashes check consistency, not provider authenticity.

## Synchronous API (`./lifecycle`)

- `createLifecycle(dir: string, scope: LifecycleScope): LifecycleState` creates a **new**
  private directory under an existing local parent. Start each independent run flat.
  Never create a replacement on a replay error.
- `clientOrderId(scope: LifecycleScope, intent: OrderIntent): string` hashes strategy ID,
  version, parameter hash, scope and the complete intent. Worker changes do not change it.
- `appendLifecycle(dir: string, scope: LifecycleScope, event: LifecycleEvent): LifecycleResult`
  returns `{state, claimed, cancelClaimed, duplicate}`. Only a new winning `CLAIM` or
  `CANCEL` sets its respective flag. Repeating the same event ID and identical payload,
  even after later events, returns current state with both flags false. Conflicting IDs,
  distinct losing claims, invalid transitions, stale evidence and I/O failures throw.
- `replayLifecycle(dir: string, scope: LifecycleScope): LifecycleState` reads the committed
  prefix, verifies scope and chain, and rebuilds state without issuing any claims.
  Treat returned objects as snapshots, not editable journal inputs.

`LifecycleScope = {accountBinding, policyHash}` uses synthetic lowercase 64-hex digests.
The account binding must uniquely cover tenant, account and subaccount. Use **one**
directory per simulation and scope, shared by all contenders. Use only plain JSON matching
the exported types. Times are simulated integer milliseconds, prices and fees are integer
microdollars (`1_000_000` = $1), `100` centicontracts = 1 contract. Prices (intent, quote
and fills) use 100-micro ticks from 100 through 999,900. Numbers must be safe integers.
No clock or market data is obtained automatically.

```ts
import { createLifecycle, appendLifecycle, type LifecycleScope, type OrderIntent } from "./lifecycle";

function simulate(dir: string, scope: LifecycleScope, intent: OrderIntent, bestOppositeMicros: number) {
  createLifecycle(dir, scope); // once, not on restart
  const worker = { holder: "fixture-worker", fence: 1 };
  const atMs = intent.decisionAtMs;
  appendLifecycle(dir, scope, {
    type: "LEASE", id: "lease-1", atMs, ...worker, expiresAtMs: intent.closeMs + 1_000,
  });
  const { state } = appendLifecycle(dir, scope, {
    type: "PLAN", id: "plan-1", atMs, ...worker, intent,
  });
  return appendLifecycle(dir, scope, {
    type: "CLAIM", id: "claim-1", atMs, ...worker, clientOrderId: state.order!.clientOrderId,
    bookAtMs: atMs, bestOppositeMicros,
  });
}
```

## Transition rules

All events require a stable `id` and nondecreasing `atMs`. `LEASE` sets a strictly newer
positive `fence`, `holder` and exclusive `expiresAtMs`. Except for `STOP`, `KILL` and
`LEASE`, events must name the current unexpired holder and fence. Handoff withdraws
unclaimed plans. Attempted orders become `UNKNOWN`, preserving fills and cancellation history.

1. `PLAN` records a unique `decisionDigest` and fixed terms, one active order at a time.
   Decision time ≤ plan time ≤ claim time < `expiresAtMs`. A 1 ms lifetime permits plan
   and claim at the decision timestamp. `SELL` is reduce-only against the exact held
   market and side. `CLAIM` needs `bookAtMs === atMs` and the executable opposing quote
   **on the chosen side** (ask for BUY, bid for SELL). Neither mode implies fills.
   - `IOC`: a single quote must equal the immutable limit exactly. For multi-level
     sweeps require an ordered ladder starting at that best opposite price and
     ending at the first level covering the quantity, exactly at the limit.
     `engine.admit` recomputes this ladder, checks the decision and original
     receipt time, and journals a synthetic entry reserve with PLAN. It remains
     locked until FLAT. Standalone transition fixtures without reserve data
     are not cash tests. A changed quote requires a fresh decision.
     Expiry is a **claim deadline** no later than market close. Fills
     must be taker (`maker: false`), at or after claim and strictly before market close;
     they can occur after the claim deadline. No resting, cancel claim, repricing or repost.
   - `POST_ONLY_GTC`: passive simulation only. Buy strictly below the ask or sell strictly
     above the bid. Expiry must precede market close. Only maker fills (`maker: true`)
     at or after claim and strictly before quote expiry are accepted. No taker fallback.
2. The durable claim itself enters `UNKNOWN`. A crash, lost response, `ACK` or `UNKNOWN`
   never enables resubmission. ACK binds the fixture order ID only. Use a successor lease
   and complete observations after restart. Absence from a list is not rejection.
3. `TICK` with `stillValuable: false`, expiry, `STOP` for entries, or `KILL` for all orders
   withdraws affected unclaimed plans or sets `order.cancelRequired` for claimed passive
   orders. A claimed IOC remains unresolved until terminal evidence arrives. `STOP` preserves
   protective sells; `KILL` prevents new order claims. Controls latch for the run. For a known passive order,
   `CANCEL` consumes exactly one simulated cancellation. `CANCEL_ACK` and `CANCEL_UNKNOWN`
   do not release exposure. Reconciliation remains possible under either control.
4. `OBSERVE` accepts a complete cumulative `OrderFixture` for the exact client and order.
   Every fixture carries `accountBinding`, `policyHash`, `strategyId`, `version`,
   `parameterHash`, `complete: true` and `observedAtMs` between the previous event time
   and this event. Supply strategy-scoped observations only; never pool other strategies'
   fills. Missing, changed, duplicated, foreign or over-limit fills are refused. Repeated
   cumulative history contributes only its delta, including fills racing cancellation.
   `OPEN` is nonterminal and passive-only. `FILLED` requires the full requested quantity.
   `CANCELED` or `EXPIRED` can report zero or partial fills (including immediate IOC
   expiry). Explicit authoritative `REJECTED` requires a null order ID, no prior order
   ID and no fills. Observations can arrive after close; fill occurrence times still apply.
5. `SETTLE` needs no active order and a `SettlementFixture` matching the exact remaining
   entry, side, market and quantity at or after close. Binary payout must be zero or
   `centicontracts * 10_000` micros. This clears simulated quantity only.
6. After terminal zero exposure, `FLAT` needs a complete `FlatFixture` for
   `state.terminalClientOrderId` with account-wide zero open and unresolved orders,
   zero quantity and zero reserved micros. Do not omit unrelated strategy exposure from
   these totals. Only then does `STRIKE.cooldownMs` start at receipt. A new entry needs
   a never-used decision made after flatness and at or beyond the cooldown, even on the
   same market. No automatic restart, reprice or re-entry.

## Local storage assumptions

Use a trusted, private, hard-link-capable local filesystem (e.g. NTFS), not shared/network
storage. Each writer flushes a unique staging file, then atomically publishes a numbered
slot without replacement. Losers reload and revalidate against the winner. Staging files
are ignored. A second hard link detects deletion of the last acknowledged slot; a crash
before that link still consumes the published claim. Never delete either name or rewrite
the chain. On an uncertain write, replay; never infer non-publication from an exception.
The design targets process restarts, not hostile rewriting, rollback of an entire directory
or guaranteed power-loss durability (notably directory sync on Windows). Keep `revision`
and `head` independently if comparing runs. Replay is linear per append, for small fixtures.

From `artifacts/api-server` with installed dependencies:

```sh
pnpm exec tsc --noEmit --strict --skipLibCheck --target es2022 --module esnext --moduleResolution bundler --types node src/lib/strike/v4/lifecycle.test.ts
pnpm exec esbuild src/lib/strike/v4/lifecycle.test.ts --bundle --platform=node --format=cjs --outfile=src/lib/strike/v4/lifecycle.test.cjs
node --test src/lib/strike/v4/lifecycle.test.cjs
```

The CommonJS test bundle starts independent contenders with `worker_threads`, creates
temporary journals beside itself and removes those journals after testing. The generated
`.cjs` file is disposable.
