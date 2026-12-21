import assert from 'node:assert/strict';
import test from 'node:test';
import { complementaryReport, scanComplementary } from './complementary.mjs';

test('an uncrossed complementary book cannot lock a settlement edge after spread and fees', () => {
  const scan = scanComplementary({
    yesBids: [['0.40', '8']], noBids: [['0.55', '9']],
  });
  assert.equal(scan.locked, false);
  assert.equal(scan.combinedAsk, 1.05);
  assert.ok(scan.combinedCost > 1);
  assert.equal(scan.incompleteFillRisk, false);
});

test('incomplete books stay incomplete-fill risk rather than locked arbitrage', () => {
  const scan = scanComplementary({ yesBids: [], noBids: [['0.40', '4']] });
  assert.equal(scan.locked, false);
  assert.equal(scan.status, 'MISSING_OR_INCOMPLETE_BOOK');
  const report = complementaryReport([{ yesBids: [['0.40', '8']], noBids: [['0.55', '9']] }]);
  assert.equal(report.lockedComplementaryEdges, 0);
  assert.equal(report.ordersSubmitted, 0);
  assert.equal(report.crossVenueEquivalents.adopted, false);
});
