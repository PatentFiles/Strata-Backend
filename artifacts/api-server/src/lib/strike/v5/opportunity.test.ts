import assert from "node:assert/strict";
import test from "node:test";
import { feeTermsDigest, type FeeEvidence } from "../../warren-value/v3/fees";
import { calibratedYesProbability, trainV5Calibration, wilson95, type CalibrationArtifact } from "./probability";
import { planV5, V5_EXECUTION_AUTHORITY, type V5Input } from "./opportunity";

const NOW = Date.parse("2026-12-22T20:10:00Z");
const MARKET = "KXBTC15M-26DEC222015-15";
const hash = "a".repeat(64);
function fees(now = NOW): FeeEvidence {
  const body = {
    version: "WV3_FEE_EVIDENCE" as const, market: MARKET, accountBinding: hash,
    verifiedAtMs: now - 100, validUntilMs: now + 5_000, scheduleDigest: hash,
    marketMetadataDigest: hash, precision: "DIRECT_0_0001" as const,
    makerRatePpm: 0, takerRatePpm: 70_000,
    settlementFeeMicrosPerHundredth: "0",
  };
  return { ...body, termsDigest: feeTermsDigest(body) };
}
function qualified(now = NOW): CalibrationArtifact {
  // SYNTHETIC fixture only: never pass this artifact to production.
  const score = { markets: 100, brier: 0.10, logLoss: 0.32, expectedCalibrationError: 0.025 };
  return {
    version: "WARREN_V5_CALIBRATION_1", method: "PLATT_LOGISTIC",
    inputDigest: hash, trainedThroughMs: now - 1_000_000,
    evaluatedThroughMs: now - 100_000,
    sampleCounts: { train: 300, validation: 100, test: 100 },
    intercept: 0, slope: 1,
    validation: { raw: score, calibrated: score }, holdout: { raw: score, calibrated: score },
    admittedForOpportunityScreening: true, refusal: null,
  };
}
function estimate(now = NOW, verified = true, fill = 900_000) {
  return {
    verified, observedAtMs: now - 1_000, fillProbabilityPpm: fill,
    adverseMicrosPerContract: 1_000, latencyMicrosPerContract: 1_000,
    nonFillCostMicrosPerOrder: 0,
  };
}
function input(): V5Input {
  return {
    market: MARKET, nowMs: NOW, closeMs: NOW + 300_000,
    sourceObservedAtMs: NOW - 300, bookObservedAtMs: NOW - 150, tickMicros: 10_000,
    quoteSequence: 12, rawYesProbability: 0.7, modelUncertainty: 0.02,
    calibration: qualified(), fees: fees(), accountBinding: hash,
    yes: { bidMicros: 400_000, askMicros: 420_000, bidDepthContracts: 5, askDepthContracts: 5 },
    no: { bidMicros: 580_000, askMicros: 600_000, bidDepthContracts: 5, askDepthContracts: 5 },
    cashMicros: "50000000", reservedMicros: "0", stakeLimitMicros: "20000000",
    allocationRemainingMicros: "20000000", exchangeRemainingContracts: 100,
    tradesInMarket: 0, lastSubmittedAtMs: null,
    held: null, activeMaker: null, unresolvedOrder: false, kill: false, stop: false,
    taker: estimate(), maker: estimate(NOW, true, 500_000),
  };
}

test("cannot claim live execution authority from the V5 research planner", () => {
  assert.equal(V5_EXECUTION_AUTHORITY, "NONE");
});
test("rejects unqualified chronological calibration rather than inventing 85% accuracy", () => {
  const x = input();
  x.calibration = { ...x.calibration, admittedForOpportunityScreening: false };
  assert.equal(planV5(x).action, "ABSTAIN");
  assert.equal(planV5(x).reason, "MODEL_NOT_CHRONOLOGICALLY_QUALIFIED");
});
test("identifies positive fee-adjusted expected value below the old 67% threshold", () => {
  const x = input();
  x.rawYesProbability = 0.60;
  x.maker.verified = false;
  const plan = planV5(x);
  assert.equal(plan.action, "BUY_IOC");
  if (plan.action !== "BUY_IOC") throw new Error("not_ioc");
  assert.equal(plan.side, "YES");
  assert.ok(plan.expectedNetMicros!==null && plan.expectedNetMicros > 0);
  assert.equal(plan.target85Met, false);
  assert.ok(plan.quantityContracts <= 5);
  assert.equal(plan.clientOrderId, planV5(x).action === "BUY_IOC" ? (planV5(x) as typeof plan).clientOrderId : "");
});
test("rejects unaffordable, unprofitable, and stale entry candidates", () => {
  const noBudget = input();
  noBudget.cashMicros = "10000";
  assert.equal(planV5(noBudget).action, "ABSTAIN");
  const expensive = input();
  expensive.rawYesProbability = 0.50;
  expensive.modelUncertainty = 0.05;
  assert.equal(planV5(expensive).action, "ABSTAIN");
  const stale = input();
  stale.bookObservedAtMs -= 2_000;
  assert.equal(planV5(stale).reason, "STALE_OR_CLOSING_MARKET");
});
test("can propose maker quotes only with independently verified execution evidence", () => {
  const x = input();
  x.taker.verified = false;
  const maker = planV5(x);
  assert.equal(maker.action, "QUOTE_MAKER");
  if (maker.action !== "QUOTE_MAKER") throw new Error("not_maker");
  assert.ok(maker.priceMicros < x.yes.askMicros);
  assert.ok(maker.priceMicros > x.yes.bidMicros);
  x.activeMaker = { orderId: "existing-order", side: "YES", priceMicros: maker.priceMicros };
  assert.equal(planV5(x).reason, "RESTING_ORDER_ALREADY_ACTIVE");
  x.activeMaker.priceMicros -= x.tickMicros;
  const cancel = planV5(x);
  assert.equal(cancel.action, "CANCEL_MAKER");
  if (cancel.action !== "CANCEL_MAKER") throw new Error("not_cancel");
  assert.equal(cancel.orderId, "existing-order");
});
test("does not create a second trade with unknown acknowledgements or stopped accounts", () => {
  const x = input();
  x.unresolvedOrder = true;
  assert.equal(planV5(x).reason, "UNRESOLVED_ORDER_RECONCILIATION");
  x.unresolvedOrder = false;
  x.kill = true;
  assert.equal(planV5(x).reason, "ACCOUNT_STOPPED");
});
test("held positions do not scale-in and exit only when liquidation beats hold value", () => {
  const x = input();
  x.held = { side: "YES", contracts: 2 };
  assert.equal(planV5(x).reason, "HOLD_HIGHER_VALUE_THAN_EXIT");
  x.rawYesProbability = 0.55;
  x.modelUncertainty = 0;
  x.yes = { bidMicros: 700_000, askMicros: 720_000, bidDepthContracts: 5, askDepthContracts: 5 };
  x.no = { bidMicros: 280_000, askMicros: 300_000, bidDepthContracts: 5, askDepthContracts: 5 };
  const exit = planV5(x);
  assert.equal(exit.action, "SELL_IOC");
  if (exit.action !== "SELL_IOC") throw new Error("not_exit");
  assert.equal(exit.quantityContracts, 2);
});
test("multiple entries require reconciliation, cooldown and per-market limits", () => {
  const x = input();
  x.lastSubmittedAtMs = NOW - 1_000;
  assert.equal(planV5(x).reason, "TRADE_COOLDOWN");
  x.lastSubmittedAtMs = NOW - 6_000;
  x.tradesInMarket = 4;
  assert.equal(planV5(x).reason, "MARKET_TRADE_LIMIT");
});
test("never assumes that the top bid can sell more contracts than its depth", () => {
  const x = input();
  x.held = { side: "YES", contracts: 4 };
  x.yes.bidDepthContracts = 1;
  assert.equal(planV5(x).reason, "EXIT_DEPTH_INSUFFICIENT");
});
test("calibration splits chronologically, disallows duplicates and lookahead", () => {
  const rows = Array.from({ length: 500 }, (_, i) => {
    const closeMs = NOW - (500 - i) * 900_000;
    return { ticker: "KXBTC15M-TEST-" + i, closeMs, observedAtMs: closeMs - 60_000,
      rawYesProbability: i % 2 ? 0.6 : 0.4, actualYes: i % 2 === 1 };
  });
  const model = trainV5Calibration(rows);
  assert.deepEqual(model.sampleCounts, { train: 300, validation: 100, test: 100 });
  assert.equal(model.trainedThroughMs < model.evaluatedThroughMs, true);
  assert.ok(calibratedYesProbability(0.5, model) > 0);
  assert.throws(() => trainV5Calibration([...rows,rows[0]!]), /duplicate/);
  assert.throws(() => trainV5Calibration([{...rows[0]!, observedAtMs: rows[0]!.closeMs+1}]), /lookahead/);
  const insufficient = trainV5Calibration(rows.slice(0,20));
  assert.equal(insufficient.admittedForOpportunityScreening, false);
});
test("Wilson intervals separate observed win rates from forecasts", () => {
  assert.equal(wilson95(0, 0), null);
  assert.ok(wilson95(85, 100)![0] < 0.85);
  assert.ok(wilson95(85, 100)![1] > 0.85);
});
