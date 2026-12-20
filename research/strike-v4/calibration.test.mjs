import assert from 'node:assert/strict';
import test from 'node:test';
import { attribute, candidateParameters } from './attribution.mjs';
import { calibrateMarkets } from './calibration.mjs';
const market = (i, p, yes) => ({
  market: `KXBTC15M-26DEC20${String(i).padStart(4, '0')}`,
  closeMs: 1_800_000_000_000 + i * 900_000,
  p, remainingMs: i % 2 ? 30_000 : 120_000, regime: i % 3 ? 'NORMAL' : 'VOLATILE',
  priceMicros: 400_000, side: 'YES', spreadMicros: 10_000,
  outcome: { result: yes ? 'yes' : 'no' },
});

test('market-level calibration stays chronological and does not adopt itself', () => {
  const rows = Array.from({ length: 40 }, (_, i) => market(i, 0.55 + (i % 5) * 0.05, i % 2 === 0));
  const result = calibrateMarkets(rows);
  assert.equal(result.unit, 'MARKET');
  assert.equal(result.adopted, false);
  assert.equal(result.split.train + result.split.validation + result.split.test, 40);
  assert.ok(result.test.raw.brier >= 0);
  assert.throws(() => calibrateMarkets([rows[0], rows[0]]), /duplicate_market/);
  assert.equal(calibrateMarkets(rows.slice(0, 10)).reason, 'INSUFFICIENT_MARKETS');
});

test('attribution flags drift without promoting parameters or inventing fills', () => {
  const rows = Array.from({ length: 40 }, (_, i) => ({
    pYes: i < 20 ? 0.8 : 0.2,
    outcome: { result: 'yes' },
    filled: 0,
  }));
  const report = attribute(rows);
  assert.equal(report.fills, 0);
  assert.equal(report.netExpectancyMicros, null);
  assert.equal(report.drift.flagged, true);
  assert.equal(report.drift.promoted, false);
  assert.equal(candidateParameters().promoted, false);
});
