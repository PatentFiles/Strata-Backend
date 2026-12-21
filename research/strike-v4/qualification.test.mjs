import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publicQualification, qualify } from './qualification.mjs';

function writeDay(root, name, body) {
  mkdirSync(join(root, '2026-12-20'), { recursive: true });
  writeFileSync(join(root, '2026-12-20', name), JSON.stringify(body));
}

test('qualification matches finalized outcomes without inventing probabilities or books', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDay(root, '1.json', {
    market: { ticker: 'KXBTC15M-26DEC200615-15', floorStrike: 100000 },
    records: [
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200615-15', result: 'yes', closeTime: '2026-12-20T11:15:00Z' }] },
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', yesBids: [], observedMs: Date.parse('2026-12-20T11:14:00Z') },
    ],
  });
  const report = qualify(root);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.recordedMarkets, 1);
  assert.equal(report.finalizedMarkets, 1);
  assert.equal(report.booksObserved, 1);
  assert.equal(report.probabilitiesAvailable, 0);
  assert.equal(report.calibrationSampleSize, 0);
  assert.equal(report.profitabilityEstablished, false);
  assert.equal(report.calibration.reason, 'INSUFFICIENT_MARKETS');
});

test('historical settlements outside the recorded set do not inflate matched markets', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-overlap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDay(root, '1.json', {
    records: [
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', observedMs: 1, yesBid: 0.4, noBid: 0.55, yesAsk: 0.45, noAsk: 0.6, yesLiquidityContracts: 2, noLiquidityContracts: 3 },
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200600-00', result: 'no', closeTime: '2026-12-20T11:00:00Z' }] },
    ],
  });
  writeFileSync(join(root, 'recovered-settlements.json'), JSON.stringify([
    { ticker: 'KXBTC15M-26DEC200545-45', result: 'yes', closeTime: '2026-12-20T10:45:00Z' },
    { ticker: 'KXBTC15M-26DEC200615-15', result: 'yes', closeTime: '2026-12-20T11:15:00Z' },
  ]));
  const report = qualify(root);
  assert.equal(report.recordedMarkets, 1);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.finalizedMarkets, 1);
  assert.equal(report.historicalFinalizedOnly, 2);
  assert.equal(report.recoveredOrHistoricalFinalized, 3);
  assert.ok(report.matchedMarkets <= report.recordedMarkets);
});

test('duplicate settlements and delayed results stay one market and do not score early', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-dup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDay(root, '1.json', {
    records: [
      { kind: 'MARKET', ticker: 'KXBTC15M-26DEC200630-30', floorStrike: 100000 },
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200630-30', observedMs: 10, yesBid: 0.48, noBid: 0.5, yesAsk: 0.5, noAsk: 0.52, yesLiquidityContracts: 4, noLiquidityContracts: 4 },
      { kind: 'DECISION', ticker: 'KXBTC15M-26DEC200630-30', missing: false, observedMs: Date.parse('2026-12-20T11:29:20Z'), yesProbability: 0.61, remainingMs: 40_000, entryEligible: false, reason: 'NO_NET_EDGE_OR_SIZE', yesAskMicros: 500000, noAskMicros: 520000 },
      { kind: 'DECISION', ticker: 'KXBTC15M-26DEC200630-30', missing: false, observedMs: Date.parse('2026-12-20T11:29:40Z'), yesProbability: 0.8, remainingMs: 20_000, entryEligible: true, entryReason: 'YES_IOC', reason: 'YES_IOC', yesAskMicros: 500000, noAskMicros: 520000, feeMicros: 17500 },
    ],
  });
  let report = qualify(root);
  assert.equal(report.recordedMarkets, 1);
  assert.equal(report.matchedMarkets, 0);
  assert.equal(report.unresolvedTickers.includes('KXBTC15M-26DEC200630-30'), true);
  writeDay(root, '2.json', {
    records: [{ kind: 'SETTLEMENT', markets: [
      { ticker: 'KXBTC15M-26DEC200630-30', result: 'yes', closeTime: '2026-12-20T11:30:00Z' },
      { ticker: 'KXBTC15M-26DEC200630-30', result: 'yes', closeTime: '2026-12-20T11:30:00Z' },
    ] }],
  });
  report = qualify(root);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.duplicateSettlements >= 1, true);
  assert.equal(report.calibrationSampleSize, 1);
  assert.equal(report.markets[0].p, 0.61);
  assert.equal(report.markets[0].entryEligible, false);
  assert.equal(report.economicEligibleMarkets, 0);
  assert.notEqual(report.markets[0].primaryConstraint, 'ENTRY_ELIGIBLE');
  assert.equal(report.rejectionAttribution.markets.ENTRY_ELIGIBLE ?? 0, 0);
  assert.equal(report.decisionReasons.CORE_PROBABILITY, 2);
});

test('a finalized market without a core decision is missing evaluation, not missing market data', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-nodecision-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDay(root, '1.json', {
    records: [
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200700-00', observedMs: Date.parse('2026-12-20T11:59:20Z'),
        yesBid: 0.4, noBid: 0.55, yesAsk: 0.45, noAsk: 0.6, yesLiquidityContracts: 4, noLiquidityContracts: 4 },
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200700-00', result: 'no', closeTime: '2026-12-20T12:00:00Z' }] },
    ],
  });
  const report = qualify(root);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.markets[0].primaryConstraint, 'MISSING_CORE_EVALUATION');
  assert.equal(report.rejectionAttribution.markets.MISSING_MARKET_DATA ?? 0, 0);
  assert.equal(report.opportunityFunnel.missingEvidenceMarkets, 1);
});

test('missing books and incomplete BRTI windows stay ineligible for scoring', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-missing-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'brti', '2026-12-20'), { recursive: true });
  writeFileSync(join(root, 'brti', '2026-12-20', 'samples.jsonl'), `${JSON.stringify({
    source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100010, observedMs: Date.parse('2026-12-20T11:14:50Z'), receivedMs: Date.parse('2026-12-20T11:14:51Z'),
  })}\n`);
  writeDay(root, '1.json', {
    records: [
      { kind: 'MARKET', ticker: 'KXBTC15M-26DEC200615-15', floorStrike: 100000 },
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200615-15', result: 'no', closeTime: '2026-12-20T11:15:00Z' }] },
    ],
  });
  const report = qualify(root);
  assert.equal(report.completeBrtiMarkets, 0);
  assert.equal(report.executableBookMarkets, 0);
  assert.equal(report.probabilityEligibleMarkets, 0);
  const published = publicQualification(report);
  assert.equal(published.rawBrtiExposed, false);
  assert.equal(JSON.stringify(published).includes('100010'), false);
  assert.ok(JSON.stringify(published).length < 65_536);
  assert.equal(published.diagnostics.rawBrtiExposed, false);
});

test('a later empty book does not erase an earlier executable midpoint', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-book-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDay(root, '1.json', {
    records: [
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', observedMs: Date.parse('2026-12-20T11:14:20Z'),
        yesBids: [['0.40', '8']], noBids: [['0.55', '9']] },
      { kind: 'DECISION', ticker: 'KXBTC15M-26DEC200615-15', missing: false, observedMs: Date.parse('2026-12-20T11:14:20Z'),
        remainingMs: 40_000, yesProbability: 0.58, yesAskMicros: 450000, noAskMicros: 600000, entryEligible: false, reason: 'NO_NET_EDGE_OR_SIZE' },
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', observedMs: Date.parse('2026-12-20T11:15:05Z'),
        yesBids: [], noBids: [] },
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200615-15', result: 'yes', closeTime: '2026-12-20T11:15:00Z' }] },
    ],
  });
  const report = qualify(root);
  assert.equal(report.executableBookMarkets, 1);
  assert.equal(report.markets[0].marketImplied, 0.425);
  assert.equal(report.markets[0].yesAsk, 0.45);
  assert.notEqual(report.markets[0].marketImplied, report.markets[0].yesAsk);
  assert.equal(report.opportunityFunnel.marketsSuccessfullyEvaluated, 1);
  assert.equal(report.horizonReports['30s'].missingMarkets + report.horizonReports['30s'].scoredMarkets, 1);
  assert.equal(report.remainingTimeCoverage.successful['30s_window'] ?? 0, 0);
  assert.equal(report.complementaryScan.ordersSubmitted, 0);
  assert.equal(report.discovery.adopted, false);
  assert.equal(report.makerTaker.passiveOrdersEnabled, false);
  assert.equal(report.savedStrategyUnchanged, true);
  assert.equal(report.candidateRegimes.promoted, false);
  assert.equal(report.officialSettlementSpec.verified, true);
});

test('recent cadence ignores old gaps and book freshness stays aggregate', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-cadence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'brti', '2026-12-20'), { recursive: true });
  const now = Date.now();
  const lines = [
    { observedMs: now - 400_000, receivedMs: now - 399_900 },
    { observedMs: now - 398_000, receivedMs: now - 397_900 },
    { observedMs: now - 3_000, receivedMs: now - 2_900 },
    { observedMs: now - 2_000, receivedMs: now - 1_900 },
    { observedMs: now - 1_000, receivedMs: now - 900 },
  ].map(row => JSON.stringify({
    source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100010, ...row,
  }));
  writeFileSync(join(root, 'brti', '2026-12-20', 'samples.jsonl'), `${lines.join('\n')}\n`);
  writeDay(root, 'book.json', {
    records: [{
      kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', observedMs: now - 400, receivedMs: now - 400,
      yesBid: 0.4, noBid: 0.5, yesAsk: 0.5, noAsk: 0.6, liquidityContracts: 2,
    }],
  });
  const report = qualify(root);
  assert.equal(report.diagnostics.cadenceP95Ms > 10_000, true);
  assert.equal(report.diagnostics.recentCadenceMedianMs, 1000);
  assert.equal(report.diagnostics.recentCadenceP95Ms, 1000);
  assert.equal(report.diagnostics.recentMissingSampleEstimate, 0);
  assert.equal(report.diagnostics.bookRecords, 1);
  assert.equal(report.diagnostics.missingBookRecords, 0);
  assert.equal(report.diagnostics.bookFreshMs < 5_000, true);
  assert.equal(JSON.stringify(publicQualification(report)).includes('100010'), false);
});
