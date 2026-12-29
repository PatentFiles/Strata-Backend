import assert from "node:assert/strict";
import test from "node:test";
import { feeTermsDigest } from "../../warren-value/v3/fees";
import { evaluate, type Snapshot } from "./engine";
import { digest, PARAMETER_HASH, STRIKE } from "./spec";
import {
  normalizeStrikeLiveDecision, strikeDecisionOutcome, strikeObservationFacts, strikeReasonCode, strikeWorkerPhase,
} from "./strikeLiveDecision";

process.env.STRATA_STRIKE_V4_ISOLATED_EXECUTION = "true";
process.env.NODE_ENV = "test";

const closeMs = Date.UTC(2026, 11, 19, 19, 30), openMs = closeMs - 900_000;
const ticker = "KXBTC15M-26DEC191930-30", implementation = digest("fixture");
const scope = { accountBinding: digest("fixture-owner"), policyHash: digest("policy") };

function snapshot(spot = 100000, yes = "0.4900", no = "0.4900"): Snapshot {
  const nowMs = closeMs - 90_000;
  const terms = { market: ticker, openMs, closeMs, targetUsd: "100000.00", source: "CF_BRTI" as const,
    roundDigits: 2 as const, comparison: "greater_or_equal" as const, windowMs: 60000 as const,
    rulesDigest: digest("rules"), tickMicros: 100 };
  const fees = { version: "WV3_FEE_EVIDENCE" as const, market: ticker, accountBinding: scope.accountBinding,
    verifiedAtMs: nowMs, validUntilMs: nowMs + 5000, scheduleDigest: digest("schedule"),
    marketMetadataDigest: digest(terms), precision: "DIRECT_0_0001" as const, makerRatePpm: 0,
    takerRatePpm: 70000, settlementFeeMicrosPerHundredth: "0" };
  const scenario = { fillPpm: 900000, queueHaircutPpm: 0, adverseMicros: 1000, latencyMicros: 1000, cancellationRiskMicros: 0 };
  const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500000 } };
  return {
    scope, market: { terms, status: { market: ticker, state: "active" as const, result: null, readStartMs: nowMs, observedMs: nowMs, receivedMs: nowMs }, discovery: null,
      settlement: { market: ticker, openMs, closeMs, nowMs, targetUsd: terms.targetUsd, reference: "BRTI_1HZ" as const, officialTermsDigest: digest(terms),
        ticks: Array.from({ length: 121 }, (_, i) => ({ sourceAtMs: nowMs - (120 - i) * 1000, receivedAtMs: nowMs - (120 - i) * 1000, priceUsd: String(spot) })),
        window: null },
      frames: [{ connection: "fixture", receivedAtMs: nowMs, updateIntervalMs: 0 as const,
        frame: { sid: 1, seq: 1, type: "orderbook_snapshot" as const, msg: { market_ticker: ticker, clock: 1, ts_ms: nowMs,
          yes_dollars_fp: [[yes, "20"]], no_dollars_fp: [[no, "20"]] } } }] },
    risk: { ...scope, observedMs: nowMs, receivedMs: nowMs, cash: "100000000", equity: "100000000", reserved: "0",
      stakeLimit: "20000000", allocationRemaining: "20000000", marketRisk: "0", correlatedRisk: "0",
      exchangeRemaining: 100, stop: false, kill: false, unresolved: 0, reconciled: true, held: null },
    costs: { receivedMs: nowMs, fees: { ...fees, termsDigest: feeTermsDigest(fees) }, friction: { YES: friction, NO: friction }, feeClass: "quadratic" as const, multiplier: 1 as const, override: false as const },
    assumptions: { observedMs: nowMs, receivedMs: nowMs, sha256: digest({ YES: friction, NO: friction }) },
  };
}

test("rejected STRIKE evaluations keep the specific reason instead of NO_INTENT", () => {
  assert.equal(strikeReasonCode("NO_NET_EDGE_OR_SIZE"), "no_net_edge_or_size");
  assert.equal(strikeDecisionOutcome("NO_NET_EDGE_OR_SIZE", false), "PASS");
  assert.equal(strikeDecisionOutcome("BRTI_WINDOW_INCOMPLETE", false), "BLOCKED");
  assert.equal(strikeDecisionOutcome("BOOK_UNAVAILABLE", false), "BLOCKED");
  assert.equal(strikeDecisionOutcome("FEE_EVIDENCE_UNAVAILABLE", false), "BLOCKED");
  assert.equal(strikeDecisionOutcome("NO_BUDGET", false), "BLOCKED");
  assert.equal(strikeDecisionOutcome("YES_IOC", true), "QUALIFIED");
  assert.equal(strikeDecisionOutcome("MARKET_UNAVAILABLE", false), "ERROR");
});

test("STRIKE live decisions record strategy identity, probabilities and null legacy crossing fields", () => {
  const x = snapshot();
  let evaluation;
  try { evaluation = evaluate(x, implementation); } catch { evaluation = null; }
  const row = normalizeStrikeLiveDecision({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
    policyHash: scope.policyHash, observedAtMs: x.market.settlement.nowMs, stage: "OBSERVATION",
    outcome: evaluation?.intent ? "QUALIFIED" : "PASS", reason: evaluation?.observation.reason ?? "NO_NET_EDGE_OR_SIZE",
    market: ticker, snapshot: x, evaluation: evaluation as never,
  });
  assert.ok(row);
  assert.equal(row!.strategy_version, STRIKE.version);
  assert.equal(row!.strategy_parameter_hash, PARAMETER_HASH);
  assert.equal(row!.facts.botId, "strike-quantitative-v4");
  assert.equal(row!.facts.previousBuffer, null);
  assert.equal(typeof row!.facts.yesProbability === "number" || row!.facts.yesProbability === null, true);
  assert.equal(row!.facts.velocity, 0);
  assert.equal(row!.facts.availableLiquidityHundredths, 4000);
  // Original public quote and BRTI evidence is captured with the live decision.
  // These are actual observations, not simulated fills or trading authority.
  assert.equal(row!.facts.v5EvidenceVersion, "WARREN_V5_GENUINE_MARKET_V1");
  assert.equal(row!.facts.v5YesBidMicros, 490000);
  assert.equal(row!.facts.v5NoBidMicros, 490000);
  assert.equal(row!.facts.v5YesAskMicros, 510000);
  assert.equal(row!.facts.v5NoAskMicros, 510000);
  assert.equal(row!.facts.v5YesBidDepthHundredths, 2000);
  assert.equal(row!.facts.v5NoBidDepthHundredths, 2000);
  assert.equal(row!.facts.v5ActualFillObserved, false);
  assert.equal(row!.facts.v5MarketCloseMs, closeMs);
  assert.notEqual(row!.reason_code, "no_intent");
});

test("missing market evidence stays observable and does not invent crossing metrics", () => {
  const facts = strikeObservationFacts({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
    observedAtMs: Date.now(), stage: "OBSERVATION", outcome: "BLOCKED", reason: "BRTI_UNAVAILABLE", market: ticker,
  });
  assert.equal(facts.btcPrice, null);
  assert.equal(facts.yesProbability, null);
  assert.equal(facts.previousBuffer, null);
  assert.equal(facts.decisionReason, "brti_unavailable");
});

test("recovery facts stay distinct from current-market valuation fields", () => {
  const facts = strikeObservationFacts({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
    observedAtMs: Date.now(), stage: "OBSERVATION", outcome: "PASS", reason: "NO_NET_EDGE_OR_SIZE", market: ticker,
    snapshot: snapshot(), evaluation: {
      intent: null, observation: { reason: "NO_NET_EDGE_OR_SIZE", action: "ABSTAIN", ticker, pYes: 0.51 },
      estimate: { market: ticker, remainingMs: 90_000, yesProbability: 0.51, noProbability: 0.49, uncertainty: 0.04,
        yesAskMicros: 510_000, noAskMicros: 510_000, grossEdgeMicros: -100, netEdgeMicros: -200, feeMicros: 100 },
      diagnostics: {},
    },
    facts: {
      currentEvaluatedMarket: ticker, recoveryMarket: "KXBTC15M-26NOV271745-45",
      recoveryIntentId: "b34b4059-27ce-4894-a160-989815657ec9",
      originalClientOrderId: "v13p-b34b4059-27ce-4894-a160-989815657ec9",
      recoveryStatus: "ACK_ABSENT_AFTER_FINAL_SETTLEMENT", executionRestriction: "ACK_ABSENT_AFTER_FINAL_SETTLEMENT",
      submittedOrdersAreRecovery: false,
    },
  });
  assert.equal(facts.currentEvaluatedMarket, ticker);
  assert.equal(facts.recoveryMarket, "KXBTC15M-26NOV271745-45");
  assert.equal(facts.submittedOrdersAreRecovery, false);
  assert.equal(typeof facts.yesProbability, "number");
});

test("independently available BRTI facts persist when the snapshot cannot be built", () => {
  const facts = strikeObservationFacts({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
    observedAtMs: Date.now(), stage: "OBSERVATION", outcome: "BLOCKED", reason: "WARMING_UP", market: ticker,
    facts: {
      btcPrice: 45010.25, target: 45023.61, btcPriceStale: false, brtiSourceAtMs: 1_800_000_000_000,
      availableHistoricalSamples: 20, requiredHistoricalSamples: 121, missingSampleCount: 101,
      executableYesPriceMicros: 65_000, remainingMs: 500_000, refusalStage: "WARMUP", refusalReason: "WARMING_UP",
      yesProbability: null,
    },
  });
  assert.equal(facts.btcPrice, 45010.25);
  assert.equal(facts.target, 45023.61);
  assert.equal(facts.yesProbability, null);
  assert.equal(facts.availableHistoricalSamples, 20);
  assert.equal(facts.executableYesPriceMicros, 65_000);
});

test("scheduled workers are not reported as evaluating without a successful cycle", () => {
  assert.equal(strikeWorkerPhase({ scheduled: true, monitor: null, nowMs: 10_000 }), "SCHEDULED");
  assert.equal(strikeWorkerPhase({ scheduled: false, monitor: null, nowMs: 10_000 }), "STOPPED");
  assert.equal(strikeWorkerPhase({
    scheduled: true, nowMs: 20_000,
    monitor: { accountId: "a", ownerId: "o", phase: "EVALUATING", cycles: 3, lastEvaluationAtMs: 19_500,
      lastSuccessAtMs: 19_500, lastReason: "no_net_edge_or_size", lastOutcome: "PASS", heartbeatAtMs: 19_500 },
  }), "EVALUATING");
  assert.equal(strikeWorkerPhase({
    scheduled: true, nowMs: 40_000,
    monitor: { accountId: "a", ownerId: "o", phase: "EVALUATING", cycles: 3, lastEvaluationAtMs: 19_500,
      lastSuccessAtMs: 19_500, lastReason: "no_net_edge_or_size", lastOutcome: "PASS", heartbeatAtMs: 19_500 },
  }), "STALE");
});

test("probability abstentions keep the available stake separate from an unplaced order", () => {
  const x = snapshot();
  x.risk.cash = "52304400";
  const originalRisk = structuredClone(x.risk);
  const evaluation = evaluate(x, implementation);
  assert.equal(evaluation.observation.reason, "WIN_PROBABILITY_BELOW_TARGET");
  assert.equal(evaluation.intent, null);
  assert.equal(strikeDecisionOutcome(evaluation.observation.reason, false), "PASS");
  assert.equal(strikeDecisionOutcome("CLOSE_GUARD", false), "PASS");
  const row = normalizeStrikeLiveDecision({
    accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
    observedAtMs: x.market.settlement.nowMs, stage: "OBSERVATION", outcome: "PASS",
    reason: evaluation.observation.reason, snapshot: x, evaluation,
  })!;
  assert.equal(row.configured_stake_cents, 2000);
  assert.equal(row.facts.savedStakeLimitMicros, "20000000");
  assert.equal(row.facts.remainingStakeBudgetMicros, "20000000");
  assert.equal(row.facts.proposedOrderReserveMicros, "0");
  assert.equal(row.facts.targetWinProbability, 0.67);
  assert.equal(row.facts.decisionStatus, "PASS");
  assert.match(row.reason_detail, /Waiting for a signal.*67%/);
  assert.deepEqual(x.risk, originalRisk);
});

test("reported entry headroom respects reserved cash and each existing exposure limit", () => {
  const cases: Array<[Partial<Snapshot["risk"]>, string | null]> = [
    [{cash: "52304400", reserved: "45000000"}, "7304400"],
    [{allocationRemaining: "3000000"}, "3000000"],
    [{marketRisk: "19000000"}, "1000000"],
    [{correlatedRisk: "18000000"}, "2000000"],
    [{cash: "1000000", reserved: "2000000"}, "0"],
    [{marketRisk: "21000000"}, "0"],
    [{cash: "unknown"}, null],
  ];
  for (const [patch, expected] of cases) {
    const x = snapshot();
    Object.assign(x.risk, patch);
    const facts = strikeObservationFacts({
      accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
      observedAtMs: x.market.settlement.nowMs, stage: "OBSERVATION", outcome: "PASS",
      reason: "NO_NET_EDGE_OR_SIZE", snapshot: x,
    });
    assert.equal(facts.remainingStakeBudgetMicros, expected);
    assert.equal(facts.proposedOrderReserveMicros, null);
  }
});

test("unreportable configured stakes cannot hide a rejected observation", () => {
  const cases: Array<[string, number | null]> = [
    ["0", null], ["1", null], ["unknown", null],
    ["10000", 1], ["21474836470000", 2147483647], ["21474836480000", null],
  ];
  for (const [stake, expected] of cases) {
    const x = snapshot();
    x.risk.stakeLimit = stake;
    const row = normalizeStrikeLiveDecision({
      accountId: "strike-account", ownerId: "11111111-1111-4111-8111-111111111111",
      observedAtMs: x.market.settlement.nowMs, stage: "OBSERVATION", outcome: "BLOCKED",
      reason: "BUDGET_UNAVAILABLE", snapshot: x,
    })!;
    assert.ok(row);
    assert.equal(row.configured_stake_cents, expected);
    assert.equal(row.facts.savedStakeLimitMicros, stake);
    assert.equal(row.outcome, "BLOCKED");
  }
});

test("fresh refusal heartbeats remain awaiting data; only an absent heartbeat is stale", () => {
  const monitor={accountId:"a",ownerId:"o",phase:"AWAITING_MARKET_DATA" as const,cycles:50,lastEvaluationAtMs:1000,
    lastSuccessAtMs:1000,lastReason:"market_unavailable",lastOutcome:"ERROR" as const,heartbeatAtMs:39500};
  assert.equal(strikeWorkerPhase({scheduled:true,monitor,nowMs:40000}),"AWAITING_MARKET_DATA");
  assert.equal(strikeWorkerPhase({scheduled:true,monitor:{...monitor,phase:"ERROR"},nowMs:40000}),"ERROR");
  assert.equal(strikeWorkerPhase({scheduled:true,monitor,nowMs:48000}),"STALE");
  assert.equal(strikeWorkerPhase({scheduled:true,monitor:{...monitor,heartbeatAtMs:41000},nowMs:40000}),"STALE");
  assert.equal(strikeWorkerPhase({scheduled:false,monitor,nowMs:48000}),"STOPPED");
});
