import assert from 'node:assert/strict';
import test from 'node:test';
import { discoveryReport } from './discovery.mjs';

test('Coinbase lead-lag stays descriptive and is not adopted', () => {
  const brti = [];
  const coinbase = [];
  for (let i = 0; i < 80; i++) {
    const at = 1_000_000 + i * 1_000;
    brti.push({ observedMs: at, priceUsd: 100000 + i });
    if (i % 5 === 0) coinbase.push({ observedMs: at - 1_000, priceUsd: 100000 + i, missing: false });
  }
  const report = discoveryReport({ brti, coinbase });
  assert.equal(report.adopted, false);
  assert.equal(report.role, 'READ_ONLY_MARKET_INTELLIGENCE');
  assert.ok(report.alignedBrtiSeconds >= 80);
  assert.equal(JSON.stringify(report).includes('100000'), false);
  assert.equal(report.coinbaseReturnSamples, 0);
  assert.equal(report.coinbaseVsKalshi.strongestLagMs, null);
  assert.equal(report.coinbaseVsBrtiCadence.cadenceMs, 5_000);
});
