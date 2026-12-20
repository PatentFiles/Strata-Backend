import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteBook } from './bookQuotes.mjs';

test('Kalshi books use the highest bid and implied opposite ask', () => {
  const quotes = quoteBook({
    yesBids: [['0.01', '9'], ['0.40', '2'], ['0.38', '4']],
    noBids: [['0.02', '8'], ['0.55', '3']],
  });
  assert.equal(quotes.yesBid, 0.4);
  assert.equal(quotes.noBid, 0.55);
  assert.equal(quotes.yesAsk, 0.45);
  assert.equal(quotes.noAsk, 0.6);
  assert.equal(quotes.spread, 0.05);
  assert.equal(quotes.marketImplied, 0.425);
  assert.equal(quotes.executable, true);
  assert.notEqual(quotes.marketImplied, quotes.yesAsk);
});

test('crossed or incomplete books do not invent a midpoint', () => {
  assert.equal(quoteBook({ yesBids: [['0.60', '2']], noBids: [['0.50', '2']] }).marketImplied, null);
  assert.equal(quoteBook({ yesBids: [], noBids: [['0.40', '2']] }).executable, false);
  assert.equal(quoteBook({ missing: true }).marketImplied, null);
});
