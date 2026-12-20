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
});
