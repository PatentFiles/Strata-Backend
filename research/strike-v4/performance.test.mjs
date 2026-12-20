import assert from 'node:assert/strict';
import test from 'node:test';
import { rollingPerformance } from './performance.mjs';

const row = (i, extras = {}) => ({
  market: `KXBTC15M-${i}`,
  closeMs: 1_800_000_000_000 + i * 900_000,
  p: 0.6,
  marketImplied: 0.55,
  remainingMs: i % 2 ? 40_000 : 400_000,
  regime: i % 3 ? 'NORMAL' : 'VOLATILE',
  yesAskMicros: 450_000,
  spreadMicros: 10_000,
  liquidityContracts: 80,
  momentum: i % 2,
  normalizedDistance: i % 2 ? 0.2 : 1.2,
  entryEligible: i % 5 === 0,
  realizedGross: i % 5 === 0 ? 0.1 : null,
  realizedNet: i % 5 === 0 ? 0.07 : null,
  outcome: { result: i % 2 ? 'yes' : 'no' },
  ...extras,
});

test('rolling reports use one outcome per market and do not promote candidates', () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(i));
  const report = rollingPerformance(rows, 1_800_000_000_000 + 20 * 900_000);
  assert.equal(report.windows.all.eligibleMarkets, 20);
  assert.equal(report.windows.all.unit, 'MARKET');
  assert.equal(report.outOfSample.promoted, false);
  assert.equal(report.outOfSample.baseline, 'FROZEN_STRIKE_V4');
  assert.equal(report.exchangeConfirmedTrading.class, 'UNAVAILABLE');
  assert.equal(report.profitabilityEstablished, false);
  assert.ok(report.windows.all.calibration.brier >= 0);
  assert.equal(report.outOfSample.conditions.holdVersusExit.status, 'UNAVAILABLE_NO_MODELED_POSITIONS');
  assert.equal(report.outOfSample.promoted, false);
  assert.equal(report.outOfSample.multipleComparisons.correction, 'BONFERRONI_DESCRIPTIVE');
});

test('modeled hold versus exit stays isolated from exchange-confirmed results', () => {
  const rows = [
    row(0, { entryEligible: true, modeledHoldNet: 0.12, modeledExitNet: 0.04, realizedGross: 0.12, realizedNet: 0.08 }),
    row(1, { entryEligible: true, modeledHoldNet: -0.2, modeledExitNet: -0.05, realizedGross: -0.2, realizedNet: -0.24 }),
  ];
  const report = rollingPerformance(rows, 1_800_000_000_000 + 3 * 900_000);
  assert.equal(report.holdVersusExit.status, 'MODELED_ISOLATED');
  assert.equal(report.holdVersusExit.markets, 2);
  assert.equal(report.exchangeConfirmedTrading.class, 'UNAVAILABLE');
});
