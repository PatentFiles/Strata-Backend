import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyEvaluation, classifyReason, primaryConstraint } from './rejection.mjs';

test('missing evidence and economic refusals stay distinct', () => {
  assert.equal(classifyReason('BRTI_WINDOW_INCOMPLETE'), 'MISSING_BRTI');
  assert.equal(classifyReason('wv3_volatility_history_gap'), 'VOLATILITY_HISTORY_GAP');
  assert.equal(classifyReason('BOOK_MISSING'), 'STALE_OR_MISSING_BOOK');
  assert.equal(classifyEvaluation({
    missing: false, entryEligible: false, yesProbability: 0.5, yesAsk: 0.52, noAsk: 0.52, remainingMs: 90_000,
  }), 'NEGATIVE_GROSS_EXPECTED_VALUE');
  assert.equal(classifyEvaluation({
    missing: false, entryEligible: false, yesProbability: 0.56, yesAsk: 0.55, noAsk: 0.50, remainingMs: 90_000, uncertainty: 0.03,
  }), 'NEGATIVE_FEE_ADJUSTED_EXPECTED_VALUE');
  assert.equal(primaryConstraint([
    { missing: true, reason: 'BRTI_WINDOW_INCOMPLETE' },
    { missing: false, entryEligible: false, yesProbability: 0.5, yesAsk: 0.52, noAsk: 0.52, remainingMs: 90_000 },
  ]), 'NEGATIVE_GROSS_EXPECTED_VALUE');
  assert.equal(primaryConstraint([]), 'MISSING_CORE_EVALUATION');
  assert.equal(primaryConstraint([
    { missing: false, entryEligible: true, yesProbability: 0.8, yesAsk: 0.5, noAsk: 0.52, remainingMs: 20_000 },
  ], {
    missing: false, entryEligible: false, yesProbability: 0.61, yesAsk: 0.5, noAsk: 0.52, remainingMs: 40_000,
    uncertainty: 0.2,
  }), 'EXCESSIVE_MODEL_UNCERTAINTY');
});
