import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { captureOnce, retain } from './recorder.mjs';

test('recorder stores public observations without credentials or orders', async t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-rec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fetchImpl = async url => {
    const body = String(url).includes('/orderbook') ? { orderbook_fp: { yes_dollars: [['0.40', '2']], no_dollars: [['0.55', '3']] } }
      : String(url).includes('/trades') ? { trades: [{ trade_id: 't1' }] }
      : String(url).includes('coinbase') ? { price: '100000.12', time: new Date().toISOString() }
      : { markets: [{ ticker: 'KXBTC15M-26DEC200600-00', status: 'active', open_time: '2026-12-20T05:45:00Z', close_time: '2026-12-20T06:00:00Z', floor_strike: 100000 }] };
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify(body)) };
  };
  const result = await captureOnce({ root, fetchImpl, now: () => Date.now() });
  const saved = JSON.parse(readFileSync(result.path, 'utf8'));
  assert.equal(saved.credentialsStored, false);
  assert.equal(saved.ordersSubmitted, 0);
  assert.equal(saved.financialWrites, 0);
  assert.equal(saved.records.some(row => row.kind === 'BRTI' && row.missing), true);
  assert.equal(result.health.files, 1);
  assert.equal(retain(root, 14), 0);
});
