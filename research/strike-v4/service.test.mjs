import assert from 'node:assert/strict';
import test from 'node:test';
import { assertRecorderIsolation } from './recorder.mjs';

test('recorder refuses financial credentials and never claims order authority', () => {
  assert.deepEqual(assertRecorderIsolation({ STRIKE_RECORDER_ROOT: '/data' }), {
    ordersSubmitted: 0, financialWrites: 0, credentialsStored: false,
  });
  assert.throws(() => assertRecorderIsolation({ DATABASE_URL: 'postgres://example' }), /financial_credential_refused/);
  assert.throws(() => assertRecorderIsolation({ KALSHI_INDEX2_PRIVATE_KEY: 'nope' }), /financial_credential_refused/);
});
