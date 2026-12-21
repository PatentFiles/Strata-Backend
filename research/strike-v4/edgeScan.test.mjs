import assert from 'node:assert/strict';
import test from 'node:test';
import { allocationReport, bottleneck, bottleneckReport, makerTakerReport, settlementWindowEconomics } from './edgeScan.mjs';

test('fee drag and uncertainty stay distinct bottlenecks', () => {
  assert.equal(bottleneck({
    p: 0.51, yesAsk: 0.50, noAsk: 0.52, yesBid: 0.48, noBid: 0.50, spread: 0.02, uncertainty: 0.01, liquidityContracts: 10,
  }), 'FEES');
  assert.equal(bottleneck({
    p: 0.62, yesAsk: 0.50, noAsk: 0.55, yesBid: 0.49, noBid: 0.44, spread: 0.01, uncertainty: 0.2, liquidityContracts: 10,
  }), 'MODEL_UNCERTAINTY');
  assert.equal(bottleneck({}), 'MISSING_EVIDENCE');
});

test('maker economics remain unqualified and Kelly stays unavailable without eligible markets', () => {
  const rows = [{
    p: 0.58, yesAsk: 0.50, noAsk: 0.52, yesBid: 0.48, noBid: 0.50, spread: 0.02,
    uncertainty: 0.04, liquidityContracts: 12, remainingMs: 40_000, marketImplied: 0.49,
    outcome: { result: 'yes' }, entryEligible: false,
  }];
  const maker = makerTakerReport(rows);
  assert.equal(maker.passiveOrdersEnabled, false);
  assert.equal(maker.passiveOrdersQualified, false);
  assert.equal(maker.makerRate, 0);
  assert.ok(maker.meanMakerNetIfFilled > maker.meanTakerNet);
  const allocation = allocationReport(rows);
  assert.equal(allocation.status, 'UNAVAILABLE_NO_ENTRY_ELIGIBLE_MARKETS');
  assert.equal(allocation.martingale, false);
  const window = settlementWindowEconomics(rows, { '60s': { scoredMarkets: 1, missingMarkets: 0, calibration: { brier: 0.01 }, marketImpliedBaseline: { marketBrier: 0.02 } } });
  assert.equal(window.advantageEstablished, false);
  assert.equal(bottleneckReport(rows).parametersWeakened, false);
});
