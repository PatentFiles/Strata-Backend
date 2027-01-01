import "./cashReservation.test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { feeTermsDigest, fillCash } from "../../warren-value/v3/fees";
import { evaluate, type Snapshot } from "./engine";
import { appendLifecycle, createLifecycle, replayLifecycle, clientOrderId, type OrderIntent } from "./lifecycle";
import { classifyRead, intelligence } from "./market";
import { adoptEnsemble } from "./models";
import { closedLiveTrial, closedProductionBinding, closedRestartRecovery, fixedRiskContracts, productionDispatch, readinessReport, refuseStrikeSelection, sizingComparison } from "./production";
import { check, digest, PARAMETER_HASH, STRIKE, verifyConfig } from "./spec";

const closeMs = Date.UTC(2026, 11, 19, 19, 30), openMs = closeMs - 900_000;
const ticker = "KXBTC15M-26DEC191930-30", implementation = digest("fixture");
const scope = { accountBinding: digest("fixture-owner"), policyHash: digest("policy") };
export function fixture(spot = 100100, left = 90): Snapshot {
  const nowMs = closeMs - left * 1000;
  const terms = { market: ticker, openMs, closeMs, targetUsd: "100000.00", source: "CF_BRTI",
    roundDigits: 2, comparison: "greater_or_equal", windowMs: 60000,
    rulesDigest: digest("rules"), tickMicros: 100 } as const;
  const fees = { version: "WV3_FEE_EVIDENCE", market: ticker, accountBinding: scope.accountBinding,
    verifiedAtMs: nowMs, validUntilMs: nowMs + 5000, scheduleDigest: digest("schedule"),
    marketMetadataDigest: digest(terms), precision: "DIRECT_0_0001", makerRatePpm: 0,
    takerRatePpm: 70000, settlementFeeMicrosPerHundredth: "0" } as const;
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
const run = (x: Snapshot) => evaluate(x, implementation);

test("runner joins scoped observations without outcomes, preserves missing evidence and rejects precision loss", t => {
  const dir = mkdtempSync(join(tmpdir(), "strike-study-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const cli = resolve("../../research/strike-v4/run.mjs");
  const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  const exec = (...args: string[]) => {
    const child = invoke(...args);
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const { strategyId, version, parameterHash, implementationHash } = exec("identity");
  const x = fixture();
  const decisionMs = x.market.settlement.nowMs;
  const plan = { strategyId, version, parameterHash, implementationHash, warmupMarkets: 1,
    testMarkets: 1, purgeMs: 60_000, bankrollCents: 1000, datasetKind: "SYNTHETIC",
    markets: [{ ticker: "KXBTC15M-FIXTURE", decisionMs: decisionMs - 900000, closeMs: openMs },
      { ticker, decisionMs, closeMs }] };
  const p = join(dir, "plan.json"), snapshots = join(dir, "snapshots.json"), single = join(dir, "single.json");
  writeFileSync(p, JSON.stringify(plan));
  writeFileSync(snapshots, JSON.stringify([x]));
  writeFileSync(single, JSON.stringify(x));
  const d = exec("evaluate", single);
  const report = exec("study", p, snapshots);
  assert.deepEqual(report.rows[1].observation, d.observation);
  assert.equal(report.test.ACTUAL.netCents, null);
  assert.equal(report.test.forecasts.n, 0);
  const file = join(dir, "report.json");
  exec("report", single, "b".repeat(40), file);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {
    parameterHash, releaseSha: "b".repeat(40), estimate: d.estimate, calibration: null,
  });
  writeFileSync(p, JSON.stringify(plan).replace('"bankrollCents":1000', '"bankrollCents":1000.0000000000000001'));
  const invalid = invoke("study", p, snapshots);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /lost financial precision/);
});

test("independent V4.1 stake strategy without crossing or 53 cent gate; both sides", () => {
  assert.equal(verifyConfig(JSON.parse(JSON.stringify(STRIKE))), STRIKE);
  assert.throws(() => verifyConfig({ ...STRIKE, uncertaintyHaircutPpm: 0 }));
  const x = fixture(), d = run(x);
  assert.equal(d.executionAuthority, "NONE");
  assert.equal(d.observation.action, "YES");
  assert.equal(d.intent?.priceMicros, 610000);
  assert.equal(d.intent.centicontracts, 1000);
  assert.equal(d.sides[0]!.levelsEvaluated, 3);
  assert.equal(d.sides[0]!.best!.sweepCostMicros, "85000");
  assert.equal(d.sides[0]!.passive.eligible, false);
  assert.equal(d.observation.parameterHash, PARAMETER_HASH);
  assert.deepEqual(d, run(x));
  assert.equal(run(fixture(99900)).observation.action, "NO");
  const neutral = fixture(100000);
  assert.equal(run(neutral).intent, null); // No confidence claim on near-even outcomes.
  neutral.market.frames[0]!.frame.msg.yes_dollars_fp = [["0.49", "20"]];
  assert.equal(run(neutral).intent, null);
});

test("a $20 approved stake on $50 cash uses more than the previous 1% equity cap", () => {
  const x=fixture();
  x.risk.cash="50000000";x.risk.equity="50000000";
  x.risk.stakeLimit="20000000";x.risk.allocationRemaining="20000000";
  x.market.frames[0]!.frame.msg.no_dollars_fp=[["0.4000","50"],["0.3900","50"]];
  const order=run(x);
  assert.ok(order.intent && order.intent.action==="BUY");
  assert.ok(order.intent.centicontracts>=2000,"a verified $20 stake can purchase >=20 eligible contracts");
  assert.ok(BigInt(order.reserveMicros)<=20_000_000n,"all-in fees and reserves fit the approved $20 ceiling");
});

test("final-minute membership, rounding-adjusted threshold and accumulator verification", () => {
  const x = fixture(100001, 30);
  const m = intelligence(x.market);
  assert.equal(m.observedSamples, 30);
  assert.equal(m.remainingSamples, 30);
  assert.ok(Math.abs(m.requiredRemainingAverageUsd - 99998.99) < 1e-7);
  assert.equal(intelligence(fixture(100000, 60).market).observedSamples, 0);
  assert.ok(intelligence(fixture(100000, 30).market).yesProbability > 0.5);
  x.market.settlement.window!.averageUsd = "100002";
  assert.throws(() => run(x), /accumulator_mismatch/);
  x.market.settlement.window = null;
  assert.throws(() => run(x), /accumulator_missing/);
  assert.equal(run(fixture(100100, 5)).observation.reason, "CLOSE_GUARD");
});

test("external basis affects stress only; never substitutes for the benchmark", () => {
  const x = fixture(100000), base = run(x);
  const now = x.market.settlement.nowMs;
  x.market.discovery = { venue: "COINBASE_BTC_USD", priceUsd: 100100, observedMs: now, receivedMs: now };
  const d = run(x);
  assert.equal(d.estimate.yesProbability, base.estimate.yesProbability);
  assert.ok(d.estimate.uncertainty > base.estimate.uncertainty);
  x.market.discovery.observedMs -= 1001;
  assert.throws(() => run(x), /discovery_clock/);
});

test("fee arithmetic independently reproduces the reported loss, without posting anything", () => {
  const f = fixture().costs.fees;
  const buy = fillCash(f, "IOC", "BUY", 510000, 2200);
  const sell = fillCash(f, "IOC", "SELL", 500000, 2200);
  assert.equal(BigInt(buy.netFeeMicros) + BigInt(sell.netFeeMicros), 769900n);
  assert.equal(BigInt(sell.cashMicros) - BigInt(buy.cashMicros), -989900n);
  assert.equal(fillCash({ ...f, precision: "NON_DIRECT_0_01" }, "IOC", "BUY", 510000, 2200).netFeeMicros, "390000");
});

test("invalid, stale, cross-account, changed or future evidence never generates an intent", () => {
  const mutations: ((x: Snapshot) => void)[] = [
    x => x.market.settlement.ticks.at(-1)!.receivedAtMs++,
    x => x.market.settlement.ticks.splice(-5, 1),
    x => x.market.frames[0]!.receivedAtMs -= 2000,
    x => x.market.frames.push(x.market.frames[0]!),
    x => x.market.terms.targetUsd = "90000",
    x => x.risk.observedMs -= 1500,
    x => x.risk = { ...x.risk, accountBinding: digest("foreign") }, x => x.risk.kill = true,
    x => x.risk.unresolved++, x => x.risk.reconciled = false,
    x => x.costs.fees.takerRatePpm = 0, x => x.costs.fees.validUntilMs = x.risk.observedMs,
    x => x.assumptions.receivedMs++, x => x.costs.friction.YES.IOC.fillPpm--,
  ];
  for (const mutate of mutations) {
    const x = fixture();
    mutate(x);
    assert.throws(() => run(x), String(mutate));
  }
});

test("do not backdate late financial evidence or discard original receipt times", () => {
  const x = fixture();
  x.risk.observedMs -= 500;
  const risk = run(x).observation.sources.find(s => s.kind === "RISK")!;
  assert.equal(risk.receivedMs - risk.observedMs, 500);
  x.risk.receivedMs += 10000;
  assert.throws(() => run(x), /risk_unverified/);
  x.risk.receivedMs -= 10000;
  x.costs.receivedMs++;
  assert.throws(() => run(x), /schedule_changed/);
});

test("strong first unit cannot subsidize a marginal unit below the fill-adjusted floor", () => {
  const x = fixture();
  x.market.frames[0]!.frame.msg.no_dollars_fp = [["0.4000", "1"], ["0.0010", "1"]];
  x.costs.friction.YES.IOC.fillPpm = 250000;
  x.assumptions.sha256 = digest(x.costs.friction);
  assert.equal(run(x).intent?.centicontracts, 100);
  x.costs.friction.YES.IOC.fillPpm = 1000000;
  x.assumptions.sha256 = digest(x.costs.friction);
  assert.equal(run(x).intent?.centicontracts, 100);
});

test("expiry during a single current read is discarded, not a lease or generic feed failure", () => {
  const code = "direct_entry_exact_market_expired_during_read";
  assert.equal(classifyRead(code, openMs, closeMs - 1, closeMs), "ROLLOVER_DISCARD");
  assert.equal(classifyRead(code, openMs, closeMs - 1, closeMs + 900000), "INVALID_EVIDENCE");
  assert.equal(classifyRead("direct_entry_market_or_feed_invalid", openMs, openMs, closeMs), "INVALID_EVIDENCE");
  assert.equal(classifyRead("direct_live_worker_lease_changed", openMs, openMs, closeMs), "CUSTODY_REFUSED");
  const x = fixture();
  x.market.settlement.nowMs = closeMs;
  x.market.status.receivedMs = closeMs;
  assert.throws(() => run(x), /rollover_discard/);
});

test("owner caps, aggregate exposure, reservations, exchange limits and fill risk bind", () => {
  for (const patch of [{ reserved: "999990000" }, { stakeLimit: "1" }, { allocationRemaining: "0" },
    { correlatedRisk: "20000000" }, { marketRisk: "20000000" }, { exchangeRemaining: 0 }, { stop: true }]) {
    const x = fixture();
    Object.assign(x.risk, patch);
    assert.equal(run(x).intent, null);
  }
  const x = fixture();
  x.risk.exchangeRemaining = 2;
  assert.equal(run(x).intent?.centicontracts, 200);
  x.costs.friction.YES.IOC.fillPpm = 0;
  x.assumptions.sha256 = digest(x.costs.friction);
  assert.equal(run(x).intent, null);
});

test("protective exits compare proceeds to remaining settlement, reject mixed history and thin bids", () => {
  const x = fixture(99900);
  x.risk.held = { ...scope, strategyId: STRIKE.id, parameterHash: PARAMETER_HASH,
    market: ticker, side: "YES", centicontracts: 125 };
  x.risk.stop = true;
  const d = run(x);
  assert.equal(d.intent?.action, "SELL");
  assert.equal(d.intent.centicontracts, 125);
  assert.equal(d.observation.action, "ABSTAIN");
  assert.equal(d.exit!.reason, "EXIT");
  x.risk.held.centicontracts = 3000;
  assert.equal(run(x).exit!.reason, "MONITOR");
  x.risk.held.centicontracts = 125;
  x.risk.held.side = "NO";
  assert.equal(run(x).exit!.reason, "HOLD");
  x.risk.held.strategyId = "warren-buffett-delayed-cross-v1";
  assert.throws(() => run(x), /position_scope/);
});

test("admission persists modeled reserve across ambiguous outcome without duplicate dispatch", t => {
  const x = fixture(), atMs = x.market.settlement.nowMs;
  const dir = mkdtempSync(join(tmpdir(), "strike-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "journal");
  createLifecycle(path, scope);
  const w = { holder: "worker", fence: 1 };
  appendLifecycle(path, scope, { ...w, atMs, type: "LEASE", id: "l", expiresAtMs: closeMs });
  const first = admit(path, x, implementation, w, atMs);
  assert.equal(first.claimed, true);
  assert.equal(admit(path, x, implementation, w, atMs).claimed, false);
  appendLifecycle(path, scope, { atMs, type: "STOP", id: "stop" });
  const state = replayLifecycle(path, scope);
  assert.equal(state.phase, "UNKNOWN");
  assert.equal(state.scenarioReserveMicros, first.decision.reserveMicros);
  assert.ok(BigInt(state.scenarioReserveMicros!) > 0n);
});

test("one deterministic multi-level IOC claim survives replay and refuses changed depth", t => {
  const x = fixture(), intent = run(x).intent!;
  const dir = mkdtempSync(join(tmpdir(), "strike-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "journal");
  createLifecycle(path, scope);
  const w = { atMs: intent.decisionAtMs, holder: "worker", fence: 1 };
  appendLifecycle(path, scope, { ...w, type: "LEASE", id: "l", expiresAtMs: closeMs });
  const { state } = appendLifecycle(path, scope, { ...w, type: "PLAN", id: "p", intent });
  const quote = claimQuote(x, implementation, intent, w.atMs);
  const claim = { ...w, type: "CLAIM" as const, id: "c", clientOrderId: state.order!.clientOrderId, ...quote };
  assert.throws(() => appendLifecycle(path, scope, { ...claim, sweep: quote.sweep.slice(0, 1) }));
  assert.equal(appendLifecycle(path, scope, claim).claimed, true);
  assert.equal(replayLifecycle(path, scope).phase, "UNKNOWN");
  assert.equal(appendLifecycle(path, scope, claim).claimed, false);
  x.market.frames[0]!.frame.msg.no_dollars_fp = [["0.4", "2"]];
  assert.throws(() => claimQuote(x, implementation, intent, w.atMs), /decision_changed/);
});

test("millisecond BRTI clocks, fresh books and current friction remain evaluable", () => {
  const x = fixture();
  for (const tick of x.market.settlement.ticks) tick.sourceAtMs -= 123;
  const d = run(x);
  assert.equal(d.diagnostics.candidates.adopted, "A_SETTLEMENT");
  assert.equal(d.observation.action, "YES");
  const again = run(x);
  assert.equal(claimQuote(x, implementation, again.intent!, x.market.settlement.nowMs).bookAtMs,
    x.market.settlement.nowMs);
  x.assumptions.receivedMs -= 10_000;
  x.assumptions.observedMs -= 10_000;
  assert.throws(() => run(x), /assumptions/);
});

test("fixed stake refuses new BUY while holding a position, regardless of prior exposure", () => {
  const x = fixture();
  x.risk.held = { ...scope, strategyId: STRIKE.id, parameterHash: PARAMETER_HASH,
    market: ticker, side: "YES", centicontracts: 100 };
  assert.equal(run(x).intent?.action, undefined);
  x.risk.marketRisk = "1000000";
  const scaled = run(x);
  assert.equal(scaled.exit!.reason, "HOLD");
  assert.notEqual(scaled.intent?.action, "BUY");
  assert.equal(scaled.observation.action, "ABSTAIN");
  x.risk.held.side = "NO";
  assert.notEqual(run(x).intent?.action, "BUY");
});

test("admit finishes a durable plan after a crash before claim", t => {
  const x = fixture(), atMs = x.market.settlement.nowMs, intent = run(x).intent!;
  const dir = mkdtempSync(join(tmpdir(), "strike-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const path = join(dir, "journal");
  createLifecycle(path, scope);
  const w = { holder: "worker", fence: 1 };
  appendLifecycle(path, scope, { ...w, atMs, type: "LEASE", id: "l", expiresAtMs: closeMs });
  appendLifecycle(path, scope, { ...w, atMs, type: "PLAN", id: `plan:${admit.name}`, intent, reserveMicros: run(x).reserveMicros });
  assert.equal(replayLifecycle(path, scope).phase, "PREPARED");
  assert.equal(admit(path, x, implementation, w, atMs).claimed, true);
  assert.equal(replayLifecycle(path, scope).phase, "UNKNOWN");
  assert.equal(refuseStrikeSelection(STRIKE.id)?.ordersSubmitted, false);
  assert.equal(productionDispatch().liveActivationReady, false);
  const bound = closedProductionBinding(scope, admit(path, x, implementation, w, atMs).decision.intent!, x.costs.fees);
  assert.equal(bound.dispatched, false);
  assert.equal(bound.ordersSubmitted, 0);
  assert.match(bound.clientOrderId, /^sv4-/);
  assert.equal(fixedRiskContracts(20_000_000n, 500_000n, 3), 3);
  assert.equal(readinessReport({ matchedMarkets: 3 }).liveActivation, "DISABLED");
  assert.equal(sizingComparison(8, 3, true).chosenContracts, 3);
  assert.equal(sizingComparison(8, 3, true).escalatedAfterLoss, false);
  assert.equal(closedRestartRecovery("UNKNOWN").dispatched, false);
  assert.equal(closedLiveTrial({ ownerId: "owner", capitalMicros: "1000000" }).activated, false);
  assert.equal(adoptEnsemble({ A_SETTLEMENT: { markets: 12, brier: 0.2 } }).reason, "INSUFFICIENT_MARKETS");
});

import { capital, entries, growthBudget, manage, payout } from "./economics";
import { strikeObservationFacts } from "./strikeLiveDecision";

test("V4.2 fraction is bounded and reward bands use net costs", () => {
  assert.equal(growthBudget(100_000_000n, 700000n, 600000n), 12_500_000n);
  assert.equal(growthBudget(100_000_000n, 600000n, 600000n), 0n);
  assert.equal(growthBudget(100_000_000n, 1000000n, 1000000n), 0n);
  assert.equal(payout(250000n,1n).payoutBand,"3+");
  assert.equal(payout(250001n,1n).payoutBand,"2-3");
  assert.equal(payout(400000n,1n).payoutBand,"1.5-2");
  assert.equal(payout(400001n,1n).payoutBand,"BELOW_1.5");
  const x=fixture();
  x.risk.cash=x.risk.equity=x.risk.stakeLimit=x.risk.allocationRemaining="10000000";
  const entry=run(x).decisionEconomics.entry!;
  assert.ok(BigInt(entry.reserveMicros)<=BigInt(entry.riskBudgetMicros));
  assert.ok(BigInt(entry.maximumLossMicros)<=BigInt(entry.reserveMicros));
  assert.ok(BigInt(entry.allInEntryMicros)<=BigInt(entry.maximumLossMicros));
  assert.ok(BigInt(entry.riskBudgetMicros)<=5_000_000n);
  assert.equal(BigInt(entry.winProfitMicros)+BigInt(entry.allInEntryMicros),BigInt(entry.quantity)*1_000_000n);
});

test("a prior sale adds fresh exit fees and spread only on that side and market", () => {
  const x = fixture(), first=run(x);
  x.risk.previousSale={market:ticker,side:"YES",filledAtMs:x.risk.observedMs-5000};
  const second=run(x);
  assert.equal(second.intent?.side,"YES");
  assert.ok(second.decisionEconomics.entry!.reentryHurdleMicros>0);
  assert.ok(second.estimate.netEdgeMicros!<first.estimate.netEdgeMicros!);
  x.risk.previousSale.side="NO";
  assert.equal(run(x).estimate.netEdgeMicros,first.estimate.netEdgeMicros);
  x.risk.previousSale.market="different";
  assert.throws(()=>run(x),/sale_scope/);
  x.risk.previousSale.market=ticker;
  x.risk.previousSale.filledAtMs=x.risk.observedMs+1;
  assert.throws(()=>run(x),/sale_scope/);
});

test("top-level sale comparison survives logging latency and STOP preserves protective threshold", () => {
  const x=fixture(99900);
  x.risk.held={...scope,strategyId:STRIKE.id,parameterHash:PARAMETER_HASH,market:ticker,side:"YES",centicontracts:125};
  const d=run(x);
  const facts=strikeObservationFacts({accountId:"a",ownerId:"o",stage:"OBSERVATION",
    observedAtMs:x.risk.observedMs+1400,outcome:"QUALIFIED",reason:"EXIT",snapshot:x,evaluation:d});
  assert.equal(facts.evaluationAtMs,x.risk.observedMs);
  assert.equal(facts.exitNetSaleMicros,d.exit!.netSaleMicros);
  assert.equal(facts.exitHoldFairMicros,d.exit!.holdMicros);
  assert.equal(facts.exitEstimatedFeesMicros,d.exit!.exitFeesMicros);
  assert.ok(BigInt(d.exit!.advantageMicros!)>BigInt(d.exit!.thresholdMicros));
  assert.ok(BigInt(d.exit!.uncertaintyBufferMicros)>0n);
  x.risk.stop=true;
  assert.equal(run(x).exit!.uncertaintyBufferMicros,"0");
  assert.equal(run(x).intent?.action,"SELL");
});
import { fresh } from "../../warren-value/v3/spec";
// Re-evaluate from the exact, still-current evidence before a simulated claim.
// A changed snapshot requires a new plan. This is NOT a venue order payload.
export function claimQuote(x: Snapshot, implementationHash: string, intent: OrderIntent, atMs: number) {
  const current = evaluate(x, implementationHash);
  check(current.intent && digest(current.intent) === digest(intent) &&
    fresh(intent.decisionAtMs, atMs, 0), "decision_changed");
  const book = intelligence(x.market).book;
  // Evaluation may use a book up to 1 s old. A claim still requires the book
  // observed at the claim millisecond, matching the one-ms IOC custody rule.
  check(book.observedAtMs === atMs, "refresh_book_before_claim");
  const takeYes = (intent.action === "SELL") === (intent.side === "YES");
  const ladder = takeYes ? book.yesBids : book.noBids;
  const sweep = [];
  let left = intent.centicontracts;
  for (const l of ladder) {
    sweep.push({ priceMicros: intent.action === "BUY" ? 1e6 - l.priceMicros : l.priceMicros,
      centicontracts: l.quantityHundredths });
    left -= l.quantityHundredths;
    if (left <= 0) break;
  }
  check(left <= 0 && sweep.at(-1)?.priceMicros === intent.priceMicros, "depth_changed");
  return { bookAtMs: book.observedAtMs, bestOppositeMicros: sweep[0]!.priceMicros, sweep };
}

/** Single research admission path. No claim can escape the caller's journal,
 * and no response ever contains a signing handle or permission to transmit. */
export function admit(dir: string, x: Snapshot, implementationHash: string,
  worker: { holder: string; fence: number }, atMs: number) {
  const decision = evaluate(x, implementationHash);
  const { intent } = decision;
  if (!intent) return { decision, claimed: false };
  const quote = claimQuote(x, implementationHash, intent, atMs);
  const client = clientOrderId(x.scope, intent);
  const event = { holder: worker.holder, fence: worker.fence, atMs };
  const prior = replayLifecycle(dir, x.scope);
  if (prior.order?.clientOrderId === client && prior.order.claimedAtMs !== null) return { decision, claimed: false };
  if (!prior.order) {
    const plan = appendLifecycle(dir, x.scope, { ...event, type: "PLAN", id: `plan:${client}`, intent,
      ...(intent.action === "BUY" ? { reserveMicros: decision.reserveMicros } : {}) });
    if (plan.duplicate && replayLifecycle(dir, x.scope).order?.claimedAtMs !== null) return { decision, claimed: false };
  } else if (prior.order.clientOrderId !== client || prior.phase !== "PREPARED") {
    return { decision, claimed: false };
  }
  const result = appendLifecycle(dir, x.scope, { ...event, type: "CLAIM", id: `claim:${client}`,
    clientOrderId: client, ...quote });
  return { decision, claimed: result.claimed };
}
test("a close miss can request a fresh look but cannot create or carry an order", () => {
  for (const yes of [true, false]) {
    const x = fixture(yes ? 100100 : 99900);
    const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
    const asks = yes ? "no_dollars_fp" : "yes_dollars_fp";
    book[asks] = [["0.0300", "5"]];
    const d = run(x);
    assert.equal(d.intent, null);
    assert.equal(d.reserveMicros, "0");
    assert.equal(d.nearEdge, true);
    const miss = d.sides[yes ? 0 : 1]!.topShortfallMicros!;
    assert.ok(miss > 0 && miss <= STRIKE.nearEdgeBandMicros);
    book[asks] = [["0.0100", "5"]];
    assert.equal(run(x).nearEdge, false);
    book[asks] = [["0.0300", "0.5"]];
    assert.equal(run(x).nearEdge, false);
    book[asks] = [["0.0300", "5"]];
    assert.equal(run({ ...x, risk: { ...x.risk, stop: true } }).nearEdge, false);
    assert.equal(run({ ...x, risk: { ...x.risk, stakeLimit: "1" } }).nearEdge, false);
    assert.equal(run({ ...x, risk: { ...x.risk, exchangeRemaining: 0 } }).nearEdge, false);
    book[asks] = [["0.0400", "5"]];
    const next = run(x);
    assert.equal(next.nearEdge, false);
    assert.equal(next.intent?.side, yes ? "YES" : "NO");
    assert.equal(next.intent?.priceMicros, 960000);
    assert.notEqual(next.decisionDigest, d.decisionDigest);
    x.market.settlement.nowMs += 4000;
    assert.throws(() => run(x));
  }
});

test("depth ranking protects against a disappearing cheap level and permits justified sweeps", () => {
  const x = fixture();
  const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
  book.no_dollars_fp = [["0.4000", "10"], ["0.1000", "1"]];
  const d = run(x);
  assert.equal(d.intent?.priceMicros, 600000);
  assert.equal(d.intent?.centicontracts, 1000);
  const deeper = run(fixture());
  const entry = deeper.decisionEconomics.entry!;
  assert.equal(deeper.intent?.priceMicros, 610000);
  assert.ok(entry.stressedNetMicros < entry.expectedNetMicros);
  assert.ok(entry.stressedNetMicros >= entry.quantity * STRIKE.minEdgeMicros);
  assert.ok(BigInt(entry.reserveMicros) <= BigInt(entry.riskBudgetMicros));
});
test("loss sizing preserves the selected ask and reserves both fees under each saved stake", () => {
  for (const side of ["YES", "NO"] as const) {
    const x = fixture();
    const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
    book[side === "YES" ? "yes_dollars_fp" : "no_dollars_fp"] = [["0.5800", "100"]];
    const asks = side === "YES" ? "no_dollars_fp" : "yes_dollars_fp";
    book[asks] = [["0.4100", "100"]];
    x.risk.cash = x.risk.equity = "60890900";
    x.risk.previousSale = { market: ticker, side, filledAtMs: x.risk.observedMs - 5000 };
    const select = () => {
      const prob = 0.7336735298375075;
      const m = { ...intelligence(x.market), uncertainty: 0.09865657703941012,
        yesProbability: side === "YES" ? prob : 1 - prob, noProbability: side === "NO" ? prob : 1 - prob };
      return entries(m, x.costs, x.risk, capital(scope, x.risk, x.costs, m, x.risk.observedMs), side).best;
    };
    for (const [stake, q] of [[500000, 0], [5000000, 7], [5736599, 8], [5736600, 9],
        [20000000, 9], [45000000, 9], [60000000, 9]] as const) {
      x.risk.stakeLimit = x.risk.allocationRemaining = String(stake);
      const e = select();
      assert.equal(e?.quantity ?? 0, q);
      if (!e) continue;
      assert.equal(e.priceMicros, 590000);
      assert.equal(e.reentryHurdleMicros, 31600);
      assert.ok(BigInt(e.maximumLossMicros) <= BigInt(e.riskBudgetMicros));
      assert.equal(BigInt(e.reserveMicros), 637400n * BigInt(q));
      assert.ok(BigInt(e.reserveMicros) <= BigInt(stake));
      if (q === 9) {
        assert.equal(e.riskBudgetMicros, "5622384");
        assert.equal(e.maximumLossMicros, "5490000");
        assert.equal(e.reserveMicros, "5736600");
        assert.ok(BigInt(e.reserveMicros) > BigInt(e.riskBudgetMicros));
      }
    }
    x.risk.exchangeRemaining = 8;
    assert.equal(select()?.quantity, 8);
    x.risk.exchangeRemaining = 100;
    x.risk.allocationRemaining = "5736599";
    assert.equal(select()?.quantity, 8);
    x.risk.allocationRemaining = x.risk.stakeLimit;
    book[asks] = [["0.4100", "8.99"], ["0.0100", "100"]];
    assert.equal(select()?.quantity, 8);
  }
});

test("lower asks can request fresh data only when one gate passes and the other is close", () => {
  for (const yes of [true, false]) {
    function quote(distance: number, ask: number) {
      const x = fixture(Number((100000 + (yes ? distance : -distance)).toFixed(2)));
      const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
      book[yes ? "yes_dollars_fp" : "no_dollars_fp"] = [["0.4900", "30"]];
      book[yes ? "no_dollars_fp" : "yes_dollars_fp"] = [[(1 - ask).toFixed(4), "30"]];
      return x;
    }
    const x = quote(1.47, 0.55);
    const d = run(x);
    assert.equal(d.observation.reason, "WIN_PROBABILITY_BELOW_TARGET");
    assert.equal(d.nearEdge, true);
    assert.equal(d.intent, null);
    assert.equal(d.reserveMicros, "0");
    assert.equal(run(quote(1.2, 0.55)).nearEdge, false);
    assert.equal(run(quote(1.47, 0.65)).nearEdge, false);
    assert.equal(run(quote(1.7, 0.55)).intent?.side, yes ? "YES" : "NO");
    const lower = quote(3.5, 0.80);
    const watch = run(lower);
    const gap = watch.sides[yes ? 0 : 1]!.topShortfallMicros!;
    assert.ok(gap > 10000 && gap <= 20000, String(gap));
    assert.equal(watch.intent, null);
    assert.equal(watch.nearEdge, true);
    assert.equal(run(quote(3.5, 0.8001)).nearEdge, false);
    assert.equal(run(quote(3.3, 0.80)).nearEdge, false);
    lower.risk.stop = true;
    assert.equal(run(lower).nearEdge, false);
  }
});
test("a one-tick move cannot create the entire net edge on either side", () => {
  for (const side of ["YES", "NO"] as const) {
    const yes = side === "YES";
    const x = fixture(100000);
    const ticks = x.market.settlement.ticks;
    ticks.at(-1)!.priceUsd = yes ? "100002" : "99998";
    const book = (x.market.frames[0]!.frame as { msg: Record<string, string[][]> }).msg;
    book[yes ? "yes_dollars_fp" : "no_dollars_fp"] = [["0.5400", "30"]];
    book[yes ? "no_dollars_fp" : "yes_dollars_fp"] = [["0.4500", "30"]];
    const d = run(x);
    const quote = d.sides[yes ? 0 : 1]!;
    assert.ok(quote.modeledWinProbability > 0.67);
    assert.ok(quote.topShortfallMicros! < 0);
    assert.equal(quote.rejection, "LATEST_TICK_DEPENDENT");
    const facts = strikeObservationFacts({accountId:"a", ownerId:"o", stage:"OBSERVATION",
      observedAtMs:x.risk.observedMs, outcome:"PASS", reason:d.observation.reason, snapshot:x, evaluation:d});
    assert.equal(facts[yes ? "yesLastTickPenaltyMicros" : "noLastTickPenaltyMicros"], quote.lastTickPenaltyMicros);
    assert.equal(facts.exitEarlyLossGuard, null);
    assert.ok(quote.lastTickPenaltyMicros > 0);
    assert.equal(d.sides[yes ? 1 : 0]!.lastTickPenaltyMicros, 0);
    assert.equal(d.intent, null);
    assert.equal(d.nearEdge, false);
    assert.equal(d.reserveMicros, "0");
    ticks.at(-2)!.priceUsd = ticks.at(-1)!.priceUsd;
    assert.equal(run(x).intent?.side, side);
  }
  const fixing = fixture(100000, 35);
  fixing.market.settlement.window!.averageUsd = "100000.04"; // 24 flat samples and one +$1 sample.
  fixing.market.settlement.ticks.at(-1)!.priceUsd = "100001";
  assert.equal(intelligence(fixing.market).lastTickYesDelta, 0);
});

test("uncertainty below the probability target prevents additional size, preserving the base order", () => {
  const x = fixture();
  x.risk.cash = x.risk.equity = "59850000";
  const m = { ...intelligence(x.market), yesProbability: 0.6837, noProbability: 0.3163, uncertainty: 0.0913 };
  m.book.noBids = [{ priceMicros: 400000, quantityHundredths: 10000 }];
  const entry = entries(m, x.costs, x.risk, capital(scope, x.risk, x.costs, m, x.risk.observedMs), "YES");
  assert.ok(entry.confidenceFairMicros < STRIKE.targetWinProbabilityPpm);
  assert.equal(entry.best?.quantity, 4);
  assert.ok(BigInt(entry.best!.reserveMicros) <= BigInt(entry.best!.riskBudgetMicros));
});

test("marginal loss sales require full stress before averaging, with normal protective paths intact", () => {
  const x = fixture();
  const position = { ...scope, strategyId: STRIKE.id, parameterHash: PARAMETER_HASH,
    market: ticker, side: "NO" as const, centicontracts: 500 };
  const m = { ...intelligence(x.market), yesProbability: 0.49750773229737033,
    noProbability: 1 - 0.49750773229737033, uncertainty: 0.050640655375545865 };
  m.book.noBids = [{ priceMicros: 550000, quantityHundredths: 500 }];
  const underwater = { ...position, basisMicros: "3084000" };
  const held = manage(m, x.costs, underwater);
  const old = manage(m, x.costs, position);
  assert.equal(old.reason, "EXIT");
  assert.equal(held.reason, "HOLD");
  assert.equal(held.earlyLossGuard, true);
  assert.equal(held.priceMicros, null);
  assert.equal(held.advantageMicros, old.advantageMicros);
  assert.equal(held.advantageMicros, "115506");
  assert.equal(held.thresholdMicros, "252885");
  assert.equal(manage(m, x.costs, underwater, true).reason, "EXIT");
  assert.equal(manage({ ...m, remainingMs: 60000 }, x.costs, underwater).reason, "EXIT");
  assert.equal(manage({ ...m, remainingMs: 5000 }, x.costs, underwater).reason, "MONITOR");
  assert.equal(manage(m, x.costs, { ...position, basisMicros: "2500000" }).reason, "EXIT");
  assert.throws(() => manage(m, x.costs, { ...position, basisMicros: "-1" }), /microdollars/);
  m.book.noBids[0]!.priceMicros = 600000;
  assert.equal(manage(m, x.costs, underwater).reason, "EXIT");
  m.book.noBids[0]!.quantityHundredths = 499;
  assert.equal(manage(m, x.costs, underwater).reason, "MONITOR");
});
test("pre-fixing entry must survive adverse movement across the short window even with a flat last tick",()=>{
 for(const side of ["YES","NO"] as const){
  const yes=side==="YES",direction=yes?1:-1;
  const x=fixture(100000+direction*3);
  const book=(x.market.frames[0]!.frame as {msg:Record<string,string[][]>}).msg;
  book[yes?"yes_dollars_fp":"no_dollars_fp"]=[["0.5400","30"]];
  book[yes?"no_dollars_fp":"yes_dollars_fp"]=[["0.4500","30"]];
  assert.equal(run(x).intent?.side,side);
  const ticks=x.market.settlement.ticks;
  for(const t of ticks.slice(0,-STRIKE.shortVolSeconds))t.priceUsd=String(100000+direction*7);
  const d=run(x),q=d.sides[yes?0:1]!;
  assert.equal(q.lastTickPenaltyMicros,0);
  assert.ok(q.topShortfallMicros!<0);
  assert.ok(q.modeledWinProbability>0.67);
  assert.ok(q.adversePenaltyMicros>0);
  assert.equal(q.rejection,"ADVERSE_CONTINUATION");
  assert.equal(d.intent,null);
  assert.equal(d.reserveMicros,"0");
  assert.equal(d.sides[yes?1:0]!.adversePenaltyMicros,0);
  x.risk.previousSale={market:ticker,side,filledAtMs:x.risk.observedMs-15000};
  assert.equal(run(x).intent,null);
 }
 const fixing=fixture(100000,30);
 fixing.market.settlement.ticks.at(-1)!.priceUsd="100003";
 fixing.market.settlement.window!.averageUsd="100000.10";
 assert.equal(intelligence(fixing.market).continuationYesDelta,0);
});
test("confirmed allocation expands only at the qualifying price, with live stake, fees, cash and depth caps",()=>{
 for(const [stake,expected] of [[10000000,18],[22500000,41],[45000000,82],[500000000,913]] as const){
  const x=fixture();
  const m={...intelligence(x.market),yesProbability:0.75,noProbability:0.25,uncertainty:0.08};
  m.book.yesBids=[{priceMicros:490000,quantityHundredths:100000}];
  m.book.noBids=[{priceMicros:500000,quantityHundredths:100000}];
  x.risk.cash=x.risk.equity=String(stake+5000000);
  x.risk.stakeLimit=x.risk.allocationRemaining=String(stake);
  x.risk.exchangeRemaining=10000;
  const select=()=>entries(m,x.costs,x.risk,capital(scope,x.risk,x.costs,m,x.risk.observedMs),"YES").best;
  const baseline=select()!;
  x.risk.sizing="SAVED_ALLOCATION";
  const selected=select()!;
  assert.equal(selected.sizing,"SAVED_ALLOCATION");
  assert.equal(selected.priceMicros,baseline.priceMicros);
  assert.equal(selected.kellyBudgetMicros,baseline.riskBudgetMicros);
  assert.equal(selected.quantity,expected);
  assert.ok(selected.quantity>baseline.quantity);
  assert.ok(BigInt(selected.reserveMicros)<=BigInt(stake));
  assert.ok(BigInt(selected.reserveMicros)+547400n>BigInt(stake));
  assert.ok(BigInt(selected.maximumLossMicros)<BigInt(selected.reserveMicros));
  x.risk.exchangeRemaining=2;
  assert.equal(select()!.quantity,2);
  x.risk.exchangeRemaining=10000;
  m.book.noBids[0]!.quantityHundredths=300;
  assert.equal(select()!.quantity,3);
  m.book.noBids[0]!.quantityHundredths=100000;
  x.risk.cash=x.risk.equity="8000000";
  assert.ok(BigInt(select()!.reserveMicros)<=8000000n);
  m.yesProbability=0.55;
  assert.equal(select(),null);
 }
 const x=fixture();
 x.risk.sizing="SAVED_ALLOCATION";
 x.risk.stop=true;
 assert.equal(run(x).intent,null);
 x.risk.stop=false;
 x.risk.kill=true;
 assert.throws(()=>run(x),/risk_unverified/);
});

function rangedBook(side: "YES" | "NO", price: number) {
  const x = fixture(100000);
  const msg = x.market.frames[0]!.frame.msg;
  const bid = [[((price - 100) / 1e6).toFixed(4), "1000"]];
  const offers = [[((1e6 - price) / 1e6).toFixed(4), "1000"]];
  msg.yes_dollars_fp = side === "YES" ? bid : offers;
  msg.no_dollars_fp = side === "NO" ? bid : offers;
  x.risk.entryRange = "ONE_TO_FIFTEEN";
  x.risk.stakeLimit = x.risk.allocationRemaining = x.risk.cash = x.risk.equity = "15000000";
  x.risk.exchangeRemaining = 1500;
  return x;
}

test("1–15 cent profile prices YES and NO independently below the standard probability threshold", () => {
  for (const side of ["YES","NO"] as const) {
    for (const price of [10000, 13700, 99900, 100000, 150000]) {
      const x = rangedBook(side, price);
      const d = run(x);
      assert.equal(d.intent?.side, side);
      assert.equal(d.intent?.priceMicros, price);
      assert.ok(d.estimate.yesProbability < 0.67 && d.estimate.noProbability < 0.67);
      const entry = d.decisionEconomics.entry!;
      assert.ok(entry.stressedNetMicros > 0);
      assert.equal(entry.priceBand, price < 100000 ? "EXTREME" : "HIGH_REWARD");
      assert.equal(entry.sizing, "FRACTIONAL_KELLY");
      const facts = strikeObservationFacts({ accountId:"a",ownerId:"o",stage:"OBSERVATION",
        observedAtMs:x.risk.observedMs,outcome:"QUALIFIED",reason:d.observation.reason,snapshot:x,evaluation:d });
      assert.equal(facts.targetWinProbability, null);
      assert.equal(facts.strikePriceBand,entry.priceBand);
      assert.equal(facts.strikeEntryRange,"ONE_TO_FIFTEEN");
      x.risk.sizing = "SAVED_ALLOCATION";
      const larger = run(x).decisionEconomics.entry!;
      assert.equal(larger.sizing, "SAVED_ALLOCATION");
      assert.ok(larger.quantity > entry.quantity);
      assert.ok(BigInt(larger.reserveMicros) <= 15000000n);
      assert.ok(BigInt(larger.maximumLossMicros) <= BigInt(larger.reserveMicros));
      assert.equal(larger.priceMicros,price);
      delete x.risk.entryRange;
      assert.equal(run(x).intent,null);
    }
    for (const price of [9900,150100,400000]) {
      const x=rangedBook(side,price);
      const decision=run(x);
      assert.equal(decision.intent,null);
      assert.equal(decision.observation.reason,"OUTSIDE_ENTRY_RANGE");
      assert.equal(decision.nearEdge,false);
    }
  }
});

test("a cheap ask requires net edge and cannot authorize a sweep outside the range", () => {
  const x = rangedBook("YES", 149000);
  const msg = x.market.frames[0]!.frame.msg;
  x.risk.sizing = "SAVED_ALLOCATION";
  msg.no_dollars_fp = [["0.8510","2"],["0.8499","2000"]];
  assert.equal(run(x).intent?.centicontracts,200);
  msg.no_dollars_fp = [["0.8510","0.99"],["0.8499","2000"]];
  assert.equal(run(x).intent,null);
  msg.yes_dollars_fp = [["0.0090","100"]];
  msg.no_dollars_fp = [["0.9901","0.01"],["0.90","100"]];
  assert.equal(run(x).intent,null);
  const m={...intelligence(rangedBook("YES",150000).market),yesProbability:0.16,noProbability:0.84,uncertainty:0.03};
  const select=()=>entries(m,x.costs,x.risk,capital(scope,x.risk,x.costs,m,x.risk.observedMs),"YES");
  assert.equal(select().best,null);
  m.yesProbability=0.26; m.noProbability=0.74;
  assert.ok(select().best);
  m.lastTickYesDelta=0.20;
  assert.equal(select().best,null);
  m.lastTickYesDelta=0; m.continuationYesDelta=-0.20;
  assert.equal(select().best,null);
});

test("the price range never limits protective sales or overrides STOP or KILL",()=>{
  const x=fixture(99900);
  x.risk.entryRange="ONE_TO_FIFTEEN";
  x.risk.held={...scope,strategyId:STRIKE.id,parameterHash:PARAMETER_HASH,market:ticker,side:"YES",centicontracts:200};
  assert.equal(run(x).intent?.action,"SELL");
  assert.ok(run(x).intent!.priceMicros>150000);
  const buy=rangedBook("NO",100000);
  buy.risk.stop=true;
  assert.equal(run(buy).intent,null);
  buy.risk.kill=true;
  assert.throws(()=>run(buy),/risk_unverified/);
});
