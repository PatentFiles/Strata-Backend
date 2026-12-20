import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { retain } from './recorder.mjs';
import { loadEvidence, syncEvidence } from './evidence.mjs';
import { publicQualification, qualify } from './qualification.mjs';

test('derived evidence survives raw 14-day deletion and stays free of raw BRTI', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '2026-12-01'), { recursive: true });
  writeFileSync(join(root, '2026-12-01', '1.json'), JSON.stringify({
    market: { ticker: 'KXBTC15M-26DEC011200-00', floorStrike: 100000 },
    records: [
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC011200-00', observedMs: Date.parse('2026-12-01T11:59:20Z'),
        yesBids: [['0.40', '10']], noBids: [['0.55', '12']], yesBid: 0.4, noBid: 0.55, yesAsk: 0.45, noAsk: 0.6,
        yesLiquidityContracts: 10, noLiquidityContracts: 12 },
      { kind: 'DECISION', ticker: 'KXBTC15M-26DEC011200-00', missing: false, observedMs: Date.parse('2026-12-01T11:59:20Z'),
        remainingMs: 40_000, yesProbability: 0.61, yesAskMicros: 450000, noAskMicros: 600000, entryEligible: false,
        reason: 'NO_NET_EDGE_OR_SIZE', parameterHash: 'a'.repeat(64), implementationHash: 'b'.repeat(64) },
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC011200-00', result: 'yes', closeTime: '2026-12-01T12:00:00Z' }] },
    ],
  }));
  mkdirSync(join(root, 'brti', '2026-12-01'), { recursive: true });
  writeFileSync(join(root, 'brti', '2026-12-01', 'samples.jsonl'), `${JSON.stringify({
    source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100010, observedMs: Date.parse('2026-12-01T11:59:10Z'), receivedMs: Date.parse('2026-12-01T11:59:11Z'),
  })}\n`);
  const before = qualify(root);
  assert.equal(before.calibrationSampleSize, 1);
  assert.equal(before.markets[0].marketImplied, 0.425);
  syncEvidence(root, before);
  const compact = loadEvidence(root)[0];
  assert.equal(JSON.stringify(compact).includes('priceUsd'), false);
  assert.equal(JSON.stringify(compact).includes('yesBids'), false);
  retain(root, 14, Date.parse('2026-12-20T00:00:00Z'));
  assert.equal(existsSync(join(root, '2026-12-01')), false);
  const after = qualify(root);
  assert.equal(after.recordedMarkets, 1);
  assert.equal(after.calibrationSampleSize, 1);
  assert.equal(after.markets[0].p, 0.61);
  assert.notEqual(after.markets[0].primaryConstraint, 'ENTRY_ELIGIBLE');
  assert.equal(after.evidenceRetention.derivedRetentionDays, 400);
  const published = publicQualification(after);
  assert.equal(JSON.stringify(published).includes('100010'), false);
  assert.ok(JSON.stringify(published).length < 65_536);
});

test('derived markets without a stored core decision do not keep a stale missing-market label', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-evidence-label-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'evidence', 'markets'), { recursive: true });
  writeFileSync(join(root, 'evidence', 'markets', 'KXBTC15M-26DEC011215-15.json'), JSON.stringify({
    schema: 'STRIKE_DERIVED_EVIDENCE_V1',
    version: 1,
    ticker: 'KXBTC15M-26DEC011215-15',
    closeMs: Date.parse('2026-12-01T12:15:00Z'),
    executableBook: true,
    completeBrtiWindow: false,
    settlement: { result: 'no' },
    score: null,
    primaryConstraint: 'MISSING_MARKET_DATA',
    rejectionObservations: {},
  }));
  const report = qualify(root);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.markets[0].primaryConstraint, 'MISSING_CORE_EVALUATION');
  assert.equal(report.rejectionAttribution.markets.MISSING_MARKET_DATA ?? 0, 0);
});
