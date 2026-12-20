import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { acceptBrtiObservation, appendBrtiSample } from './brtiConsume.mjs';

const now = 1_800_000_000_000;
const sample = {
  source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', channel: 'cfbenchmarks_value',
  priceUsd: 100000.12, sourceAtMs: now - 500, receivedAtMs: now - 400,
  tradingAuthority: false, credentialsStored: false,
};

test('BRTI consumer keeps millisecond source time and rejects Coinbase labels, stale ticks and conflicts', () => {
  const accepted = acceptBrtiObservation(sample, now);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.observation.observedMs, now - 500);
  assert.equal(acceptBrtiObservation({ ...sample, source: 'COINBASE' }, now).reason, 'not_brti');
  assert.equal(acceptBrtiObservation({ ...sample, sourceAtMs: now - 6_000 }, now).reason, 'stale');
  assert.equal(acceptBrtiObservation({ ...sample, sourceAtMs: now - 800 }, now, { sourceAtMs: now - 500, priceUsd: 1 }).reason, 'sequence');
  assert.equal(acceptBrtiObservation({ ...sample, priceUsd: 99 }, now, { sourceAtMs: sample.sourceAtMs, priceUsd: sample.priceUsd }).reason, 'duplicate_conflict');
});

test('BRTI sample store is restart-safe and does not duplicate the same source timestamp', t => {
  const root = mkdtempSync(join(tmpdir(), 'strike-brti-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const observation = acceptBrtiObservation(sample, now).observation;
  assert.equal(appendBrtiSample(root, observation).duplicate, false);
  assert.equal(appendBrtiSample(root, observation).duplicate, true);
});
