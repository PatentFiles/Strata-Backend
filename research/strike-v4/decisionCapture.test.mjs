import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { quoteBook } from './bookQuotes.mjs';
import { classifyEvaluation, classifyReason } from './rejection.mjs';
import { candidateModels } from './candidates.mjs';
import { loadDecisionCore } from './decisionCore.mjs';

const closeMs = Date.UTC(2026, 11, 19, 19, 30);
const openMs = closeMs - 900_000;
const ticker = 'KXBTC15M-26DEC191930-30';

function writeTicks(root, nowMs, count = 121, spot = 100100) {
  mkdirSync(join(root, 'brti', '2026-12-19'), { recursive: true });
  const lines = [];
  for (let i = count; i >= 1; i--) {
    const observedMs = nowMs - i * 1000;
    lines.push(JSON.stringify({
      source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: spot,
      observedMs, receivedMs: observedMs,
    }));
  }
  writeFileSync(join(root, 'brti', '2026-12-19', 'samples.jsonl'), `${lines.join('\n')}\n`);
}

test('core identity matches the frozen STRIKE V4 hashes', () => {
  const core = loadDecisionCore();
  assert.equal(core.strategyId, 'strike-quantitative-v4');
  assert.equal(core.version, '4.0.0');
  assert.equal(core.PARAMETER_HASH, '052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e');
  assert.equal(core.implementationHash, 'c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01');
});

test('recorded books and BRTI produce a core decision without orders or financial writes', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  writeTicks(root, nowMs);
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.5900', '20']], no_dollars: [['0.4000', '8.5'], ['0.0100', '10']] } },
    bookReceivedMs: nowMs,
    nowMs,
    seq: 1,
  });
  assert.equal(decision.missing, false, decision.reason);
  assert.equal(decision.ordersSubmitted, 0);
  assert.equal(decision.financialWrites, 0);
  assert.equal(decision.implementationHash, 'c1cb4c69f0dad0c3e862a7414a9b9e1b33c6eb6738ee00a6a00d491427a61f01');
  assert.equal(Number.isFinite(decision.yesProbability), true);
  assert.equal(decision.candidateModels.A_SETTLEMENT, decision.yesProbability);
  assert.equal(Number.isFinite(decision.candidateModels.G_SETTLEMENT_WINDOW), true);
  assert.equal(decision.yesBid, 0.59);
  assert.equal(decision.yesAsk, 0.6);
  assert.equal(decision.marketImplied, 0.595);
  assert.equal(decision.capitalClass, 'RESEARCH_OBSERVATION_NOT_ACCOUNT');
  assert.equal(typeof decision.rejectionClass, 'string');
  assert.equal(loadBrtiTicks(root, nowMs).length, 121);
});

test('a two-second BRTI gap stays a rejected core decision', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-gap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  mkdirSync(join(root, 'brti', '2026-12-19'), { recursive: true });
  const lines = [];
  for (let i = 122; i >= 1; i--) {
    if (i === 40) continue;
    const observedMs = nowMs - i * 1000;
    lines.push(JSON.stringify({
      source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100100,
      observedMs, receivedMs: observedMs,
    }));
  }
  writeFileSync(join(root, 'brti', '2026-12-19', 'samples.jsonl'), `${lines.join('\n')}\n`);
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.5900', '20']], no_dollars: [['0.4000', '8.5']] } },
    bookReceivedMs: nowMs,
    nowMs,
    seq: 1,
  });
  assert.equal(decision.missing, true);
  assert.match(String(decision.reason), /volatility_history_gap/);
  assert.equal(decision.yesProbability, undefined);
});

test('missing BRTI stays a rejected decision rather than a simplified probability', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-decision-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const nowMs = closeMs - 90_000;
  const decision = evaluateRecordedMarket({
    root,
    market: { ticker, openTime: new Date(openMs).toISOString(), closeTime: new Date(closeMs).toISOString(), floorStrike: 100000 },
    book: { orderbook_fp: { yes_dollars: [['0.40', '2']], no_dollars: [['0.55', '3']] } },
    bookReceivedMs: nowMs,
    nowMs,
  });
  assert.equal(decision.missing, true);
  assert.equal(decision.yesProbability, undefined);
  assert.equal(decision.reason, 'BRTI_WINDOW_INCOMPLETE');
});

// Historical fixture only. The market recorder has no account or execution path.
const RESEARCH_SCOPE = 'strike-research-observation';
const RESEARCH_POLICY = 'strike-research-policy';
const scenario = { fillPpm: 900000, queueHaircutPpm: 0, adverseMicros: 1000, latencyMicros: 1000, cancellationRiskMicros: 0 };
const friction = { IOC: scenario, POST_ONLY_GTC: { ...scenario, queueHaircutPpm: 500000 } };

function formatStrike(value) {
  if (typeof value === 'string' && /^\d{1,9}(\.\d{1,2})?$/.test(value)) return value;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value.toFixed(2);
  return null;
}

function clockMs(value) {
  return Number.isFinite(value) ? Math.trunc(value) : null;
}

export function loadBrtiTicks(root, nowMs) {
  const ticks = [];
  const base = join(root, 'brti');
  if (!existsSync(base)) return ticks;
  const days = readdirSync(base, { withFileTypes: true }).filter(day => day.isDirectory()).map(day => day.name).sort();
  for (const day of days.slice(-2)) {
    const path = join(base, day, 'samples.jsonl');
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const sourceAtMs = clockMs(row?.observedMs);
      const receivedAtMs = clockMs(row?.receivedMs ?? row?.observedMs);
      if (row?.source !== 'EXISTING_BRTI_PUBLISHER' || row.indexId !== 'BRTI' || !Number.isFinite(row.priceUsd)
        || sourceAtMs == null || receivedAtMs == null || sourceAtMs > nowMs || receivedAtMs > nowMs) continue;
      if (receivedAtMs < sourceAtMs) continue;
      const last = ticks.at(-1);
      if (last && sourceAtMs === last.sourceAtMs) continue;
      if (last && (sourceAtMs < last.sourceAtMs || receivedAtMs < last.receivedAtMs)) continue;
      ticks.push({ sourceAtMs, receivedAtMs, priceUsd: String(row.priceUsd) });
    }
  }
  return ticks;
}

function missing(market, nowMs, reason, extras = {}) {
  const row = {
    kind: 'DECISION', missing: true, reconstructed: false, ticker: market?.ticker ?? null,
    observedMs: nowMs, receivedMs: nowMs, reason, entryEligible: false,
    strategyId: 'strike-quantitative-v4', ordersSubmitted: 0, financialWrites: 0,
    feeEvidenceClass: 'RESEARCH_FROZEN_SCHEDULE', capitalClass: 'RESEARCH_OBSERVATION_NOT_ACCOUNT',
    ...extras,
  };
  return { ...row, rejectionClass: classifyReason(reason) ?? classifyEvaluation(row) };
}

function modeledEdges(estimate, quotes) {
  const yesAsk = quotes.yesAsk ?? (Number.isFinite(estimate.yesAskMicros) ? estimate.yesAskMicros / 1_000_000 : null);
  const noAsk = quotes.noAsk ?? (Number.isFinite(estimate.noAskMicros) ? estimate.noAskMicros / 1_000_000 : null);
  const yesGross = Number.isFinite(estimate.yesProbability) && yesAsk != null ? estimate.yesProbability - yesAsk : null;
  const noGross = Number.isFinite(estimate.noProbability) && noAsk != null ? estimate.noProbability - noAsk : null;
  const bestGross = yesGross == null && noGross == null ? null : Math.max(yesGross ?? -Infinity, noGross ?? -Infinity);
  return { yesGross, noGross, bestGross, yesAsk, noAsk };
}

/** Isolated legacy compatibility fixture. Never run inside a market collector. */
export function evaluateRecordedMarket({ root, market, book, bookReceivedMs, nowMs, seq = 1 }) {
  let core;
  if (!process.env.NODE_TEST_CONTEXT) throw new Error('test_fixture_only');
  try { core = loadDecisionCore(); }
  catch { return missing(market, nowMs, 'CORE_UNAVAILABLE'); }
  const ticker = market?.ticker;
  const openMs = Date.parse(market?.openTime ?? market?.open_time ?? '');
  const closeMs = Date.parse(market?.closeTime ?? market?.close_time ?? '');
  const targetUsd = formatStrike(market?.floorStrike ?? market?.floor_strike);
  if (!ticker || !Number.isFinite(openMs) || !Number.isFinite(closeMs) || !targetUsd)
    return missing(market, nowMs, 'MARKET_TERMS');
  if (nowMs < openMs || nowMs >= closeMs) return missing(market, nowMs, 'MARKET_CLOCK', { closeMs, remainingMs: closeMs - nowMs });
  const ticks = loadBrtiTicks(root, nowMs);
  const built = core.buildMarketInput({
    ticker, openMs, closeMs, targetUsd, nowMs, ticks, book, bookReceivedMs, seq,
  });
  const quotes = quoteBook(book);
  if (!built.ok) return missing(market, nowMs, built.reason, {
    closeMs, remainingMs: closeMs - nowMs, brtiTicks: ticks.length,
    yesBid: quotes.yesBid, noBid: quotes.noBid, yesAsk: quotes.yesAsk, noAsk: quotes.noAsk,
    spread: quotes.spread, marketImplied: quotes.marketImplied, liquidityContracts: quotes.liquidityContracts,
    bookObservedMs: bookReceivedMs, bookReceivedMs,
  });
  const scope = { accountBinding: core.digest(RESEARCH_SCOPE), policyHash: core.digest(RESEARCH_POLICY) };
  const fees = {
    version: 'WV3_FEE_EVIDENCE', market: ticker, accountBinding: scope.accountBinding,
    verifiedAtMs: nowMs, validUntilMs: nowMs + 5000, scheduleDigest: core.digest('strike-research-frozen-schedule'),
    marketMetadataDigest: built.market.settlement.officialTermsDigest, precision: 'DIRECT_0_0001',
    makerRatePpm: 0, takerRatePpm: 70000, settlementFeeMicrosPerHundredth: '0',
  };
  const snapshot = {
    scope,
    market: built.market,
    costs: {
      receivedMs: nowMs, fees: { ...fees, termsDigest: core.feeTermsDigest(fees) },
      friction: { YES: friction, NO: friction }, feeClass: 'quadratic', multiplier: 1, override: false,
    },
    risk: {
      ...scope, observedMs: nowMs, receivedMs: nowMs, cash: '1000000000', equity: '1000000000', reserved: '0',
      stakeLimit: '20000000', allocationRemaining: '20000000', marketRisk: '0', correlatedRisk: '0',
      exchangeRemaining: 100, stop: false, kill: false, unresolved: 0, reconciled: true, held: null,
    },
    assumptions: { observedMs: nowMs, receivedMs: nowMs, sha256: core.digest({ YES: friction, NO: friction }) },
  };
  try {
    const decision = core.evaluate(snapshot, core.implementationHash);
    const estimate = decision.estimate;
    const diagnostics = decision.diagnostics ?? {};
    const edges = modeledEdges(estimate, quotes);
    const captured = {
      kind: 'DECISION', missing: false, reconstructed: false, ticker, observedMs: nowMs, receivedMs: nowMs,
      closeMs, remainingMs: estimate.remainingMs, floorStrike: Number(targetUsd),
      yesAskMicros: estimate.yesAskMicros, noAskMicros: estimate.noAskMicros,
      yesBid: quotes.yesBid, noBid: quotes.noBid, yesAsk: quotes.yesAsk, noAsk: quotes.noAsk,
      spread: quotes.spread, marketImplied: quotes.marketImplied,
      yesLiquidityContracts: quotes.yesLiquidityContracts, noLiquidityContracts: quotes.noLiquidityContracts,
      liquidityContracts: quotes.liquidityContracts, bookObservedMs: bookReceivedMs, bookReceivedMs,
      yesProbability: estimate.yesProbability, noProbability: estimate.noProbability,
      uncertainty: estimate.uncertainty, regime: estimate.regime,
      grossEdgeMicros: estimate.grossEdgeMicros, netEdgeMicros: estimate.netEdgeMicros, feeMicros: estimate.feeMicros,
      modeledYesGross: edges.yesGross, modeledNoGross: edges.noGross, modeledBestGross: edges.bestGross,
      entryReason: estimate.entryReason, exitReason: estimate.exitReason, reason: decision.observation.reason,
      entryEligible: estimate.entryReason === 'YES_IOC' || estimate.entryReason === 'NO_IOC',
      action: decision.observation.action, normalizedDistance: diagnostics.normalizedDistance ?? null,
      momentum: diagnostics.momentum ?? null, sigma: diagnostics.sigma ?? null,
      meanReversionGap: diagnostics.meanReversionGap ?? null,
      observedSamples: diagnostics.observedSamples ?? null,
      remainingSamples: diagnostics.remainingSamples ?? null,
      candidateModels: candidateModels(diagnostics),
      strategyId: core.strategyId, strategyVersion: core.version, parameterHash: core.PARAMETER_HASH,
      implementationHash: core.implementationHash, decisionDigest: decision.decisionDigest,
      feeEvidenceClass: 'RESEARCH_FROZEN_SCHEDULE', capitalClass: 'RESEARCH_OBSERVATION_NOT_ACCOUNT',
      frictionClass: 'RESEARCH_SCENARIO_NOT_MEASURED_QUEUE',
      marketImpliedMethod: quotes.method, executablePriceMethod: quotes.executableMethod,
      ordersSubmitted: 0, financialWrites: 0, executionAuthority: 'NONE',
    };
    return { ...captured, rejectionClass: classifyEvaluation(captured) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'INVALID_EVIDENCE';
    return missing(market, nowMs, reason, { closeMs, remainingMs: closeMs - nowMs, brtiTicks: ticks.length,
      parameterHash: core.PARAMETER_HASH, implementationHash: core.implementationHash,
      yesBid: quotes.yesBid, noBid: quotes.noBid, yesAsk: quotes.yesAsk, noAsk: quotes.noAsk,
      spread: quotes.spread, marketImplied: quotes.marketImplied, liquidityContracts: quotes.liquidityContracts,
      bookObservedMs: bookReceivedMs, bookReceivedMs });
  }
}
