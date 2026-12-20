import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { qualify } from './qualification.mjs';

test('qualification matches finalized outcomes without inventing probabilities or books', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-qual-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '2026-12-20'));
  writeFileSync(join(root, '2026-12-20', '1.json'), JSON.stringify({
    records: [
      { kind: 'SETTLEMENT', markets: [{ ticker: 'KXBTC15M-26DEC200615-15', result: 'yes', closeTime: '2026-12-20T11:15:00Z' }] },
      { kind: 'ORDERBOOK', ticker: 'KXBTC15M-26DEC200615-15', yesBids: [] },
    ],
  }));
  const report = qualify(root);
  assert.equal(report.matchedMarkets, 1);
  assert.equal(report.booksObserved, 1);
  assert.equal(report.probabilitiesAvailable, 0);
  assert.equal(report.profitabilityEstablished, false);
  assert.equal(report.calibration.reason, 'INSUFFICIENT_MARKETS');
});
