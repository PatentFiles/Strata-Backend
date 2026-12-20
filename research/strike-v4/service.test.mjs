import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assertRecorderIsolation } from './recorder.mjs';

test('recorder refuses financial credentials and never claims order authority', () => {
  assert.deepEqual(assertRecorderIsolation({ STRIKE_RECORDER_ROOT: '/data' }), {
    ordersSubmitted: 0, financialWrites: 0, credentialsStored: false,
  });
  assert.throws(() => assertRecorderIsolation({ DATABASE_URL: 'postgres://example' }), /financial_credential_refused/);
  assert.throws(() => assertRecorderIsolation({ KALSHI_INDEX2_PRIVATE_KEY: 'nope' }), /financial_credential_refused/);
});

test('BRTI sampling runs on a worker thread so qualification walks cannot skip publisher seconds', () => {
  const service = readFileSync(new URL('./service.mjs', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('./brtiWorker.mjs', import.meta.url), 'utf8');
  assert.match(service, /worker_threads/);
  assert.match(service, /brtiWorker\.mjs/);
  assert.match(worker, /setTimeout\(resolve, 250\)/);
  assert.equal(service.includes('pollBrti'), false);
});
