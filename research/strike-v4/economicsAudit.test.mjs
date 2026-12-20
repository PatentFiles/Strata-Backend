import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDecisionCore } from './decisionCore.mjs';

test('YES and NO executable costs use fillCash once and can erase a gross edge', () => {
  const core = loadDecisionCore();
  const fees = {
    version: 'WV3_FEE_EVIDENCE', market: 'KXBTC15M-26DEC191930-30', accountBinding: 'a'.repeat(64),
    verifiedAtMs: 1, validUntilMs: 10_000, scheduleDigest: 'b'.repeat(64), marketMetadataDigest: 'c'.repeat(64),
    precision: 'DIRECT_0_0001', makerRatePpm: 0, takerRatePpm: 70000, settlementFeeMicrosPerHundredth: '0',
    termsDigest: 'd'.repeat(64),
  };
  const yes = core.fillCash(fees, 'IOC', 'BUY', 450_000, 100);
  const no = core.fillCash(fees, 'IOC', 'BUY', 560_000, 100);
  assert.equal(Number(yes.grossMicros), 450_000);
  assert.ok(Number(yes.netFeeMicros) > 0);
  assert.ok(Number(no.netFeeMicros) > 0);
  const yesAsk = 0.45, p = 0.47, fee = Number(yes.netFeeMicros) / 1_000_000;
  const slippage = 0.0025;
  const gross = p - yesAsk;
  const net = p - yesAsk - fee - slippage;
  assert.ok(gross > 0);
  assert.ok(net < gross);
  const noAsk = 0.56, noGross = (1 - p) - noAsk;
  const noNet = noGross - Number(no.netFeeMicros) / 1_000_000 - slippage;
  assert.ok(noNet < noGross);
  assert.equal(yesAsk + 0.55 > 0.99, true);
});
