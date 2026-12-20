import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateMarket } from './marketEvaluation.mjs';

test('market evaluation refuses incomplete BRTI or book evidence and does not invent a probability', () => {
  const closeMs = 1_800_000_060_000;
  assert.equal(evaluateMarket({ closeMs, floorStrike: 100000, books: [], brti: [] }).p, null);
  const books = [{ observedMs: closeMs - 40_000, yesBid: 0.4, noBid: 0.55, yesAsk: 0.45, noAsk: 0.6 }];
  const brti = Array.from({ length: 8 }, (_, i) => ({
    source: 'EXISTING_BRTI_PUBLISHER', indexId: 'BRTI', priceUsd: 100010 + i * (i % 2 === 0 ? 3 : 1), observedMs: closeMs - 30_000 - (7 - i) * 1000,
  }));
  const scored = evaluateMarket({ closeMs, floorStrike: 100000, books, brti });
  assert.equal(Number.isFinite(scored.p), true);
  assert.ok(scored.p > 0.5);
  assert.ok(Math.abs(scored.marketImplied - 0.425) < 1e-12);
});
