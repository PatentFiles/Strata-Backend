import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { classify } from './catalog.mjs';

for (const [name, rows, reason] of [
  ['no result', undefined, 'unverified'],
  ['empty', [], 'unverified'],
  ['null', [null], 'unverified'],
  ['inconsistent', [{ present: false, inert: true }], 'unverified'],
  ['missing or incomplete', [{ present: false, inert: false }], 'missing_or_partial'],
  ['inert', [{ present: true, inert: true }], 'inert'],
  ['unreviewed replacement', [{ present: true, inert: false }], 'unverified'],
  [
    'multiple rows',
    [
      { present: true, inert: true },
      { present: true, inert: true },
    ],
    'unverified',
  ],
  ['coercion', [{ present: 'true', inert: 1 }], 'unverified'],
  ['caller supplies authority', [{ issuerReady: true, executionAuthority: true }], 'unverified'],
])
  test(name, () => {
    assert.deepEqual(classify(rows), {
      reason,
      issuerReady: false,
      permissionRecorded: false,
      executionAuthority: 'NONE',
    });
  });

test('offline SQL is byte-identical to the reviewed local projections', () => {
  for (const [name, hash] of [
    ['registry.sql', '05bbffe136e2735078dcc5af44f57e17969439f80825a44fb1207f3de067b8f9'],
    ['locked-review-body.sql', 'cf02fb0358f0b6660cd84fe70f5bc1e88c03b4f763fb053e41bc827836499a8b'],
  ])
    assert.equal(
      createHash('sha256')
        .update(readFileSync(new URL(name, import.meta.url)))
        .digest('hex'),
      hash,
    );
});

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const probe = fileURLToPath(new URL('./check-pg17.mjs', import.meta.url));
const flags = {
  NODE_ENV: 'test',
  STRATA_OFFLINE_ORDERS_DISABLED: 'true',
  LIVE_EXECUTION_ENABLED: 'false',
  V13_PRODUCTION_EXECUTION_ENABLED: 'false',
  FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'false',
};
// No PG binary or real secret is present. Each case must refuse before importing the driver.
for (const [name, env, args = []] of [
  ['only explicit test mode', { NODE_ENV: 'other' }],
  ['reject missing order fence', { STRATA_OFFLINE_ORDERS_DISABLED: '' }],
  ['reject enabled execution', { LIVE_EXECUTION_ENABLED: 'true' }],
  ['reject enabled worker', { FORWARD_TEST_PRODUCTION_WORKER_ENABLED: 'true' }],
  ['reject production', { V13_PRODUCTION_EXECUTION_ENABLED: 'true' }],
  ['reject database override', { DATABASE_URL: 'invalid' }],
  ['reject PG environment', { PGHOST: 'invalid' }],
  ['reject provider environment', { RAILWAY_PROJECT_ID: 'invalid' }],
  ['reject any arguments', {}, ['--host=invalid']],
])
  test(name, () => {
    const result = spawnSync(process.execPath, [probe, ...args], {
      env: { ...flags, ...env },
      encoding: 'utf8',
      timeout: 4000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires_empty_disposable_environment/);
    assert.equal(result.stdout, '');
  });
