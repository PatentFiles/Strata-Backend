import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateHorizons, HORIZONS, selectHorizon } from './horizons.mjs';

const closeMs = Date.parse('2026-12-20T12:00:00Z');

test('fixed horizons keep the in-tolerance observation and record misses explicitly', () => {
  const decisions = [
    { missing: false, observedMs: closeMs - 301_000, remainingMs: 301_000, yesProbability: 0.41, marketImplied: 0.4 },
    { missing: false, observedMs: closeMs - 28_000, remainingMs: 28_000, yesProbability: 0.62, marketImplied: 0.58 },
  ];
  const five = selectHorizon(decisions, closeMs, HORIZONS.find(row => row.id === '5m'));
  const thirty = selectHorizon(decisions, closeMs, HORIZONS.find(row => row.id === '30s'));
  const ten = selectHorizon(decisions, closeMs, HORIZONS.find(row => row.id === '10m'));
  assert.equal(five.status, 'SCORED');
  assert.equal(five.p, 0.41);
  assert.equal(five.actualRemainingMs, 301_000);
  assert.equal(thirty.status, 'SCORED');
  assert.equal(thirty.p, 0.62);
  assert.equal(ten.status, 'MISSING');
  assert.equal(ten.reason, 'NO_OBSERVATION_IN_TOLERANCE');
  assert.equal(ten.p, null);
});

test('a nearby horizon is not substituted for a missing one', () => {
  const decisions = [
    { missing: false, observedMs: closeMs - 60_000, remainingMs: 60_000, yesProbability: 0.7 },
  ];
  const horizons = evaluateHorizons(decisions, closeMs);
  assert.equal(horizons['60s'].status, 'SCORED');
  assert.equal(horizons['30s'].status, 'MISSING');
  assert.equal(horizons['15s'].status, 'MISSING');
  assert.equal(horizons['2m'].status, 'MISSING');
});
