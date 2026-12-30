import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { feeTermsDigest, fillCash } from "../../warren-value/v3/fees";
import type { Exchange, Fill, Identity, MarketEvidence, Request, Snapshot as ExchangeSnapshot } from "../../v13-production/types";
import { wireClientOrderId } from "./wire";
import { evaluate, type Snapshot } from "./engine";
import { MemoryStrikeCustody } from "./memoryCustody";
import { matchDispatchHistory, proposeFromHistory } from "./dispatchHistory";
import { classifyCustodyObligation, classifyDispatchedIntent, proposeTerminalCorrection, recoveryBackoffMs } from "./recovery";
import type { StrikeCycleResult } from "./runtime";
import type { Snapshot as StrikeSnapshot } from "./engine";
import { strikeIsolatedExecution } from "./activation";
import { selectStrikeStrategy, STRIKE_SELECT_CONFIRM } from "./selection";
import { acceptWorkerBrti, appendBrtiTick, bookFrame, fetchPublicMarket, settlementWindowComplete } from "./marketFeed";
import { digest, PARAMETER_HASH } from "./spec";
import { beginPublicMetadataRead } from "../../strata/publicMetadataReadRateLimit";
import { createEntryMetadataSnapshot } from "../../strata/entryMetadataSnapshot";
import { startStrikeRuntimeIfAuthorized, startStrikeWorker, stopStrikeWorker, strikeNextWait } from "./worker";
import { ingestStrikeLiveBrti, resetStrikeLiveBrtiBuffer } from "./liveBrtiBuffer";

const closeMs = Date.UTC(2026, 11, 19, 19, 30), openMs = closeMs - 900_000;
const ticker = "KXBTC15M-26DEC191930-30", implementation = digest("fixture");
const scope = { accountBinding: digest("fixture-owner"), policyHash: digest("policy") };
const identity: Identity = { subaccount: 1, exchangeIndex: 2, keyFingerprint: "b".repeat(64) };

function fixture(spot = 100100, left = 90): Snapshot {
  const nowMs = closeMs - left * 1000;
  const terms = { market: ticker, openMs, closeMs, targetUsd: "100000.00", source: "CF_BRTI",
    roundDigits: 2, comparison: "greater_or_equal", windowMs: 60000,
    rulesDigest: digest("rules"), tickMicros: 100 } as const;
  const fees = { version: "WV3_FEE_EVIDENCE" as const, market: ticker, accountBinding: scope.accountBinding,
    verifiedAtMs: nowMs, validUntilMs: nowMs + 5000, scheduleDigest: digest("schedule"),
    marketMetadataDigest: digest(terms), precision: "DIRECT_0_0001" as const, makerRatePpm: 0,
    takerRatePpm: 70000, settlementFeeMicrosPerHundredth: "0" };
  const scenario = { fillPpm: 900000, queueHaircutPpm: 0, adverseMicros: 1000,
    latencyMicros: 1000, cancellationRiskMicros: 0 };
  const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500000 } };
  return {
    scope, market: { terms, status: { market: ticker, state: "active", result: null,
      readStartMs: nowMs, observedMs: nowMs, receivedMs: nowMs }, discovery: null,
      settlement: { market: ticker, openMs, closeMs, nowMs, targetUsd: terms.targetUsd,
        reference: "BRTI_1HZ", officialTermsDigest: digest(terms),
        ticks: Array.from({ length: 121 }, (_, i) => {
          const t = nowMs - (120 - i) * 1000;
          return { sourceAtMs: t, receivedAtMs: t, priceUsd: String(spot) };
        }),
        window: left >= 60 ? null : { startMs: closeMs - 60000, closeMs, sourceAtMs: nowMs,
          receivedAtMs: nowMs, averageUsd: String(spot), count: 60 - left, status: "PROVISIONAL" } },
      frames: [{ connection: "fixture", receivedAtMs: nowMs, updateIntervalMs: 0,
        frame: { sid: 1, seq: 1, type: "orderbook_snapshot", msg: { market_ticker: ticker,
          clock: 1, ts_ms: nowMs, yes_dollars_fp: [["0.5900", "20"]],
          no_dollars_fp: [["0.4000", "1.5"], ["0.3900", "8.5"], ["0.0100", "10"]] } } }],
    },
    risk: { ...scope, observedMs: nowMs, receivedMs: nowMs, cash: "1000000000", equity: "1000000000", reserved: "0",
      stakeLimit: "20000000", allocationRemaining: "20000000", marketRisk: "0", correlatedRisk: "0",
      exchangeRemaining: 100, stop: false, kill: false, unresolved: 0, reconciled: true, held: null },
    costs: { receivedMs: nowMs, fees: { ...fees, termsDigest: feeTermsDigest(fees) }, friction: { YES: friction, NO: friction },
      feeClass: "quadratic", multiplier: 1, override: false },
    assumptions: { observedMs: nowMs, receivedMs: nowMs, sha256: digest({ YES: friction, NO: friction }) },
  };
}

class FixtureExchange implements Exchange {
  mode: "SIMULATION" | "LIVE" = "SIMULATION";
  posts: Request[] = [];
  throwPost = false;
  fillOnSubmit = true;
  partial = false;
  now = closeMs - 90_000;
  cash = 1_000_000_000n;
  orders: ExchangeSnapshot["orders"] = [];
  fills: Fill[] = [];
  settlements: ExchangeSnapshot["settlements"] = [];
  positions: ExchangeSnapshot["positions"] = [];
  fees: Snapshot["costs"]["fees"];
  constructor(fees: Snapshot["costs"]["fees"]) { this.fees = fees; }
  async market(): Promise<MarketEvidence> { throw new Error("unused"); }
  async snapshot(): Promise<ExchangeSnapshot> {
    return { identity, observedAtMs: this.now, authenticated: true, complete: true, historyFromMs: 0,
      cashMicros: String(this.cash), cashExact: true, orders: structuredClone(this.orders), fills: structuredClone(this.fills),
      settlements: structuredClone(this.settlements), positions: structuredClone(this.positions), unexplainedCashActivity: false };
  }
  async submit(request: Request, finalCheck: () => Promise<void>) {
    await finalCheck();
    this.posts.push(structuredClone(request));
    if (this.throwPost) throw new Error("simulated_timeout_after_acceptance");
    const orderId = `order-${request.clientOrderId}`;
    const quantity = request.action === "BUY" ? String((this.partial ? request.contracts! / 2 : request.contracts!) * 100) : request.quantityHundredths!;
    if (this.fillOnSubmit) this.fill(request, quantity, orderId);
    else this.orders.push({ orderId, request, filledHundredths: "0", terminal: true });
    return { orderId };
  }
  async cancel() {}
  fill(request: Request, quantity: string, orderId = `order-${request.clientOrderId}`) {
    const cash = fillCash(this.fees, "IOC", request.action, request.limitMicros, Number(quantity));
    const gross = String(BigInt(quantity) * BigInt(request.limitMicros) / 100n);
    const fee = String(BigInt(cash.cashMicros) - (request.action === "BUY" ? BigInt(gross) : 0n) + (request.action === "SELL" ? BigInt(gross) - BigInt(cash.cashMicros) : 0n));
    const fill: Fill = { id: randomUUID(), orderId, clientOrderId: request.clientOrderId, market: request.market,
      side: request.side, action: request.action, quantityHundredths: quantity, priceMicros: request.limitMicros,
      grossMicros: gross, feeMicros: request.action === "BUY" ? String(BigInt(cash.cashMicros) - BigInt(gross)) : String(BigInt(gross) - BigInt(cash.cashMicros)),
      occurredAtMs: this.now };
    void fee;
    this.fills.push(fill);
    this.orders.push({ orderId, request, filledHundredths: quantity, terminal: true });
    this.cash += request.action === "BUY" ? -BigInt(cash.cashMicros) : BigInt(cash.cashMicros);
    const pos = this.positions.find(item => item.market === request.market && item.side === request.side);
    const next = BigInt(pos?.quantityHundredths ?? "0") + (request.action === "BUY" ? BigInt(quantity) : -BigInt(quantity));
    if (pos) pos.quantityHundredths = String(next);
    else this.positions.push({ market: request.market, side: request.side, quantityHundredths: String(next) });
    this.positions = this.positions.filter(item => item.quantityHundredths !== "0");
  }
}

function authorize() {
  process.env.NODE_ENV = "test";
  process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
  process.env.STRATA_STRIKE_V4_MEMORY_CUSTODY = "true";
}

test("disabled production refuses reservation, dispatch and worker startup", async () => {
  delete process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION;
  delete process.env.STRATA_STRIKE_V4_MEMORY_CUSTODY;
  const x = fixture();
  const custody = new MemoryStrikeCustody(1_000_000_000n);
  const exchange = new FixtureExchange(x.costs.fees);
  const result = await runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    holder: "worker", fence: 1, fees: x.costs.fees, env: { NODE_ENV: "production" } });
  assert.equal(result.reason, "STRIKE_LIVE_DISABLED");
  assert.equal(result.reserved, false);
  assert.equal(exchange.posts.length, 0);
  assert.equal(startStrikeWorker("worker", { NODE_ENV: "production" }).started, false);
});

test("authorized isolated lifecycle reserves, submits once, fills, exits and settles", async () => {
  authorize();
  const started = startStrikeWorker("worker");
  assert.equal(started.started, true);
  const x = fixture();
  const decision = evaluate(x, implementation);
  assert.equal(decision.intent?.action, "BUY");
  assert.match(wireClientOrderId(scope, decision.intent!), /^v13p-[a-f0-9-]{36}$/);
  const custody = new MemoryStrikeCustody(1_000_000_000n);
  const fence = custody.start("worker");
  const exchange = new FixtureExchange(x.costs.fees);
  const entry = await runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    holder: "worker", fence, fees: x.costs.fees });
  assert.equal(entry.reconciled, true);
  assert.equal(entry.ordersSubmitted, 1);
  assert.equal(exchange.posts.length, 1);
  assert.ok(custody.openPosition());
  assert.ok(custody.cashMicros < 1_000_000_000n);
  const held = custody.openPosition()!;
  x.risk.held = { ...scope, strategyId: "strike-quantitative-v4", parameterHash: PARAMETER_HASH,
    market: ticker, side: held.side, centicontracts: Number(held.quantity) };
  x.risk.marketRisk = String(held.basis);
  x.risk.cash = String(custody.cashMicros);
  x.risk.reserved = String(custody.reservedMicros);
  const exitDecision = evaluate(x, implementation);
  if (exitDecision.intent?.action === "SELL") {
    const exit = await runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
      holder: "worker", fence, fees: x.costs.fees, parentId: held.id });
    assert.equal(exit.submitted, true);
  }
  if (custody.openPosition()) {
    const pos = custody.openPosition()!;
    const payout = pos.side === "YES" ? pos.quantity * 10_000n : 0n;
    exchange.settlements.push({ id: "settle-1", market: ticker, side: pos.side, result: pos.side,
      quantityHundredths: String(pos.quantity), payoutMicros: String(payout), feeMicros: "0", occurredAtMs: exchange.now });
    exchange.cash += payout;
    exchange.positions = [];
    custody.applySnapshot(await exchange.snapshot());
  }
  assert.equal(custody.openPosition(), null);
  assert.equal(custody.reservedMicros, 0n);
  stopStrikeWorker("worker");
});

test("ambiguous acknowledgment is not resent and a second claim is refused", async () => {
  authorize();
  const x = fixture();
  const custody = new MemoryStrikeCustody(1_000_000_000n);
  const fence = custody.start("worker");
  const exchange = new FixtureExchange(x.costs.fees);
  exchange.throwPost = true;
  exchange.fillOnSubmit = false;
  const first = await runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    holder: "worker", fence, fees: x.costs.fees });
  assert.equal(first.reason, "ACK_UNKNOWN");
  assert.equal(exchange.posts.length, 1);
  await assert.rejects(() => runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    holder: "worker", fence, fees: x.costs.fees }), /unresolved_intent/);
  assert.equal(exchange.posts.length, 1);
});

test("partial fill keeps the owned quantity and stale fence cannot dispatch", async () => {
  authorize();
  const x = fixture();
  const custody = new MemoryStrikeCustody(1_000_000_000n);
  const fence = custody.start("worker");
  const exchange = new FixtureExchange(x.costs.fees);
  exchange.partial = true;
  const result = await runStrikeMemoryCycle({ snapshot: x, implementationHash: implementation, custody, exchange, identity,
    holder: "worker", fence, fees: x.costs.fees });
  assert.equal(result.reconciled, true);
  assert.ok((custody.openPosition()?.quantity ?? 0n) > 0n);
  custody.start("other");
  assert.throws(() => custody.assertFence("worker", fence), /fence/);
});

test("STOP blocks entries and KILL blocks every new reservation", async () => {
  authorize();
  const x = fixture();
  const custody = new MemoryStrikeCustody(1_000_000_000n);
  const fence = custody.start("worker");
  custody.stop = true;
  assert.throws(() => custody.prepare(scope, evaluate(x, implementation).intent!, x.costs.fees, null, "worker", fence), /strike_stop/);
  custody.stop = false;
  custody.kill = true;
  assert.throws(() => custody.prepare(scope, evaluate(x, implementation).intent!, x.costs.fees, null, "worker", fence), /strike_kill_switch/);
  assert.equal(custody.reservedMicros, 0n);
});

test("historical finalized exits classify as terminal recovery candidates", () => {
  assert.equal(classifyCustodyObligation({
    terminal: false, kind: "EXIT", market: "KXBTC15M-26NOV271745-45", currentMarket: "KXBTC15M-26DEC211545-45",
    heldMarket: null, exchangeOrderPresent: false, marketFinalized: true, positionFlat: true, reservedMicros: "0",
  }), "TERMINAL_RECOVERY_CANDIDATE");
  assert.equal(classifyCustodyObligation({
    terminal: false, kind: "ENTRY", market: "KXBTC15M-26DEC211545-45", currentMarket: "KXBTC15M-26DEC211545-45",
    heldMarket: null, exchangeOrderPresent: true, marketFinalized: false, positionFlat: true, reservedMicros: "100",
  }), "CURRENT_UNRESOLVED_ENTRY");
  assert.equal(classifyCustodyObligation({
    terminal: true, kind: "EXIT", market: "KXBTC15M-26NOV271745-45", currentMarket: null,
    heldMarket: null, exchangeOrderPresent: false, marketFinalized: true, positionFlat: true, reservedMicros: "0",
  }), "FULLY_RECONCILED_TERMINAL");
  assert.equal(recoveryBackoffMs(1), 15_000);
  assert.equal(recoveryBackoffMs(9), 300_000);
});

test("incomplete exchange history cannot propose a terminal correction", () => {
  const local = { id: "60c26aba-437d-4695-9248-ac238e9efabc", clientOrderId: "v13p-60c26aba-437d-4695-9248-ac238e9efabc",
    state: "DISPATCHED", terminal: false, exchangeOrderId: null, filledHundredths: "0", kind: "EXIT" as const };
  const incomplete = matchDispatchHistory({ clientOrderId: local.clientOrderId, market: "KXBTC15M-26NOV251345-45", orders: [], fills: [], pagesComplete: false });
  const proposal = proposeFromHistory(local, incomplete, true, true);
  assert.equal(proposal.reason, "exchange_history_incomplete");
  assert.equal(proposal.proposedTerminal, false);
  assert.equal(proposal.writesAuthorized, false);
  const absent = matchDispatchHistory({ clientOrderId: local.clientOrderId, market: "KXBTC15M-26NOV251345-45",
    orders: [{ clientOrderId: "v13p-other", orderId: "o", status: "canceled", filledHundredths: "0", ticker: "KXBTC15M-26NOV251345-45" }],
    fills: [], pagesComplete: true });
  assert.equal(absent.hit, null);
  assert.equal(proposeFromHistory(local, absent, true, true).reason, "ACK_ABSENT_AFTER_FINAL_SETTLEMENT");
});

test("selection stays refused without activation and recovery never resends", async () => {
  const refused = await selectStrikeStrategy({ query: async () => ({ rows: [] }) }, {
    ownerId: "11111111-1111-4111-8111-111111111111", accountId: "acct", confirmation: STRIKE_SELECT_CONFIRM,
    releaseSha: "a".repeat(40), stopped: true, flat: true, reservedMicros: "0", unresolved: 0,
  }, { NODE_ENV: "production" });
  assert.equal(refused.selectionChanged, false);
  const proposal = proposeTerminalCorrection({
    id: "60c26aba-437d-4695-9248-ac238e9efabc", clientOrderId: "v13p-60c26aba-437d-4695-9248-ac238e9efabc",
    state: "DISPATCHED", terminal: false, exchangeOrderId: null, filledHundredths: "0", kind: "EXIT",
  }, null, true, true);
  assert.equal(proposal.resend, false);
  assert.equal(proposal.writesAuthorized, false);
  assert.equal(proposal.classification, "STALE_DISPATCH_AFTER_SETTLEMENT");
  assert.equal(classifyDispatchedIntent({
    id: "x", clientOrderId: "v13p-x", state: "DISPATCHED", terminal: false, exchangeOrderId: null,
    filledHundredths: "0", kind: "EXIT",
  }, { clientOrderId: "v13p-x", orderId: "ord", status: "canceled", filledHundredths: "0", fills: 0 }, true, true).classification, "CANCELED");
});

test("worker BRTI ingestion preserves milliseconds and rejects Coinbase, duplicates and gaps", async () => {
  const now = 1_800_000_000_000;
  const observation = {
    source: "EXISTING_BRTI_PUBLISHER", indexId: "BRTI", channel: "cfbenchmarks_value",
    priceUsd: 100100.25, sourceAtMs: now - 250, receivedAtMs: now - 200,
    tradingAuthority: false, credentialsStored: false,
  };
  const accepted = acceptWorkerBrti(observation, now, null);
  assert.equal(accepted.ok, true);
  if (!accepted.ok) return;
  assert.equal(accepted.tick.sourceAtMs, now - 250);
  assert.equal(acceptWorkerBrti({ ...observation, source: "COINBASE_BTC_USD" }, now, null).ok, false);
  assert.equal(acceptWorkerBrti(observation, now, accepted.tick).ok, true);
  assert.equal(acceptWorkerBrti({ ...observation, sourceAtMs: now - 400 }, now, accepted.tick).ok, false);
  const ticks = appendBrtiTick([], accepted.tick);
  assert.equal(appendBrtiTick(ticks, accepted.tick).length, 1);
  const window = Array.from({ length: 60 }, (_, i) => ({ sourceAtMs: closeMs - 59_000 + i * 1000, receivedAtMs: closeMs - 59_000 + i * 1000, priceUsd: "100100" }));
  assert.equal(settlementWindowComplete(window, closeMs), true);
  assert.equal(settlementWindowComplete(window.slice(1), closeMs), false);
  assert.equal(bookFrame(ticker, { orderbook_fp: { yes_dollars: [["0.59", "2"]], no_dollars: [["0.40", "2"]] } }, now, 1)?.frame.msg.ts_ms, now);
  assert.equal(startStrikeRuntimeIfAuthorized({ NODE_ENV: "production" }).mode, "DISABLED");
  const unavailable = await fetchPublicMarket(async () => { throw new Error("temporary_exchange_timeout"); }, { attempts: 3, retryDelayMs: 0 });
  assert.equal(unavailable.ok, false);
  if (!unavailable.ok) assert.equal(unavailable.reason, "MARKET_UNAVAILABLE");
  let calls = 0;
  const recovered = await fetchPublicMarket(async (url) => {
    calls++;
    if (calls === 1) throw new Error("temporary_exchange_timeout");
    if (String(url).includes("/orderbook")) {
      return new Response(JSON.stringify({ orderbook_fp: { yes_dollars: [["0.40", "2"]], no_dollars: [["0.55", "3"]] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ markets: [{ ticker, status: "active", open_time: new Date(openMs).toISOString(), close_time: new Date(closeMs).toISOString(), floor_strike: "45023.61" }] }), { status: 200 });
  }, { attempts: 3, retryDelayMs: 0, clock: () => openMs + 10_000 });
  assert.equal(recovered.ok, true);
});

for (const limitedPath of ["listing", "book"] as const) {
  test("STRIKE stops on " + limitedPath + " 429, shares ARM cooldown, and resumes with a fresh book", async t => {
    let clock = 100;
    let receivedAt = openMs + 10_000;
    t.mock.method(performance, "now", () => clock);
    t.mock.method(Date, "now", () => receivedAt);
    const requests: string[] = [];
    let limited = false;
    const transport = (async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const value = String(url);
      requests.push(value);
      assert.equal(new URL(value).origin, "https://external-api-read.kalshi.com");
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "error");
      assert.equal(init?.credentials, "omit");
      assert.equal(new Headers(init?.headers).has("kalshi-access-key"), false);
      const isBook = value.endsWith("/orderbook");
      if (!limited && (limitedPath === "listing" || isBook)) {
        limited = true;
        return Response.json({}, { status: 429 });
      }
      if (isBook) {
        receivedAt += 125;
        return Response.json({ orderbook_fp: { yes_dollars: [["0.40", "2"]], no_dollars: [["0.55", "3"]] } });
      }
      return Response.json({ markets: [{ ticker, status: "active", open_time: new Date(openMs).toISOString(),
        close_time: new Date(closeMs).toISOString(), floor_strike: "45023.61" }] });
    }) as typeof fetch;
    const countAtLimit = limitedPath === "listing" ? 1 : 2;
    assert.equal((await fetchPublicMarket(transport, { attempts: 3, retryDelayMs: 0 })).ok, false);
    assert.equal(requests.length, countAtLimit, "429 must stop the current retry loop");
    assert.throws(() => beginPublicMetadataRead(transport, "/series/KXBTC15M"), /cooldown/);
    assert.equal((await fetchPublicMarket(transport, { attempts: 3, retryDelayMs: 0 })).ok, false);
    assert.equal(requests.length, countAtLimit, "next poll must issue no HTTP during origin cooldown");
    clock = 30_099;
    assert.equal((await fetchPublicMarket(transport, { attempts: 3, retryDelayMs: 0 })).ok, false);
    assert.equal(requests.length, countAtLimit);
    clock = 30_100;
    const recovered = await fetchPublicMarket(transport, { attempts: 3, retryDelayMs: 0 });
    assert.equal(recovered.ok, true);
    assert.equal(requests.length, countAtLimit + 2, "recovery fetches a new listing and book");
    if (!recovered.ok) throw Error("expected_recovery");
    assert.equal(recovered.bookReceivedMs, receivedAt, "retain actual fresh book receipt time");
    assert.equal(recovered.ticker, ticker);
    assert.doesNotThrow(() => beginPublicMetadataRead(transport, "/series/KXBTC15M"));
  });
}

test("ARM metadata 429 pauses the default STRIKE transport without further HTTP", async t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  let calls = 0;
  const transport = (async () => {
    calls++;
    return Response.json({}, { status: 429 });
  }) as typeof fetch;
  t.mock.method(globalThis, "fetch", transport);
  await assert.rejects(createEntryMetadataSnapshot(ticker).read("/series/KXBTC15M"));
  assert.equal(calls, 1);
  assert.equal((await fetchPublicMarket(undefined, { attempts: 3, retryDelayMs: 0 })).ok, false);
  assert.equal(calls, 1, "default ARM and quote reads must share the same fetch identity");
  clock = 29_999;
  assert.equal((await fetchPublicMarket(undefined, { attempts: 3, retryDelayMs: 0 })).ok, false);
  assert.equal(calls, 1);
});

test("idle diagnostic probe uses a bounded cadence, fresh data and no orders", async t => {
  // The owner-session module constructs a pool on import, but this read-only
  // path must never connect. A closed loopback port keeps the fixture isolated.
  const previousDbUrl = process.env.DATABASE_URL;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/unused";
  // Match production logging; bundled development pretty-printer workers are
  // unrelated to the transport/cadence contract under test.
  process.env.NODE_ENV = "production";
  t.after(() => {
    if (previousDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDbUrl;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  });
  const { startStrikeReadOnlyProbe, stopStrikeReadOnlyProbe, strikeReadOnlyProbeState } = await import("./strikeReadOnlyProbe");
  stopStrikeReadOnlyProbe();
  resetStrikeLiveBrtiBuffer();
  let now = closeMs - 300_000;
  t.mock.method(Date, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  const sample = (at: number) => assert.equal(ingestStrikeLiveBrti({
    source: "EXISTING_BRTI_PUBLISHER", indexId: "BRTI", channel: "cfbenchmarks_value",
    priceUsd: 100100, sourceAtMs: at, receivedAtMs: at,
    tradingAuthority: false, credentialsStored: false,
  }, at).ok, true);
  for (let offset = 120; offset >= 0; offset--) sample(now - offset * 1_000);
  let requests = 0;
  t.mock.method(globalThis, "fetch", (async (url, init) => {
    requests++;
    assert.equal(init?.method, "GET", "the idle probe must never send an order");
    return String(url).endsWith("/orderbook")
      ? Response.json({ orderbook_fp: { yes_dollars: [["0.40", "2"]], no_dollars: [["0.55", "3"]] } })
      : Response.json({ markets: [{ ticker, status: "active",
        open_time: new Date(openMs).toISOString(), close_time: new Date(closeMs).toISOString(),
        floor_strike: "100000.00" }] });
  }) as typeof fetch);
  try {
    startStrikeReadOnlyProbe();
    await turn();
    assert.equal(requests, 2, "one fresh listing and book on startup");
    assert.equal(strikeReadOnlyProbeState().lastReason, "READ_ONLY_PROBABILITY");
    t.mock.timers.tick(14_999);
    await turn();
    assert.equal(requests, 2, "idle polling must not consume the live one-second budget");
    for (let offset = 1; offset <= 15; offset++) sample(now + offset * 1_000);
    now += 15_000;
    t.mock.timers.tick(1);
    await turn();
    assert.equal(requests, 4, "the next valuation must fetch a fresh listing and book");
    assert.equal(strikeReadOnlyProbeState().lastReason, "READ_ONLY_PROBABILITY");
    assert.equal(strikeReadOnlyProbeState().ordersSubmitted, 0);
    stopStrikeReadOnlyProbe();
    t.mock.timers.tick(60_000);
    await turn();
    assert.equal(requests, 4, "shutdown must cancel background requests");
  } finally {
    stopStrikeReadOnlyProbe();
    resetStrikeLiveBrtiBuffer();
  }
});

test("live platform flags alone cannot activate in-memory custody", async()=>{
  const x=fixture(), exchange=new FixtureExchange(x.costs.fees);
  const result = await runStrikeMemoryCycle({
    snapshot:x, implementationHash:implementation, custody:new MemoryStrikeCustody(1_000_000_000n),
    exchange, identity, holder:"worker", fence:1, fees:x.costs.fees,
    env:{ NODE_ENV:"production", STRATA_STRIKE_V4_LIVE_ENABLED:"true" }
  });
  assert.equal(exchange.posts.length,0);
  assert.equal(result.authorized,false);
  assert.equal(result.ordersSubmitted,0);
});
function refused(reason: string): StrikeCycleResult {
  return { authorized: false, evaluated: false, reserved: false, dispatched: false, submitted: false,
    reconciled: false, intentId: null, reason, ordersSubmitted: 0 };
}

/** One authorized cycle: evaluate, reserve, claim, dispatch before submit,
 * recover acknowledgment from the snapshot, and reconcile. Disabled production
 * returns before any financial write. */
async function runStrikeMemoryCycle(input: {
  snapshot: StrikeSnapshot;
  implementationHash: string;
  custody: MemoryStrikeCustody;
  exchange: Exchange;
  identity: Identity;
  holder: string;
  fence: number;
  fees: StrikeSnapshot["costs"]["fees"];
  parentId?: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<StrikeCycleResult> {
  // This test harness must be unreachable with production authorization.
  if (process.env.NODE_ENV === "production" || !strikeIsolatedExecution(input.env ?? process.env))
    return refused("STRIKE_LIVE_DISABLED");
  input.custody.assertFence(input.holder, input.fence);
  const decision = evaluate(input.snapshot, input.implementationHash);
  if (!decision.intent) return { ...refused(decision.observation.reason), authorized: true, evaluated: true };
  const prepared = input.custody.prepare(input.snapshot.scope, decision.intent, input.fees, input.parentId ?? input.custody.openPosition()?.id ?? null, input.holder, input.fence);
  const claimed = input.custody.claimDispatch(prepared.id, input.holder, input.fence);
  if (!claimed) return { authorized: true, evaluated: true, reserved: true, dispatched: false, submitted: false, reconciled: false, intentId: prepared.id, reason: "CLAIM_ALREADY_USED", ordersSubmitted: 0 };
  let orderId: string | undefined;
  try {
    const ack = await input.exchange.submit(prepared.request, async () => {
      input.custody.assertFence(input.holder, input.fence);
    });
    orderId = ack.orderId;
    if (orderId) input.custody.recordAck(prepared.id, orderId);
  } catch {
    input.custody.markUnknown(prepared.id);
  }
  const accountSnap = await input.exchange.snapshot(input.identity, 0);
  // Missing acknowledgment is recovered only from exchange history. The same
  // client order id is never submitted again.
  const seen = accountSnap.orders.find(order => order.request.clientOrderId === prepared.request.clientOrderId);
  if (!seen && !orderId) input.custody.markUnknown(prepared.id);
  if (seen) input.custody.applySnapshot(accountSnap);
  return {
    authorized: true, evaluated: true, reserved: true, dispatched: true, submitted: true,
    reconciled: Boolean(seen), intentId: prepared.id,
    reason: seen ? "RECONCILED" : "ACK_UNKNOWN",
    ordersSubmitted: 1,
  };
}
test("only one clean near miss shortens the normal wait, with a rate floor and cooldown", () => {
  const near = { ordersSubmitted: 0, accounts: 1, reason: "NO_NET_EDGE_OR_SIZE", nearEdge: true as const };
  assert.equal(strikeNextWait(1000, 0, 950, null, near), 250);
  const expired = { ...near, reason: "BOOK_EXPIRED_BEFORE_SEND" };
  assert.equal(strikeNextWait(1000, 0, 950, null, expired), 250);
  assert.equal(strikeNextWait(1000, 0, 950, null, { ...expired, ordersSubmitted: 1 }), 1000);
  assert.equal(strikeNextWait(1000, 0, 950, 500, expired), 1000);
  assert.equal(strikeNextWait(1000, 0, 950, null, { ...expired, reason: "strike_book_invalid" }), 1000);
  const probability = { ...near, reason: "WIN_PROBABILITY_BELOW_TARGET" };
  assert.equal(strikeNextWait(1000, 0, 950, null, probability), 250);
  assert.equal(strikeNextWait(1000, 0, 950, null, { ...probability, nearEdge: undefined }), 1000);
  assert.equal(strikeNextWait(1000, 1000, 1950, 950, probability), 1000);
  assert.equal(strikeNextWait(1000, 0, 950, null, { ...probability, ordersSubmitted: 1 }), 1000);
  assert.equal(strikeNextWait(1000, 0, 110, null, near), 890);
  assert.equal(strikeNextWait(1000, 9950, 10949, 950, near), 1000);
  assert.equal(strikeNextWait(1000, 9950, 10950, 950, near), 250);
  assert.equal(strikeNextWait(2000, 0, 950, null, near), 2000);
  assert.equal(strikeNextWait(1000, 960, 950, null, near), 1000);
  for (const refusal of [{ reason: "MARKET_UNAVAILABLE" }, { reason: "STOP" }, { accounts: 2 },
    { ordersSubmitted: 1 }, { nearEdge: undefined }]) {
    assert.equal(strikeNextWait(1000, 0, 950, null, { ...near, ...refusal }), 1000);
  }
});
