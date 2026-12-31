import test from "node:test";
import assert from "node:assert/strict";
import {
  V13_CHAMPION_PARAMETER_SET,
  V13_CHAMPION_PARAMETER_HASH,
  V13_ENTRY_POLICY_VERSION,
} from "@workspace/v13-strategy";
import {
  DIRECT_ENTRY_CASH_RISK_VERSION,
  cashRiskModelFingerprint,
  cashRiskFeeFingerprint,
} from "../v13EntryCashRisk";
import { prepareDirectPrecisionBounds } from "../directPrecisionCashBounds";
import {
  DIRECT_ROUNDING_EVIDENCE_VERSION,
  type DirectAccountRoundingEvidence,
} from "../strata/directAccountRoundingEvidence";
import { digest } from "./types";
import type { V13VerifiedFeeEvidence } from "../v13LiveMoneyEntryPreflight";
const evidence = (): DirectAccountRoundingEvidence => ({
  version: DIRECT_ROUNDING_EVIDENCE_VERSION,
  accountId: "12345678-1234-1234-1234-123456789abc",
  subaccount: 1,
  exchangeIndex: 2,
  executionCredentialFingerprint: "a".repeat(64),
  verificationCredentialFingerprint: "b".repeat(64),
  documentationPolicyDigest: policyDigest,
  scopeGeneration: 1,
  authorityIssuedAtMs: 1000,
  authorityExpiresAtMs: null,
  runId: run,
  releaseSha: release,
  controlEpoch: "7",
  ownerDecisionDigest: "b".repeat(64),
  routingRulesDigest: controlledRunRules,
  observedAtMs: 2000,
  expiresAtMs: 17000,
  balanceResponseDigest: "d".repeat(64),
  keyMetadataDigest: "e".repeat(64),
});
const grid = {
  structure: "deci_cent" as const,
  ranges: [{ start: "0.0000", end: "1.0000", step: "0.0001" }],
};
function fixture(
  price = 0.52,
  side: "YES" | "NO" = "YES",
  contracts = 9,
  policyHash = "a".repeat(64),
): V13VerifiedFeeEvidence {
  const model = {
    version: DIRECT_ENTRY_CASH_RISK_VERSION,
    roundingEvidence: evidence(),
    marketTicker: "KXBTC15M-TEST-000",
    side,
    policyHash,
    artifactDigest: "b".repeat(64),
    feeMetadataDigest: "c".repeat(64),
    seriesDigest: "d".repeat(64),
    gridDigest: digest(grid),
  };
  const b = prepareDirectPrecisionBounds(
    Array.from({ length: 9999 }, (_, i) => i + 1),
    side,
  )!(price)!;
  const cashRisk = {
    ...model,
    gridEvidence: structuredClone(grid),
    modelFingerprint: cashRiskModelFingerprint(model),
    entryCashDebitPerContractMicros: b.cash,
    entryTradeFeePerContractMicros: b.trade,
    exitLossPerContractMicros: b.exit,
  };
  const fee = {
    policyVersion: "test",
    sourceUrl: "test",
    formulaVersion: "test",
    verifiedAtMs: 2000,
    fingerprint: "",
    contracts,
    limitPrice: price,
    cashRisk,
    reservedEntryFeeCents: Math.ceil((b.trade * contracts) / 10000),
    reservedExitFeeCents: Math.ceil((b.exit * contracts) / 10000),
  };
  fee.fingerprint = cashRiskFeeFingerprint(fee);
  return fee;
}

import { CLASS_IOC_V2, type ClassExecutionCeiling } from "../v13ClassIocTerms";
import { preflightV13LiveMoneyEntry } from "../v13LiveMoneyEntryPreflight";
import { computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy } from "../v13LiveMoneyRisk";

const policy = (): V13ApprovedLiveMoneyPolicy => {
  const p: V13ApprovedLiveMoneyPolicy = {
    id: "v13-live-1",
    version: 1,
    supersedesPolicyId: null,
    state: "APPROVED",
    strategyVersion: "V1.3",
    strategyParameterSetId: V13_CHAMPION_PARAMETER_SET.id,
    strategyParameterHash: V13_CHAMPION_PARAMETER_HASH,
    championSelectionReviewId: "final-champion-review-2026-10-07",
    championSelectionEvidenceHash: "a".repeat(64),
    championSelectedBy: "operator",
    championSelectedAt: new Date("2026-10-07T02:55:00.000Z"),
    capitalLimitCents: 2_000_000,
    maxEntryStakeCents: 500_000,
    maxEntryAllInCents: 510_000,
    maxOpenPositions: 1,
    maxDailyLossCents: 2_000_000,
    maxTotalLossCents: 2_000_000,
    maxQuoteAgeMs: 1_000,
    maxFeeEvidenceAgeMs: 15_000,
    feePolicyVersion: "standing-fee-policy-v1",
    feeSourceUrl: "https://fee-source.invalid/schedule",
    feeFormulaVersion: "quadratic-fee-v1",
    requireFullDepth: true,
    entryTimeInForce: "IOC",
    entryLimitSource: "SIGNAL_REFERENCE_OFFER",
    policyHash: null,
    createdBy: "operator",
    approvedBy: "operator",
    approvedAt: new Date("2026-10-07T03:00:00.000Z"),
  };
  p.policyHash = computeV13LiveMoneyPolicyHash(p);
  return p;
};

import {
  ORIGINAL,
  REVERSED,
  type Mode,
  type DirectionPin,
  type LockedView,
  type OwnerSnapshot,
  previewDirection,
  selectEntry,
  assertSelectedBook,
  assertDirectionFinal,
} from "./championDirection";
import { type DirectEvaluation, assertDirectEntryQuoteEvidence } from "./directEntrySource";
import { controlledRunRules, policyDigest } from "../strata/directRoundingReviewEvidence";
import { bindClassCeiling } from "../strata/bindClassCeiling";
import { ProductionExecutor } from "./executor";
import { encodeProductionOrder } from "./transport";
import type { MarketEvidence, Request } from "./types";
import { renewedClassScope } from "./championPriceRefusal";
const release = "1".repeat(40),
  run = "00000000-1111-4222-b333-444444444444";
const tick = 5000,
  owner = "operator",
  preset = "strata-cash-all-in-no-loss-v1",
  market = "KXBTC15M-TEST-000";
const env = {
  NODE_ENV: "production",
  RAILWAY_GIT_COMMIT_SHA: release,
  STRATA_DIRECT_PRECISION_ENABLED: "true",
  STRATA_DIRECT_PRECISION_RELEASE_SHA: release,
  STRATA_DIRECT_OWNER_RUN_SHA: release,
  STRATA_NATIVE_ZERO_RECROSS_ENABLED: "true",
  STRATA_NATIVE_ZERO_RECROSS_SHA: release,
  STRATA_LIVE_BRTI_ENABLED: "true",
  STRATA_LIVE_BRTI_SHA: release,
  STRATA_CF_BRTI_SHADOW_ENABLED: "true",
  STRATA_CF_BRTI_5HZ_SHADOW_ENABLED: "true",
  STRATA_DIRECT_CHAMPION_IOC_V2_SHA: release,
  STRATA_DIRECT_FIRST_READ_BATCH_SHA: release,
};
const proposed = (
  mode: Mode,
  dir: "UP" | "DOWN" = "UP",
  cls: "SCOUT" | "CONFIRM" = "SCOUT",
  offer = 5100,
  opposite = 5000,
  amount = 500,
  party = owner,
) => {
  const p = policy(),
    account = evidence().accountId;
  Object.assign(p, {
    createdBy: party, approvedBy: party, championSelectedBy: party,
    id: "class-v2-" + release + "-" + "6".repeat(64),
    version: 3,
    supersedesPolicyId: "class-v2-" + release + "-" + "2".repeat(64),
    entryLimitSource: CLASS_IOC_V2,
    entryPolicyVersion: V13_ENTRY_POLICY_VERSION,
    capitalLimitCents: amount,
    maxEntryStakeCents: amount,
    maxEntryAllInCents: amount,
    maxDailyLossCents: amount,
    maxTotalLossCents: amount,
    feePolicyVersion: "test",
    feeSourceUrl: "test",
    feeFormulaVersion: "test",
    maxFeeEvidenceAgeMs: 5000,
    maxQuoteAgeMs: 5000,
    championSelectedAt: new Date(800),
    approvedAt: new Date(1200),
    championDirectionMode: mode,
    championDirectionRevision: 7,
  });
  const ph = (p.policyHash = computeV13LiveMoneyPolicyHash(p));
  const pin: DirectionPin = {
    mode,
    ownerId: party,
    accountId: account,
    runId: run,
    epoch: "7",
    generation: 1,
    policyId: p.id,
    policyHash: ph,
    revision: 3,
    stakeCents: amount,
    directionRevision: 7,
    releaseSha: release,
    credentialFingerprint: "a".repeat(64),
    ownerDecision: "b".repeat(64),
    holder: "fixture-holder",
    token: "17",
  };
  const up = dir === "UP",
    buffer = (cls === "CONFIRM" ? 20 : 10) * (up ? 1 : -1);
  const y = up ? offer : opposite,
    n = up ? opposite : offer;
  const s: DirectEvaluation = {
    account_id: account,
    owner_user_id: party,
    evaluation_source: "direct_simulation_v1",
    execution_environment: "SIMULATION",
    strategy_parameter_set_id: p.strategyParameterSetId,
    strategy_parameter_hash: p.strategyParameterHash,
    worker_pin: {
      releaseSha: release,
      holderId: pin.holder,
      fencingToken: pin.token,
      credentialFingerprint: pin.credentialFingerprint,
    },
    id: "obs-1",
    market_ticker: market,
    crossing_key: market + ":first",
    entry_policy_version: V13_ENTRY_POLICY_VERSION,
    evaluated_at: new Date(tick).toISOString(),
    original_oldest_ms: tick - 300,
    market_open_ms: 1000,
    market_close_ms: 901000,
    btc_price: 50000 + buffer,
    target: 50000,
    signed_buffer: buffer,
    velocity: up ? 26 : -26,
    previous_side: up ? "DOWN" : "UP",
    up_offer: y / 10000,
    down_offer: n / 10000,
    entry_offer: offer / 10000,
    signal: cls,
    direction: dir,
    qualifying_trigger: true,
    fresh_cross: true,
    crossing_consumed: true,
    position_was_open: false,
    feed_freshness: "current",
    btc_provider_age_ms: 100,
    btc_receive_age_ms: 75,
    market_age_ms: 300,
    direct_quote_evidence: {
      timestampAuthority: "LOCAL_RECEIPT_ONLY",
      started: tick - 50,
      headers: tick - 25,
      completed: tick - 10,
      yesBid: 10000 - n,
      noBid: 10000 - y,
      digest: "d".repeat(64),
      normalizedBookDigest: "f".repeat(64),
    },
  };
  return { s, p, pin };
};
function inspect(mode: Mode, dir: "UP" | "DOWN", cls: "SCOUT" | "CONFIRM", ask = 5000, amount = 500, party = owner) {
  const { s, p, pin } = proposed(mode, dir, cls, 5100, 5000, amount, party);
  const start = JSON.stringify(s);
  assertDirectEntryQuoteEvidence(s, tick + 50);
  const choice = selectEntry(pin, s, tick + 50);
  const side = choice.side,
    fee = fixture(ask / 10000, side, Math.max(31, Math.ceil(amount / 10)), pin.policyHash);
  fee.verifiedAtMs = tick + 55;
  const c = bindClassCeiling(p, s.account_id, party, s, fee.cashRisk, env);
  assert.ok(c, "synthetic class binding");
  const locked: LockedView = {
    pin,
    policy: p,
    terms: c,
    active: true,
    revoked: false,
    stakeCents: amount,
    stakeRevision: 3,
    presetId: preset,
    holdPolicyHash: pin.policyHash,
  };
  const price = (ask / 10000).toFixed(4);
  const book: MarketEvidence = {
    observedAtMs: tick + 55,
    bestAskDollars: price,
    bestBidDollars: "0.4600",
    asks: [{ priceDollars: price, availableContracts: "105.00" }],
    bids: [],
    fee,
  };
  assertSelectedBook(pin, locked, s, choice, book, tick + 80);
  const input = {
    policy: p,
    strategyParameterSetId: s.strategy_parameter_set_id,
    strategyParameterHash: s.strategy_parameter_hash,
    signal: s.signal,
    direction: choice.executionDirection,
    referenceOffer: s.entry_offer,
    bestAskDollars: price,
    askLevels: book.asks,
    quoteAgeMs: 25,
    nowMs: tick + 80,
    feeEvidence: fee,
    availableCashCents: amount,
    capitalRemainingCents: amount,
    openPositions: 0,
    realizedDailyLossCents: 0,
    realizedTotalLossCents: 0,
    configuredStakeCents: amount,
    noLossCap: true,
    requireCashRisk: true,
    holdPolicyHash: pin.policyHash,
    retainQualifiedReference: true,
    sealQualifiedCeiling: true,
    executionCeiling: c,
  };
  const pf = preflightV13LiveMoneyEntry(input);
  assert.ok(pf.ok, pf.ok ? "" : pf.reason);
  assert.ok(pf.cashRisk && pf.selectedFeeEvidence);
  const request: Request = {
    market,
    side,
    action: "BUY",
    contracts: pf.plan.contracts,
    limitMicros: Math.round(pf.plan.limitPrice * 1e6),
    timeInForce: "IOC",
    reduceOnly: false,
    clientOrderId: "v13p-" + run,
  };
  const proof = pf.cashRisk,
    reserved = String(pf.plannedAllInCents * 10000),
    prepared = { ...book, fee: pf.selectedFeeEvidence };
  const final = (
    o: Partial<{
      v: LockedView;
      s: DirectEvaluation;
      choice: typeof choice;
      book: MarketEvidence;
      request: Request;
      reserved: string;
      now: number;
    }> = {},
  ) =>
    assertDirectionFinal(
      pin,
      o.v ?? locked,
      o.s ?? s,
      o.choice ?? choice,
      prepared,
      o.book ?? book,
      o.request ?? request,
      proof,
      o.reserved ?? reserved,
      o.now ?? tick + 2256,
    );
  final();
  assert.equal(JSON.stringify(s), start);
  return { s, p, pin, c, choice, locked, request, proof, reserved, book, final, input };
}
const stopped: OwnerSnapshot = {
  ownerId: owner,
  accountId: evidence().accountId,
  sessionHash: "f".repeat(64),
  auth: "aal2",
  sessionExpires: 16000,
  currentMode: ORIGINAL,
  directionRevision: 2,
  selectionRevision: 4,
  stakeCents: 500,
  stakeRevision: 2,
  policyHash: "a".repeat(64),
  policyId: "prior",
  releaseSha: release,
  credentialFingerprint: "a".repeat(64),
  controlEpoch: "7",
  stoppedState: "STOPPED_ELIGIBLE",
  classDecision: "2".repeat(64),
  signedFlatAt: 4600,
  availableMicros: 5000000,
  stopped: true,
  released: true,
  armed: false,
  pendingStarts: 0,
  openPositions: 0,
  reservedMicros: 0,
  unresolved: 0,
  reconciled: true,
  recoveryRequired: false,
};
test("orders disabled and no live authority", () => {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.ok(
    process.permission &&
      !process.permission.has("net") &&
      !process.permission.has("child") &&
      !process.permission.has("addons"),
  );
});
test("explicit stop, reverse, stop, return to original with distinct reviews", () => {
  const preview = previewDirection(stopped, REVERSED, tick);
  const restore = previewDirection(
    { ...stopped, currentMode: REVERSED, directionRevision: 3, policyHash: "2".repeat(64) },
    ORIGINAL,
    tick,
  );
  assert.equal(preview.terms.mapping, "UP → NO, DOWN → YES");
  assert.equal(restore.terms.mapping, "UP → YES, DOWN → NO");
  assert.notEqual(preview.scopeHash, restore.scopeHash);
  assert.equal(preview.executionAuthority, "NONE");
  for (const change of [
    { currentMode: REVERSED },
    { stopped: false },
    { released: false },
    { armed: true },
    { pendingStarts: 1 },
    { openPositions: 1 },
    { reservedMicros: 1 },
    { unresolved: 1 },
    { recoveryRequired: true },
    { reconciled: false },
    { availableMicros: 4999999 },
    { sessionExpires: tick },
    { signedFlatAt: tick + 1 },
    { auth: "aal1" },
  ])
    assert.throws(() => previewDirection({ ...stopped, ...change } as OwnerSnapshot, REVERSED, tick));
  assert.throws(() => previewDirection(stopped, "unknown" as Mode, tick));
});
test("changing mode changes policy hash and absent and null retain legacy hash", () => {
  const { p } = proposed(ORIGINAL),
    { p: q } = proposed(REVERSED);
  assert.notEqual(p.policyHash, q.policyHash);
  const a = { ...p };
  delete a.championDirectionMode;
  delete a.championDirectionRevision;
  assert.equal(
    computeV13LiveMoneyPolicyHash(a),
    computeV13LiveMoneyPolicyHash({ ...a, championDirectionMode: null }),
  );
  assert.notEqual(computeV13LiveMoneyPolicyHash(a), p.policyHash);
});
for (const mode of [ORIGINAL, REVERSED] as const)
  for (const dir of ["UP", "DOWN"] as const)
    for (const cls of ["SCOUT", "CONFIRM"] as const)
      test(mode + " " + cls + " " + dir + " to final wire representation only", () => {
        const cap = cls === "SCOUT" ? 5200 : 5300;
        const a = inspect(mode, dir, cls, cap);
        const yes = (mode === REVERSED) === (dir === "DOWN");
        assert.equal(a.request.side, yes ? "YES" : "NO");
        assert.equal(a.choice.selectedTicks, mode === REVERSED ? 5000 : 5100);
        assert.equal(a.request.limitMicros, cap * 100);
        assert.equal(a.proof.budgetCents, 500);
        assert.equal(a.proof.reservedExitFeeCents, 0);
        assert.ok(+a.reserved <= 5000000 && +a.reserved > 0);
        const wire = encodeProductionOrder(a.request);
        assert.equal(wire.side, yes ? "bid" : "ask");
        assert.equal(wire.price, ((yes ? cap : 10000 - cap) / 10000).toFixed(4));
        assert.equal(wire.time_in_force, "immediate_or_cancel");
        assert.equal(wire.reduce_only, false);
        assert.throws(() => inspect(mode, dir, cls, cap + 1), /above_signal_ceiling/);
      });
test("do not qualify by opposite price and do not recreate the quote", () => {
  for (const cls of ["SCOUT", "CONFIRM"] as const)
    for (const dir of ["UP", "DOWN"] as const) {
      const cap = cls === "SCOUT" ? 5200 : 5300;
      const bad = proposed(REVERSED, dir, cls, cap + 1, 4900);
      assert.throws(() => selectEntry(bad.pin, bad.s, tick + 65), /classification/);
      const tooHigh = proposed(REVERSED, dir, cls, 4900, cap + 1);
      assert.throws(() => selectEntry(tooHigh.pin, tooHigh.s, tick), /above_cap/);
      const on = proposed(REVERSED, dir, cls, 4900, cap);
      assert.equal(selectEntry(on.pin, on.s, tick).selectedTicks, cap);
    }
});
test("every cent combination and both sides agree with the classifier and selected ceiling", () => {
  let checked = 0;
  for (const mode of [ORIGINAL, REVERSED] as const)
    for (const cls of ["SCOUT", "CONFIRM"] as const)
      for (const dir of ["UP", "DOWN"] as const) {
        const limit = cls === "SCOUT" ? 52 : 53;
        const { pin, s } = proposed(mode, dir, cls);
        for (let ref = 1; ref <= 99; ref++)
          for (let alt = 1; alt <= 99; alt++) {
            if (ref + alt <= 100) continue;
            const yes = dir === "UP" ? ref : alt,
              no = dir === "UP" ? alt : ref;
            const x = {
              ...s,
              up_offer: yes / 100,
              down_offer: no / 100,
              entry_offer: ref / 100,
              direct_quote_evidence: {
                ...s.direct_quote_evidence,
                yesBid: 10000 - 100 * no,
                noBid: 10000 - 100 * yes,
              },
            };
            const valid = ref <= limit && (mode === ORIGINAL || alt <= limit);
            let result;
            try {
              result = selectEntry(pin, x, tick);
            } catch (err) {
              if (valid) throw err;
            }
            assert.equal(!!result, valid);
            if (result) assert.equal(result.selectedTicks, (mode === ORIGINAL ? ref : alt) * 100);
            checked++;
          }
      }
  assert.equal(checked, 38808);
});
test("separation, fresh cross, original offer and velocity unchanged", () => {
  const { pin, s } = proposed(REVERSED);
  for (const n of [8, 15])
    assert.equal(
      selectEntry(pin, { ...s, signed_buffer: n, btc_price: s.target + n }, tick).signal,
      "SCOUT",
    );
  for (const n of [7.99, 15.01, 19.99])
    assert.throws(() => selectEntry(pin, { ...s, signed_buffer: n, btc_price: s.target + n }, tick));
  for (const x of [
    { previous_side: "UP" },
    { velocity: -1 },
    { position_was_open: true },
    { price_retry_of: "earlier" },
    { feed_freshness: "old" },
    { entry_offer: 0.49 },
    { fresh_cross: false },
    { bot_strategy_id: "other" },
    { crossing_consumed: false },
    { qualifying_trigger: false },
    { up_offer: 0.5 },
    { direction: "DOWN" },
    { signed_buffer: 0 },
    { strategy_parameter_hash: "e".repeat(64) },
  ])
    assert.throws(() => selectEntry(pin, { ...s, ...x } as DirectEvaluation, tick));
});
test("no authority from original receipt, wrong account, stale amount, release, holder, generation or revoked run", () => {
  const a = inspect(REVERSED, "UP", "SCOUT");
  for (const change of [
    { ownerId: "other" },
    { accountId: "other" },
    { directionRevision: 8 },
    { stakeCents: 2000 },
    { mode: ORIGINAL },
    { holder: "former" },
    { token: "18" },
    { credentialFingerprint: "2".repeat(64) },
    { policyHash: "3".repeat(64) },
    { releaseSha: "2".repeat(40) },
    { epoch: "8" },
    { generation: 3 },
    { runId: "run2" },
    { ownerDecision: "a".repeat(64) },
    { revision: 2 },
  ])
    assert.throws(() => a.final({ v: { ...a.locked, pin: { ...a.pin, ...change } as DirectionPin } }));
  for (const change of [
    { revoked: true },
    { active: false },
    { stakeCents: 1500 },
    { stakeRevision: 4 },
    { presetId: "wrong" },
    { policy: { ...a.p, championDirectionMode: null } },
    { policy: { ...a.p, capitalLimitCents: 1000 } },
    { holdPolicyHash: "different" },
    { terms: { ...a.c, approvedCashCents: undefined } },
  ])
    assert.throws(() => a.final({ v: { ...a.locked, ...change } as LockedView }));
});
test("final refuses swapped or lost side, tampered request, changed reserve, fee, depth or clock", () => {
  const a = inspect(REVERSED, "UP", "SCOUT");
  for (const change of [
    { side: "YES" },
    { market: "OTHER" },
    { action: "SELL" },
    { timeInForce: "GTC" },
    { reduceOnly: true },
    { limitMicros: 530000 },
    { contracts: 99 },
    { postOnly: true },
  ])
    assert.throws(() => a.final({ request: { ...a.request, ...change } as Request }));
  for (const change of [
    { side: "YES" },
    { mode: ORIGINAL },
    { source: "changed" },
    { selectedTicks: 4900 },
  ])
    assert.throws(() => a.final({ choice: { ...a.choice, ...change } as typeof a.choice }));
  assert.throws(() => a.final({ reserved: "0" }));
  assert.throws(() => a.final({ s: { ...a.s, id: "other" } }));
  for (const change of [
    { observedAtMs: tick + 2300 },
    { asks: [] },
    { bestAskDollars: "0.5400" },
    { asks: [{ priceDollars: "0.5000", availableContracts: "0.02" }] },
    { fee: { ...a.book.fee, verifiedAtMs: tick + 2300 } },
    { fee: fixture(0.5, "YES", 31, a.pin.policyHash) },
  ])
    assert.throws(() => a.final({ book: { ...a.book, ...change } }));
  a.final({ now: tick + 2900 });
  assert.throws(() => a.final({ now: tick + 2901 }));
  assert.throws(() => a.final({ now: tick - 1 }));
});
test("final visible book and time only allow a complete current fill model within 500 cents", () => {
  const a = inspect(REVERSED, "DOWN", "CONFIRM");
  for (const change of [
    { configuredStakeCents: 501 },
    { capitalRemainingCents: 499 },
    { availableCashCents: 499 },
    { openPositions: 1 },
    { quoteAgeMs: 5001 },
    { nowMs: a.input.feeEvidence.verifiedAtMs + 5001 },
    { askLevels: [] },
    { askLevels: [{ priceDollars: "0.5000", availableContracts: "0.99" }] },
    { direction: "DOWN" as const },
    { holdPolicyHash: undefined },
    { requireCashRisk: false },
    { executionCeiling: undefined },
  ])
    assert.equal(preflightV13LiveMoneyEntry({ ...a.input, ...change }).ok, false);
});
test("same class price refusal may retain scope, no cross-mode or next-revision reuse", () => {
  const a = inspect(REVERSED, "UP", "SCOUT"),
    b = inspect(ORIGINAL, "UP", "SCOUT");
  assert.equal(renewedClassScope(a.c, { ...a.c, observedOffer: 0.52 }), true);
  assert.equal(renewedClassScope(a.c, b.c), false);
  assert.equal(renewedClassScope(a.c, { ...a.c, controlEpoch: "8" }), false);
});
test("a restarted executor cannot dispatch a staged item, in either direction", async () => {
  for (const mode of [ORIGINAL, REVERSED] as const) {
    const a = inspect(mode, "UP", "SCOUT");
    let mutations = 0,
      sends = 0;
    const ledger = {
      accountId: a.pin.accountId,
      transaction: async (fn: (client: unknown, acc: unknown) => Promise<unknown>) =>
        fn(
          {
            query: async (sql: string) => {
              if (!sql.startsWith("SELECT")) {
                mutations++;
                throw Error("unexpected_write");
              }
              return {
                rows: [
                  {
                    id: "fixture",
                    kind: "ENTRY",
                    state: "PREPARED",
                    decision: { policy: a.p, directionChoice: a.choice },
                  },
                ],
              };
            },
          },
          { id: a.pin.accountId },
        ),
    };
    const transport = {
      mode: "SIMULATION",
      submit: () => {
        sends++;
        throw Error("unexpected_send");
      },
    };
    const restart = new ProductionExecutor(ledger as never, transport as never);
    await assert.rejects(() => restart.dispatch("fixture"), /direction_orders_disabled/);
    const bound = new ProductionExecutor(
      ledger as never,
      transport as never,
      () => tick,
      () => {},
      a.pin,
      async () => a.locked,
    );
    await assert.rejects(() => bound.dispatch("fixture"), /direction_orders_disabled/);
    assert.throws(
      () =>
        new ProductionExecutor(
          ledger as never,
          transport as never,
          () => tick,
          () => {},
          a.pin,
        ),
      /binding_missing/,
    );
    assert.equal(mutations, 0);
    assert.equal(sends, 0);
  }
});

import { stageStoppedChoice, recheckStoppedChoice } from "./championDirection";
import { decodePolicy } from "../v13MoneyPolicyCodec";
test("reviewed same-$5 switch and switch-back each require fresh stopped evidence and a new revision", () => {
  const active = { ...stopped, currentMode: ORIGINAL };
  const r = stageStoppedChoice(active, REVERSED, tick);
  const reply = { next: REVERSED, binding: r.binding, acknowledged: true };
  const next = { ...active, signedFlatAt: 10001 };
  const a = recheckStoppedChoice(r, next, reply, 10002);
  assert.equal(a.from, ORIGINAL);
  assert.equal(a.to, REVERSED);
  assert.equal(a.terms.stakeCents, 500);
  assert.equal(a.executionAuthority, "NONE");
  assert.equal(a.expectedRevision, 2);
  assert.equal(a.terms.revision, 3);
  assert.throws(() => recheckStoppedChoice(r, active, reply, 10002));
  const after = { ...next, currentMode: REVERSED, directionRevision: 3, policyHash: "2".repeat(64) };
  assert.throws(() => recheckStoppedChoice(r, after, reply, 10002));
  const b = stageStoppedChoice(after, ORIGINAL, 10003);
  const back = recheckStoppedChoice(
    b,
    after,
    { next: ORIGINAL, binding: b.binding, acknowledged: true },
    10004,
  );
  assert.equal(back.from, REVERSED);
  assert.equal(back.to, ORIGINAL);
  assert.equal(back.terms.revision, 4);
  assert.equal(back.terms.stakeCents, 500);
  assert.equal(back.executionAuthority, "NONE");
  assert.notEqual(back.reviewedBinding, a.reviewedBinding);
});
test("review rejects changed owner, session, release, funding, policy, lease, stop, time or arbitrary input", () => {
  const r = stageStoppedChoice(stopped, REVERSED, tick);
  const reply = { next: REVERSED, binding: r.binding, acknowledged: true };
  for (const change of [
    { ownerId: "other" },
    { accountId: "second" },
    { sessionHash: "0".repeat(64) },
    { sessionExpires: 10000 },
    { releaseSha: "b".repeat(40) },
    { credentialFingerprint: "7".repeat(64) },
    { availableMicros: 5100000 },
    { stakeRevision: 4 },
    { selectionRevision: 5 },
    { directionRevision: 6 },
    { stakeCents: 2000 },
    { controlEpoch: "9" },
    { policyId: "changed" },
    { policyHash: "8".repeat(64) },
    { armed: true },
    { released: false },
    { reservedMicros: 1 },
    { unresolved: 1 },
    { signedFlatAt: 4599 },
    { pendingStarts: 1 },
    { stopped: false },
  ])
    assert.throws(() => recheckStoppedChoice(r, { ...stopped, ...change }, reply, tick + 1));
  for (const change of [
    { acknowledged: false },
    { next: ORIGINAL },
    { binding: "2".repeat(64) },
    { stakeCents: 500 },
    { enable: true },
  ])
    assert.throws(() =>
      recheckStoppedChoice(r, stopped, { ...reply, ...change } as typeof reply, tick + 1),
    );
  assert.throws(() => recheckStoppedChoice(r, stopped, reply, tick - 1));
  assert.throws(() =>
    recheckStoppedChoice(r, { ...stopped, signedFlatAt: r.expiresAt }, reply, r.expiresAt),
  );
});
test("direction survives the policy-row codec and cannot degrade to the old mode", () => {
  for (const mode of [ORIGINAL, REVERSED] as const) {
    const { p } = proposed(mode);
    const fields = Object.fromEntries(
      Object.entries(p).map(([k, v]) => [k.replace(/[A-Z]/g, (l) => "_" + l.toLowerCase()), v]),
    );
    const read = decodePolicy(fields);
    assert.equal(read.championDirectionMode, mode);
    assert.equal(computeV13LiveMoneyPolicyHash(read), p.policyHash);
    delete fields.champion_direction_mode;
    assert.notEqual(computeV13LiveMoneyPolicyHash(decodePolicy(fields)), p.policyHash);
  }
});
test("review cannot bind an actual LIVE adapter or accept a non-direct or malformed source", () => {
  const { pin, s } = proposed(REVERSED);
  assert.throws(
    () =>
      new ProductionExecutor(
        {} as never,
        { mode: "LIVE" } as never,
        () => tick,
        () => {},
        pin,
        async () => {
          throw Error("never");
        },
      ),
    /orders_disabled/,
  );
  for (const change of [
    { evaluation_source: "paper" },
    { execution_environment: "LIVE_OBSERVATION" },
    { direct_quote_evidence: { ...s.direct_quote_evidence, normalizedBookDigest: "bad" } },
  ])
    assert.throws(() => selectEntry(pin, { ...s, ...change } as DirectEvaluation, tick));
});

test("direction preserves the independently approved cash amount and revision across a range of supported amounts", () => {
  for (let n = 500; n <= 2500000; n += n < 2001 ? 1 : 9351) {
    const a = { ...stopped, stakeCents: n, availableMicros: n * 10000 };
    const r = stageStoppedChoice(a, REVERSED, tick);
    const x = recheckStoppedChoice(
      r,
      a,
      { next: REVERSED, acknowledged: true, binding: r.binding },
      tick + 1,
    );
    assert.equal(x.terms.stakeCents, n);
    assert.equal(x.terms.stakeRevision, 2);
    assert.equal(x.terms.revision, 3);
  }
  for (const n of [499, 2000.5, 2500001, Number.NaN])
    assert.throws(() =>
      stageStoppedChoice({ ...stopped, stakeCents: n, availableMicros: 25000000000 }, REVERSED, tick),
    );
  const top = stageStoppedChoice(
    { ...stopped, stakeCents: 2500000, availableMicros: 25000000000 },
    REVERSED,
    tick,
  );
  assert.equal(top.preview.terms.allInCents, 2500000);
});
for (const amount of [500, 1500, 2000, 2001])
  test(
    "approved amount " + amount + " through both choices and both classes without a transport",
    () => {
      for (const mode of [ORIGINAL, REVERSED] as const)
        for (const dir of ["UP", "DOWN"] as const)
          for (const cls of ["SCOUT", "CONFIRM"] as const) {
            const a = inspect(mode, dir, cls, cls === "SCOUT" ? 5200 : 5300, amount);
            assert.equal(a.proof.budgetCents, amount);
            assert.ok(+a.reserved <= amount * 10000 && +a.reserved > 0);
            assert.equal(a.request.side, (mode === REVERSED) === (dir === "UP") ? "NO" : "YES");
            assert.throws(() => a.final({ v: { ...a.locked, stakeCents: amount + 1 } }));
            assert.throws(() =>
              a.final({ v: { ...a.locked, policy: { ...a.p, championDirectionRevision: 8 } } }),
            );
          }
    },
  );
import { SignJWT, generateKeyPair } from "jose";
import { EventEmitter } from "node:events";
import { championDirectionRouter } from "../strata/ownerChampionDirection";
import { assertChampionDirectionDormant } from "../strata/championDirectionFence";
import { verifySupabaseAccessToken, createStrataAccess } from "../strata/supabaseAuth";
import type { ArmDatabase } from "../strata/ownerArmStore";

test("AAL2 Wallets direction endpoints keep owner stake separate and never start a run", async () => {
  const pair = await generateKeyPair("ES256");
  const host = "https://direction-fixture.invalid";
  const first = "00000000-0000-4000-8000-000000000001",
    second = "00000000-0000-4000-8000-000000000002";
  const access = createStrataAccess({
    verifyToken: async (token) =>
      verifySupabaseAccessToken(token, { supabaseUrl: host, keys: async () => pair.publicKey }),
    roleOf: async () => "STANDARD",
  });
  const reviews = new Map<string, { owner: string; session: string; mode: string; data: unknown }>();
  const receipts: { owner: string; id: string; rev: number; mode: string }[] = [];
  const writes: string[] = [];
  let rev = 5,
    releaseLease = true,
    epoch = "10",
    flat = true,
    old = false,
    badScope = false,
    amount = 500,
    selected = "Champion",
    busy = false,
    killed = false,
    enabled = true,
    accountKill = false,
    funding = false,
    classDecision = "2".repeat(64),
    revoked = false;
  let signedReads = 0;
  let corruptReadback = false;
  let readbacks = 0;
  const dbFor = (who: string) => {
    // Keep an inserted choice local to this transaction until the issuer-input check succeeds.
    let pending: {owner:string; id:string; rev:number; mode:string; evidence:string; confirmed:number} | undefined;
    const query = async (sql: string, args: unknown[] = []) => {
      const q = sql.trim().replace(/\s+/g, " ");
      const rows = (...rows: Record<string, unknown>[]) => ({ rows, rowCount: rows.length });
      if (q === "COMMIT" || q === "ROLLBACK") {
        if (q === "COMMIT" && pending) {
          writes.push("choice");
          receipts.push(pending);
        }
        pending = undefined;
        return rows();
      }
      if (/^(BEGIN|SET |SELECT set_config)/.test(q)) return rows();
      if (q.startsWith("SELECT r.scoped_review")) {
        const r = reviews.get(String(args[2]));
        return r &&
          r.owner === args[0] &&
          r.session === args[1] &&
          r.mode === args[3] &&
          !receipts.some((a) => a.id === args[2])
          ? rows({ scoped_review: r.data })
          : rows();
      }
      const account = "test-account-" + who;
      const p = proposed(ORIGINAL, "UP", "SCOUT", 5100, 5000, amount).p;
      delete p.championDirectionMode;
      delete p.championDirectionRevision;
      p.createdBy = p.approvedBy = p.championSelectedBy = who;
      p.policyHash = computeV13LiveMoneyPolicyHash(p);
      if (q.startsWith("SELECT id,policy_id")) {
        assert.equal(args[0], who);
        return rows({
          id: account,
          policy_id: p.id,
          key_fingerprint: "a".repeat(64),
          epoch,
          owner_held_policy: {
            name: "HOLD_TO_SETTLEMENT_V1",
            ownerId: who,
            accountId: account,
            policyId: p.id,
            policyHash: p.policyHash,
          },
          cash: "40000000",
          commissioned: true,
          cash_precision_verified: true,
          execution_enabled: enabled,
          kill_switch: killed,
          clear: true,
        });
      }
      if (q.startsWith("SELECT state FROM private.strata_owner_arm_attempt")) {
        assert.match(q, /control_epoch>\$2::bigint/);
        assert.match(q, /'PREPARING','READY','STARTING','STARTED'/);
        assert.deepEqual(args, [account, epoch]);
        return busy ? rows({ state: "STARTED" }) : rows();
      }
      if (q.startsWith("SELECT state,arm_requested"))
        return rows({
          state: releaseLease ? "released" : "owned",
          arm_requested: !releaseLease,
          account_kill: accountKill,
          credential_fingerprint: "a".repeat(64),
        });
      if (q.startsWith("SELECT revision,bot_id"))
        return selected === "Champion" ? rows() : rows({ bot_id: "other" });
      if (q.startsWith("SELECT * FROM public.v13_live_money_policy")) return rows(p);
      if (q.startsWith("SELECT to_jsonb(p) AS policy")) {
        assert.deepEqual(args.slice(0,2),[account,who]);
        assert.match(q,/strata_current_class_v2/);
        if (revoked) return rows();
        return rows({policy:Object.fromEntries(Object.entries(p).map(([k,v])=>
          [k.replace(/[A-Z]/g,c=>"_"+c.toLowerCase()),v]))});
      }
      if (q.startsWith("SELECT configured_stake_cents"))
        return rows({
          revision: rev,
          configured_stake_cents: amount,
          risk_capital_cents: amount,
          risk_preset_revision: 1,
          risk_preset_id: preset,
        });
      if (q.startsWith("SELECT direction_revision,mode") || q.startsWith("SELECT c.mode")) {
        const r = receipts.filter((v) => v.owner === who).at(-1);
        return r ? rows({ mode: r.mode, direction_revision: r.rev }) : rows();
      }
      if (q.startsWith("SELECT (SELECT count"))
        return rows({ positions: flat ? 0 : 1, orders: 0, unresolved: 0 });
      if (q.startsWith("SELECT 1 WHERE EXISTS")) return funding ? rows({}) : rows();
      if (q.startsWith("SELECT cr.decision"))
        return revoked ? rows() : rows({ decision: classDecision });
      if (q.startsWith("INSERT INTO private.strata_champion_direction_review")) {
        writes.push("preview");
        assert.equal(args[0], account);
        assert.equal(args[1], who);
        reviews.set(String(args[2]), {
          owner: who,
          mode: String(args[4]),
          session: String(args[5]),
          data: JSON.parse(String(args[6])),
        });
        return rows({ review_id: args[2] });
      }
      if (q.startsWith("INSERT INTO private.strata_champion_direction_choice")) {
        assert.equal(args[0], account);
        assert.equal(args[1], who);
        pending = {owner: who, id: String(args[4]), rev: Number(args[2]), mode: String(args[3]),
          evidence: String(args[5]), confirmed: Date.now()};
        return rows({ direction_revision: args[2], mode: args[3], execution_authority: false });
      }
      if (q.startsWith("SELECT c.review_id,c.evidence_digest,c.direction_revision,c.mode,r.scoped_review,")) {
        const review = pending && reviews.get(pending.id);
        if (!pending || !review || review.owner !== who || review.mode !== pending.mode) return rows();
        assert.deepEqual(args.slice(0, 13), [
          account, who, review.session, amount, rev, p.id, "a".repeat(64), epoch, "40000000",
          killed ? "STOPPED_DISABLED" : "STOPPED_ELIGIBLE", p.policyHash, classDecision, pending.id,
        ]);
        assert.ok(Number.isSafeInteger(args[13]) && Number(args[13]) <= pending.confirmed);
        readbacks++;
        return rows({
          review_id: pending.id, evidence_digest: corruptReadback ? "0".repeat(64) : pending.evidence,
          direction_revision: pending.rev, mode: pending.mode, scoped_review: review.data,
          execution_authority: false, confirmed: String(pending.confirmed),
        });
      }
      throw Error("unapproved query");
    };
    return { query, connect: async () => ({ query, release: () => {} }) } as ArmDatabase;
  };
  const session1 = "00000000-0000-4000-8000-000000000003",
    session2 = "00000000-0000-4000-8000-000000000004";
  let comparisons = 0;
  // One sign-in has one expiry across preview and confirmation, including a second boundary.
  const expires = Math.floor(Date.now() / 1000) + 600;
  const run = async (who: string, path: string, body?: unknown, sid = session1, aal = "aal2", exp = expires) => {
    const token = await new SignJWT({ aal, session_id: sid, role: "authenticated" })
      .setProtectedHeader({ alg: "ES256" })
      .setSubject(who)
      .setAudience("authenticated")
      .setIssuer(host + "/auth/v1")
      .setExpirationTime(exp)
      .sign(pair.privateKey);
    const router = championDirectionRouter({
      db: dbFor(who),
      compareCommitted: async ({ input }) => {
        comparisons++;
        // This hook cannot run on a failed readback or while the row is uncommitted.
        assert.equal(receipts.length, comparisons);
        if (comparisons === 1) throw Error("sensitive diagnostic must not be exposed");
        return {
          commitment: "0".repeat(64),
          reason: "direction_terms_match_review_only",
          executionAuthority: "NONE",
          tradingAuthorized: false,
          releaseAuthorized: false,
          reviewRecorded: false,
        };
      },
      scheduled: () => false,
      signedFlat: async (owner) => {
        signedReads++;
        return {
          ownerId: badScope ? second : owner,
          accountId: "test-account-" + owner,
          fingerprint: "a".repeat(64),
          observedAtMs: Date.now() - (old ? 5001 : 0),
          cashMicros: "40000000",
          historyDigest: "d".repeat(64),
          snapshotDigest: "e".repeat(64),
        };
      },
    });
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      let code = 200;
      const req = {
        url: path,
        method: path === "/" ? "GET" : "POST",
        body,
        headers: {},
        query: {},
        header: () => "Bearer " + token,
        socket: { destroyed: false },
      };
      const res = Object.assign(new EventEmitter(), {
        locals: {},
        setHeader: () => {},
        status(n: number) {
          code = n;
          return this;
        },
        json(out: Record<string, unknown>) {
          resolve({ status: code, body: out });
          res.emit("close");
        },
      });
      access.requireUser(req as never, res as never, (err?: unknown) => {
        if (err) reject(err);
        else router(req as never, res as never, () => reject(Error("unhandled endpoint")));
      });
    });
  };
  const before = process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED,
    sha = process.env.RAILWAY_GIT_COMMIT_SHA;
  try {
    delete process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED;
    assert.equal((await run(first, "/")).status, 409);
    process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED = "true";
    process.env.RAILWAY_GIT_COMMIT_SHA = release;
    const status = await run(first, "/");
    assert.equal(status.status, 200);
    assert.equal(status.body.mode, "ORIGINAL");
    assert.equal(status.body.stakeCents, 500);
    assert.equal(status.body.liveReady, false);
    assert.equal(signedReads, 0);
    assert.equal(writes.length, 0);
    assert.ok((await run(first, "/review", { mode: "REVERSED" }, session1, "aal1")).status >= 400);
    for (const bad of [
      { mode: "REVERSED", stakeCents: 2000 },
      { mode: "REVERSED", ownerId: second },
      { mode: "REVERSED", hours: 24 },
      { mode: "x" },
    ]) {
      assert.equal((await run(first, "/review", bad)).status, 409);
    }
    assert.equal(signedReads, 0);
    const review = async () => run(first, "/review", { mode: "REVERSED" });
    const m = await review();
    assert.equal(m.status, 200);
    const ticket = { mode: "REVERSED", reviewId: m.body.reviewId, acknowledged: true };
    const confirm = () => run(first, "/confirm", ticket);
    assert.equal((await run(second, "/confirm", ticket)).status, 409);
    assert.equal((await run(first, "/confirm", ticket, session2)).status, 409);
    assert.equal(signedReads, 1);
    assert.equal((await run(first, "/confirm", ticket, session1, "aal2", expires + 1)).status, 409);
    assert.deepEqual(writes, ["preview"]);
    revoked = true;
    assert.equal((await confirm()).status, 409);
    revoked = false;
    old = true;
    assert.equal((await confirm()).status, 409);
    old = false;
    badScope = true;
    assert.equal((await confirm()).status, 409);
    badScope = false;
    rev++;
    assert.equal((await confirm()).status, 409);
    rev--;
    amount = 2000;
    assert.equal((await confirm()).status, 409);
    amount = 500;
    epoch = "11";
    assert.equal((await confirm()).status, 409);
    epoch = "10";
    flat = false;
    assert.equal((await confirm()).status, 409);
    flat = true;
    busy = true;
    assert.equal((await confirm()).status, 409);
    busy = false;
    classDecision = "3".repeat(64);
    assert.equal((await confirm()).status, 409);
    classDecision = "2".repeat(64);
    funding = true;
    assert.equal((await confirm()).status, 409);
    funding = false;
    accountKill = true;
    assert.equal((await confirm()).status, 409);
    accountKill = false;
    enabled = false;
    assert.equal((await run(first, "/")).body.canChange, false);
    assert.equal((await confirm()).status, 409);
    killed = true;
    assert.equal((await run(first, "/")).body.canChange, true);
    // A different coherent stopped state still needs a fresh review.
    assert.equal((await confirm()).status, 409);
    enabled = true;
    assert.equal((await run(first, "/")).body.canChange, false);
    killed = false;
    releaseLease = false;
    assert.equal((await confirm()).status, 409);
    releaseLease = true;
    selected = "Other";
    assert.equal((await run(first, "/")).status, 409);
    selected = "Champion";
    assert.equal(receipts.length, 0);
    corruptReadback = true;
    assert.equal((await confirm()).status, 409);
    assert.equal(readbacks, 1);
    assert.equal(receipts.length, 0);
    assert.deepEqual(writes, ["preview"]);
    corruptReadback = false;
    const saved = await confirm();
    assert.equal(saved.status, 200);
    assert.equal(saved.body.mode, "REVERSED");
    assert.match(String(saved.body.directionReviewCommitment), /^[a-f0-9]{64}$/);
    assert.equal(saved.body.stakeCents, 500);
    assert.equal(saved.body.stakeRevision, 5);
    assert.equal(saved.body.directionRevision, 1);
    assert.equal(saved.body.executionEnabled, false);
    assert.equal(saved.body.liveReady, false);
    assert.equal(comparisons, 1);
    assert.equal(saved.body.directionComparison, "UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(saved.body), /sensitive diagnostic|sessionDigest|observedAt/);
    assert.equal((await confirm()).status, 409);
    await assert.rejects(
      () => assertChampionDirectionDormant(dbFor(first), first, "test-account-" + first),
      /separate_authority/,
    );
    delete process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED;
    await assert.rejects(
      () => assertChampionDirectionDormant(dbFor(first), first, "test-account-" + first, true),
      /separate_authority/,
    );
    process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED = "true";
    assert.equal((await run(second, "/")).body.mode, "ORIGINAL");
    // A separate saved policy changes only the amount. No review request accepts an amount.
    amount = 2000;
    enabled = false;
    killed = true;
    rev++;
    const original = await run(first, "/review", { mode: "ORIGINAL" });
    assert.equal(original.status, 200);
    assert.equal(original.body.stakeCents, 2000);
    const restored = await run(first, "/confirm", {
      mode: "ORIGINAL",
      acknowledged: true,
      reviewId: original.body.reviewId,
    });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.mode, "ORIGINAL");
    assert.equal(readbacks, 3);
    assert.match(String(restored.body.directionReviewCommitment), /^[a-f0-9]{64}$/);
    assert.notEqual(restored.body.directionReviewCommitment, saved.body.directionReviewCommitment);
    assert.equal(restored.body.directionRevision, 2);
    assert.equal(comparisons, 2);
    assert.equal(restored.body.directionComparison, "UNAVAILABLE");
    assert.equal(restored.body.liveReady, false);
    assert.equal(restored.body.stakeCents, 2000);
    assert.equal(restored.body.stakeRevision, 6);
    assert.equal(restored.body.executionEnabled, false);
    assert.equal(receipts.length, 2);
    await assertChampionDirectionDormant(dbFor(first), first, "test-account-" + first);
    assert.deepEqual(writes, ["preview", "choice", "preview", "choice"]);
  } finally {
    if (before === undefined) delete process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED;
    else process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED = before;
    if (sha === undefined) delete process.env.RAILWAY_GIT_COMMIT_SHA;
    else process.env.RAILWAY_GIT_COMMIT_SHA = sha;
  }
});

import {
  readConfirmedDirectionInput,
  directionEvidenceV2,
} from "../strata/championDirectionIssuerInput";
import { inspectDirectionInput } from "../../direct-review/inspectDirectionInput";
import { authenticatedArmSession } from "../strata/supabaseAuth";
import {
  inspectDirectionRun,
  inspectDirectionOwnerRequest,
  type CheckedRunInputs,
} from "../strata/inspectDirectionRun";
import type { DirectAccountRoundingIdentity } from "../strata/directAccountRoundingEvidence";

// Enter the independently expected registry values, never extract an identity
// from the observed receipt. A disagreement must fail even for the same owner.
const registryFixture = (): DirectAccountRoundingIdentity => ({
  version: DIRECT_ROUNDING_EVIDENCE_VERSION,
  subaccount: 1,
  exchangeIndex: 2,
  accountId: "12345678-1234-1234-1234-123456789abc",
  runId: "00000000-1111-4222-b333-444444444444",
  executionCredentialFingerprint: "a".repeat(64),
  verificationCredentialFingerprint: "b".repeat(64),
  documentationPolicyDigest: policyDigest,
  routingRulesDigest: controlledRunRules,
  scopeGeneration: 1,
  authorityIssuedAtMs: 1000,
  authorityExpiresAtMs: null,
  controlEpoch: "7",
  releaseSha: "1".repeat(40),
  ownerDecisionDigest: "b".repeat(64),
});

test("standalone direction binding requires physical isolation and rejects a prior approval at the same stake", () => {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.ok(
    process.permission &&
      !process.permission.has("net") &&
      !process.permission.has("child") &&
      !process.permission.has("addons"),
  );
  const a = inspect(REVERSED, "UP", "SCOUT", 5200, 500);
  const value = a.book.fee.cashRisk!.roundingEvidence!;
  const current = registryFixture();
  const fields = directionCase(a, current);
  const check = (c: CheckedRunInputs) => inspectDirectionRun(a.pin, a.locked, c, value, tick + 80);
  for (const record of [
    undefined,
    fields.stoppedProof.request,
    { kind: "DIRECT_OWNER_RUN_V2" },
    { kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1" },
    { ...(fields.decision.record as object), mode: ORIGINAL },
  ]) {
    assert.throws(() => check({ ...fields, decision: { ...fields.decision, record } }));
  }
  for (const edit of [
    { epoch: "5" },
    { epoch: "7" },
    { epoch: "06" },
    { epoch: "9223372036854775807" },
    { policyId: "bad" },
    { allInCents: 2000 },
    { directionRevision: 8 },
    { stakeRevision: 4 },
    { confirmation: "a".repeat(64) },
    { release: "b".repeat(40) },
    { credential: "d".repeat(64) },
    { owner: "other" },
  ]) {
    const request = { ...fields.stoppedProof.request, ...edit };
    const stoppedProof = { request, commitment: digest(request) };
    // Even a recomputed digest must not resurrect stale or inconsistent scope.
    const record = {
      ...(fields.decision.record as object),
      stoppedCommitment: stoppedProof.commitment,
    };
    assert.throws(() =>
      check({
        ...fields,
        stoppedProof,
        decision: { ...fields.decision, record, recordDigest: digest(record) },
      }),
    );
  }
  for (const candidate of [
    { ...fields, start: { ...fields.start, phase: "PREPARING" as const } },
    { ...fields, decision: { ...fields.decision, revoked: true } },
    { ...fields, decision: { ...fields.decision, superseded: true } },
    { ...fields, stoppedProof: { ...fields.stoppedProof, commitment: "1".repeat(64) } },
    { ...fields, ownerSessionExpires: fields.issuedAt },
    { ...fields, ownerSessionExpires: tick + 80 },
    { ...fields, current: value },
    { ...fields, custodyExpires: tick + 80 },
    { ...fields, issuedAt: tick + 81 },
    { ...fields, selectedRevision: fields.selectedRevision + 1 },
    { ...fields, currentClass: "a".repeat(64) },
    { ...fields, predecessor: "f".repeat(64) },
    { ...fields, sessionDigest: "b".repeat(64) },
    { ...fields, issuerSource: "0".repeat(64) },
    { ...fields, custodyId: "00000000-1111-4222-b333-444444444446" },
    { ...fields, current: { ...current, verificationCredentialFingerprint: "c".repeat(64) } },
  ])
    assert.throws(() => check(candidate));
  assert.throws(() =>
    inspectDirectionRun(
      a.pin,
      a.locked,
      fields,
      { ...value, verificationCredentialFingerprint: "e".repeat(64) },
      tick + 80,
    ),
  );
  for (const key of ["ownerId", "accountId", "requestId", "epoch", "sha"])
    assert.throws(() => check({ ...fields, start: { ...fields.start, [key]: "other" } }));
  for (const [key, value] of Object.entries(fields.decision.record as Record<string, unknown>)) {
    const record = {
      ...(fields.decision.record as object),
      [key]: typeof value === "number" ? value + 1 : "different",
    };
    assert.throws(() =>
      check({ ...fields, decision: { ...fields.decision, record, recordDigest: digest(record) } }),
    );
  }
  assert.throws(() =>
    inspectDirectionRun(a.pin, { ...a.locked, revoked: true }, fields, value, tick + 80),
  );
  assert.throws(() =>
    inspectDirectionRun(a.pin, { ...a.locked, active: false }, fields, value, tick + 80),
  );
  for (const key of [
    "holder",
    "token",
    "ownerId",
    "runId",
    "directionRevision",
    "revision",
    "stakeCents",
  ])
    assert.throws(() =>
      inspectDirectionRun(
        a.pin,
        { ...a.locked, pin: { ...a.pin, [key]: "changed" } },
        fields,
        value,
        tick + 80,
      ),
    );
  assert.throws(() => inspectDirectionRun(a.pin, a.locked, fields, value, value.expiresAtMs));
});

// No issuer credentials or owner signatures. These are synthetic records, never
// written or treated as live evidence. Use the same 500-cent planner fixture.
function priorClass(ownerId: string, amount: number) {
  const p: V13ApprovedLiveMoneyPolicy = {
    ...policy(),
    version: 2,
    supersedesPolicyId: "prior",
    id: "class-v2-" + release + "-" + "2".repeat(64),
    createdBy: ownerId, approvedBy: ownerId, championSelectedBy: ownerId,
    championSelectedAt: new Date(800), approvedAt: new Date(1000),
    entryLimitSource: CLASS_IOC_V2,
    entryPolicyVersion: V13_ENTRY_POLICY_VERSION,
    maxEntryStakeCents: amount, maxEntryAllInCents: amount, capitalLimitCents: amount,
    maxDailyLossCents: amount, maxTotalLossCents: amount,
    feePolicyVersion: "test", feeSourceUrl: "test", feeFormulaVersion: "test",
    maxQuoteAgeMs: 5000, maxFeeEvidenceAgeMs: 5000,
  };
  const policyHash = computeV13LiveMoneyPolicyHash(p);
  return { ...p, policyHash };
}

function directionCase(
  a: ReturnType<typeof inspect>,
  current: DirectAccountRoundingIdentity,
  source?: CheckedRunInputs["stoppedProof"],
): CheckedRunInputs {
  const owner = a.pin.ownerId;
  const priorPolicy = priorClass(owner, a.pin.stakeCents);
  const choice = source?.request ?? {
    kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1" as const,
    release,
    epoch: "6",
    credential: "a".repeat(64),
    policyId: "class-v2-" + release + "-" + "2".repeat(64),
    executionAuthority: "NONE" as const,
    owner,
    account: evidence().accountId,
    mode: a.pin.mode,
    directionRevision: 7,
    reviewId: "5".repeat(64),
    confirmation: "6".repeat(64),
    stakeRevision: 3,
    allInCents: a.pin.stakeCents,
    selectionRevision: 4,
    predecessor: priorPolicy.policyHash,
    classDecision: "2".repeat(64),
  };
  const stoppedProof = source ?? { request: choice, commitment: digest(choice) };
  const record = {
    kind: "CHAMPION_DIRECTION_RUN_V1",
    stoppedCommitment: stoppedProof.commitment,
    owner,
    account: choice.account,
    consent: "OWNER_CONFIRMED_DIRECTION_FOR_RUN",
    assurance: "aal2",
    session: "c".repeat(64),
    sessionExpires: 16000,
    issuedAt: 1500,
    release,
    issuerSource: "3".repeat(64),
    custody: "00000000-1111-4222-b333-444444444445",
    request: run,
    epoch: "7",
    execution: "a".repeat(64),
    verification: "b".repeat(64),
    generation: 1,
    directDecision: "b".repeat(64),
    review: choice.reviewId,
    confirmation: choice.confirmation,
    mode: choice.mode,
    revision: 7,
    selectionRevision: 4,
    stakeRevision: 3,
    allInCents: a.pin.stakeCents,
    preset,
    currentClass: "2".repeat(64),
    predecessor: priorPolicy.policyHash,
    policy: a.p.id,
    policyHash: a.p.policyHash,
    hold: "HOLD_TO_SETTLEMENT_V1",
  };
  return {
    start: {
      phase: "STARTING",
      ownerId: owner,
      accountId: choice.account,
      requestId: run,
      epoch: "7",
      sha: release,
    },
    current,
    priorPolicy,
    storedPolicy: {
      ...Object.fromEntries(Object.entries(a.p).map(([k,v])=>[k.replace(/[A-Z]/g,c=>"_"+c.toLowerCase()),v])),
      execution_account_id: a.pin.accountId,
    },
    stoppedProof,
    decision: { record, recordDigest: digest(record), revoked: false, superseded: false },
    sessionDigest: "c".repeat(64),
    ownerSessionExpires: 16000,
    issuerSource: "3".repeat(64),
    custodyId: record.custody,
    custodyExpires: 20000,
    issuedAt: 1500,
    selectedRevision: 4,
    currentClass: choice.classDecision,
    predecessor: choice.predecessor,
  };
}
for (const mode of [ORIGINAL, REVERSED] as const)
  for (const dir of ["UP", "DOWN"] as const)
    for (const cls of ["SCOUT", "CONFIRM"] as const)
      test(`standalone direction binding 500 cents ${mode} ${dir} ${cls}`, () => {
        const a = inspect(mode, dir, cls, cls === "SCOUT" ? 5200 : 5300, 500);
        const value = a.book.fee.cashRisk!.roundingEvidence!;
        const terms = directionCase(a, registryFixture());
        for (const offset of [80, 2256]) {
          const result = inspectDirectionRun(
            a.pin,
            structuredClone(a.locked),
            structuredClone(terms),
            value,
            tick + offset,
          );
          assert.deepEqual(result, {
            scopeConsistent: true,
            executionAuthority: "NONE",
            tradingAuthorized: false,
            releaseAuthorized: false,
          });
        }
        assert.equal(a.request.side, (mode === REVERSED) === (dir === "UP") ? "NO" : "YES");
        assert.equal(a.proof.budgetCents, 500);
        assert.ok(Number(a.reserved) > 0 && Number(a.reserved) <= 5000000);
        a.final();
      });

test("standalone direction binding checks the open AAL2 request and detects a closed one", async () => {
  const keys = await generateKeyPair("ES256");
  const host = "https://owner-session.invalid",
    subject = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002",
    sessionId = "00000000-0000-4000-8000-000000000003";
  const access = createStrataAccess({
    roleOf: async () => "STANDARD",
    verifyToken: async (token) =>
      verifySupabaseAccessToken(token, { supabaseUrl: host, keys: async () => keys.publicKey }),
  });
  const token = await new SignJWT({ role: "authenticated", aal: "aal2", session_id: sessionId })
    .setProtectedHeader({ alg: "ES256" })
    .setSubject(subject)
    .setIssuer(host + "/auth/v1")
    .setAudience("authenticated")
    .setExpirationTime(Math.floor(Date.now() / 1000) + 60)
    .sign(keys.privateKey);
  const req = { header: () => "Bearer " + token, socket: { destroyed: false } };
  const res = Object.assign(new EventEmitter(), {
    locals: {},
    status() {
      return this;
    },
    json() {
      assert.fail("unexpected auth refusal");
    },
  });
  let count = 0;
  let completed: Promise<void> | undefined;
  await access.requireUser(req as never, res as never, () => {
    completed = (async () => {
      const current = authenticatedArmSession(subject);
      const a = inspect(REVERSED, "UP", "CONFIRM", 5300, 500, subject);
      const priorPolicy = priorClass(subject, 500);
      const when = Date.now();
      const before = {
        ...stopped,
        ownerId: subject,
        stakeRevision: 3,
        directionRevision: 6,
        sessionHash: current.digest,
        sessionExpires: current.expires,
        controlEpoch: "6",
        policyId: "class-v2-" + release + "-" + "2".repeat(64),
        policyHash: priorPolicy.policyHash,
        signedFlatAt: when - 105,
      };
      const review = stageStoppedChoice(before, REVERSED, when - 100);
      const after = { ...before, signedFlatAt: when - 50 };
      const reply = { next: REVERSED, acknowledged: true, binding: review.binding };
      const rechecked = recheckStoppedChoice(review, after, reply, when);
      const proof = { historyDigest: "d".repeat(64), snapshotDigest: "e".repeat(64) };
      const inner = digest({
        decision: rechecked,
        history: proof.historyDigest,
        snapshot: proof.snapshotDigest,
      });
      const confirmation = directionEvidenceV2(after, review, inner);
      // This row and the private locked read are synthetic. Never call the database.
      const input = await readConfirmedDirectionInput(
        {
          query: async (_sql, values) => {
            assert.deepEqual(values?.slice(0, 5), [
              after.accountId,
              subject,
              current.digest,
              500,
              3,
            ]);
            return {
              rows: [
                {
                  review_id: review.binding,
                  evidence_digest: confirmation,
                  direction_revision: 7,
                  mode: "REVERSED",
                  execution_authority: false,
                  scoped_review: review,
                  confirmed: String(when),
                },
              ],
            };
          },
        },
        after,
        review,
        proof,
        when,
        2,
      );
      const independent = {
        kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1" as const,
        executionAuthority: "NONE" as const,
        owner: subject,
        account: registryFixture().accountId,
        release,
        epoch: "6",
        credential: registryFixture().executionCredentialFingerprint,
        selectionRevision: 4,
        policyId: "class-v2-" + release + "-" + "2".repeat(64),
        predecessor: priorPolicy.policyHash,
        classDecision: "2".repeat(64),
        stakeRevision: 3,
        allInCents: 500,
        mode: REVERSED,
        directionRevision: 7,
        reviewId: review.binding,
        confirmation,
      } as const;
      const privateRead = {
        current: independent,
        authenticatedOwner: subject,
        issuerRevision: release,
        currentSessionMfa: true,
        reviewRevoked: false,
        released: true,
        flat: true,
        activeRun: false,
        custodyValidUntil: when + 60000,
        sessionValidUntil: current.expires,
        observedAt: when,
      };
      assert.equal(inspectDirectionInput(input, privateRead, when).executionAuthority, "NONE");
      assert.throws(() => inspectDirectionInput(input, { ...privateRead, activeRun: true }, when));
      assert.throws(() =>
        inspectDirectionInput(input, { ...privateRead, reviewRevoked: true }, when),
      );
      assert.throws(() =>
        inspectDirectionInput(
          input,
          { ...privateRead, current: { ...independent, allInCents: 2000 } },
          when,
        ),
      );
      const previous = directionCase(a, registryFixture(), input);
      const start = previous.start;
      const now = Date.now();
      const record = {
        ...(previous.decision.record as object),
        session: current.digest,
        sessionExpires: current.expires,
        issuedAt: now,
      };
      const decision = { ...previous.decision, record, recordDigest: digest(record) };
      assert.deepEqual(inspectDirectionOwnerRequest(start, decision), {
        sessionMatches: true,
        executionAuthority: "NONE",
      });
      const locked = {
        ...previous,
        current: { ...previous.current, authorityIssuedAtMs: now - 100 },
        sessionDigest: current.digest,
        ownerSessionExpires: current.expires,
        custodyExpires: now + 60000,
        issuedAt: now,
        decision,
      };
      const observed = {
        ...evidence(),
        authorityIssuedAtMs: now - 100,
        observedAtMs: now,
        expiresAtMs: now + 15000,
      };
      // Carry the same synthetic AAL2 decision through both independent reads.
      for (const offset of [80, 2256]) {
        assert.equal(
          inspectDirectionRun(
            a.pin,
            structuredClone(a.locked),
            structuredClone(locked),
            observed,
            now + offset,
          ).executionAuthority,
          "NONE",
        );
      }
      assert.equal(a.pin.ownerId, subject);
      assert.equal(a.request.side, "NO");
      assert.equal(a.proof.budgetCents, 500);
      assert.throws(() => inspectDirectionOwnerRequest({ ...start, ownerId: second }, decision));
      for (const edit of [
        { session: "0".repeat(64) },
        { sessionExpires: current.expires - 1 },
        { owner: second },
        { assurance: "aal1" },
        { request: second },
        { consent: "REVIEW_ONLY" },
        { kind: "DIRECT_OWNER_RUN_V2" },
        { issuedAt: current.expires },
      ]) {
        const changed = { ...record, ...edit };
        assert.throws(() =>
          inspectDirectionOwnerRequest(start, {
            ...decision,
            record: changed,
            recordDigest: digest(changed),
          }),
        );
      }
      res.emit("close");
      assert.throws(
        () => inspectDirectionOwnerRequest(start, decision),
        /owner_arm_current_session_required/,
      );
      count++;
    })();
  });
  await completed;
  assert.equal(count, 1);
});

test("locked policy continuity preserves owner-approved terms for adjustable direction", () => {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.ok(process.permission && !process.permission.has("net") && !process.permission.has("child") && !process.permission.has("addons"));
  for (const cents of [500, 1500, 2000, 2001]) {
    const a=inspect(REVERSED,"UP","SCOUT",5200,cents);
    const c=directionCase(a,registryFixture());
    const prior=c.priorPolicy;
    const obs=a.book.fee.cashRisk!.roundingEvidence!;
    const consistent = (edit:Partial<V13ApprovedLiveMoneyPolicy>, fields:CheckedRunInputs=c) => {
      const p={...a.p,...edit};
      const policyHash=p.policyHash=computeV13LiveMoneyPolicyHash(p);
      const pin={...a.pin,policyId:p.id,policyHash};
      const view={...a.locked,policy:p,pin,holdPolicyHash:policyHash,terms:{...a.locked.terms,policyId:p.id,policyHash}};
      const record={...(fields.decision.record as object),policy:p.id,policyHash};
      const checked={...fields,decision:{...fields.decision,record,recordDigest:digest(record)}};
      return inspectDirectionRun(pin,view,checked,obs,tick+80);
    };
    assert.deepEqual(consistent({}),{scopeConsistent:true,executionAuthority:"NONE",tradingAuthorized:false,releaseAuthorized:false});
    for(const [term,edit] of Object.entries({
      reusedPolicyId:{id:prior.id,supersedesPolicyId:"another"},
      unrelatedPolicy:{supersedesPolicyId:"another"},
      oldRelease:{id:"class-v2-"+"9".repeat(40)+"-"+"6".repeat(64)},
      skippedRevision:{version:a.p.version+1},
      beforeApproval:{approvedAt:new Date(900)}, afterIssue:{approvedAt:new Date(c.issuedAt+1)},
      feeSource:{feeSourceUrl:"different"}, feeFormula:{feeFormulaVersion:"different"},
      feePolicy:{feePolicyVersion:"different"}, feeFreshness:{maxFeeEvidenceAgeMs:4900},
      quoteFreshness:{maxQuoteAgeMs:4900}, selection:{championSelectionEvidenceHash:"c".repeat(64)},
      selectionReview:{championSelectionReviewId:"different"},
    })){
      assert.throws(()=>consistent(edit),/champion_direction_policy_mismatch/,term);
    }
    const altered={...prior,feeSourceUrl:"wrong"};
    assert.throws(()=>consistent({}, {...c,priorPolicy:altered}),/champion_direction_policy_mismatch/);
    altered.policyHash=computeV13LiveMoneyPolicyHash(altered);
    assert.throws(()=>consistent({}, {...c,priorPolicy:altered}),/champion_direction_policy_mismatch/);
    assert.throws(()=>consistent({}, {...c,priorPolicy:undefined as never}),/champion_direction_policy_mismatch/);
  }
});

import { approvedDirectionFromRow, approvedFromRow } from "../strata/approvedPolicyRow";

test("database policy keeps the approved side, stake and revision only in its own direction scope", () => {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED, "true");
  assert.ok(process.permission && !process.permission.has("net") && !process.permission.has("child"));
  const fields = (p: V13ApprovedLiveMoneyPolicy) => Object.fromEntries(
    Object.entries(p).map(([k, v]) => [k.replace(/[A-Z]/g, l => "_" + l.toLowerCase()), v]),
  );
  const prior = priorClass(owner, 500);
  for (const additions of [{}, {champion_direction_mode:null, champion_direction_revision:null}]) {
    const row = {...fields(prior), ...additions};
    const old = approvedFromRow(row);
    assert.ok(old);
    assert.equal(computeV13LiveMoneyPolicyHash(old), prior.policyHash);
    assert.equal(Object.hasOwn(old, "championDirectionMode"), false);
  }
  for (const mode of [ORIGINAL, REVERSED] as const) {
    for (const cents of [500,1500,2000,2001]) {
      const { p, pin } = proposed(mode, "UP", "SCOUT", 5100, 5000, cents);
      const row = { ...fields(p), execution_account_id: pin.accountId };
      assert.equal(approvedFromRow(row), null);
      const decoded = approvedDirectionFromRow(row, pin);
      assert.ok(decoded);
      assert.equal(decoded.championDirectionMode, mode);
      assert.equal(decoded.championDirectionRevision, pin.directionRevision);
      assert.equal(decoded.maxEntryAllInCents, cents);
      assert.equal(computeV13LiveMoneyPolicyHash(decoded), p.policyHash);
      const other = mode === REVERSED ? ORIGINAL : REVERSED;
      for (const edit of [
        {champion_direction_mode:null}, {champion_direction_mode:other}, {champion_direction_mode:"REVERSED"},
        {champion_direction_revision:null}, {champion_direction_revision:"7"}, {champion_direction_revision:7.1},
        {champion_direction_revision:0}, {champion_direction_revision:2147483648}, {championDirectionMode:other},
        {state:"REVOKED"}, {execution_account_id:"other"}, {approved_by:"other"},
        {max_entry_all_in_cents:cents+1}, {max_daily_loss_cents:cents+1}, {fee_source_url:"changed"},
        {max_quote_age_ms:4999}, {policy_hash:"8".repeat(64)}, {entry_time_in_force:"GTC"},
      ]) {
        assert.equal(approvedDirectionFromRow({...row, ...edit},pin),null);
        assert.equal(approvedFromRow({...row,...edit}),null);
      }
      for (const edit of [
        {mode:other}, {directionRevision:pin.directionRevision+1}, {stakeCents:cents+1},
        {ownerId:"different"}, {accountId:"different"}, {policyHash:"f".repeat(64)},
        {releaseSha:"d".repeat(40)}, {policyId:prior.id},
      ]) assert.equal(approvedDirectionFromRow(row, {...pin,...edit}),null);
    }
  }
});
