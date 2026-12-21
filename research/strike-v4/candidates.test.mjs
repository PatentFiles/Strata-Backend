import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateModels, candidateReport } from './candidates.mjs';

const models = {
  A_SETTLEMENT: 0.61, B_VOLATILITY: 0.55, C_MOMENTUM: 0.62, D_MEAN_REVERSION: 0.58,
  E_BOOK: 0.6, F_DISCOVERY: 0.61, G_SETTLEMENT_WINDOW: 0.64,
};

test('candidate probabilities are copied only when every frozen model is present', () => {
  assert.equal(candidateModels({ candidates: { models } }).A_SETTLEMENT, 0.61);
  assert.equal(candidateModels({ candidates: { models: { A_SETTLEMENT: 0.6 } } }), null);
});

test('candidate regime scores stay unpromoted and keep a chronological holdout', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    p: 0.61, closeMs: i, outcome: { result: i % 2 ? 'yes' : 'no' },
    marketImplied: 0.5, regime: i < 5 ? 'NORMAL' : 'VOLATILE', momentum: i < 3 ? 2 : 0.2,
    meanReversionGap: i < 4 ? 1 : -1, liquidityContracts: i < 6 ? 80 : 10,
    remainingMs: i < 7 ? 120_000 : 30_000, candidateModels: models,
  }));
  const report = candidateReport(rows);
  assert.equal(report.promoted, false);
  assert.equal(report.adopted, 'A_SETTLEMENT');
  assert.equal(report.candidateMarkets, 10);
  assert.equal(report.development.markets, 7);
  assert.equal(report.holdout.markets, 3);
  assert.equal(report.regimes.settlementWindow.LATE.markets, 3);
});
