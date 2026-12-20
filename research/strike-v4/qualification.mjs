import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { calibrateMarkets } from './calibration.mjs';
import { attribute } from './attribution.mjs';

function walk(dir, files = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) walk(path, files);
    else if (name.name.endsWith('.json') && name.name !== 'health.json') files.push(path);
  }
  return files;
}

/** Join recorded public observations to later finalized results. Missing books stay missing. */
export function qualify(root) {
  const settlements = new Map();
  const books = new Map();
  for (const file of walk(root)) {
    const row = JSON.parse(readFileSync(file, 'utf8'));
    for (const record of row.records ?? []) {
      if (record.kind === 'SETTLEMENT') {
        for (const market of record.markets ?? []) {
          if (market?.ticker && (market.result === 'yes' || market.result === 'no')) settlements.set(market.ticker, market);
        }
      }
      if (record.kind === 'ORDERBOOK' && record.ticker && !record.missing) books.set(record.ticker, record);
    }
  }
  const matched = [...settlements.values()].map(market => ({
    market: market.ticker,
    closeMs: Date.parse(market.closeTime),
    outcome: { result: market.result },
    bookObserved: books.has(market.ticker),
    p: null,
  }));
  return {
    matchedMarkets: matched.length,
    booksObserved: matched.filter(row => row.bookObserved).length,
    probabilitiesAvailable: 0,
    calibration: calibrateMarkets([]),
    attribution: attribute([]),
    executableValidation: false,
    profitabilityEstablished: false,
    note: 'Public recorder rows do not contain BRTI-based probabilities. Calibration stays unavailable until those observations exist.',
    markets: matched,
  };
}

if (process.argv[1]?.endsWith('qualification.mjs')) {
  process.stdout.write(`${JSON.stringify(qualify(process.argv[2]))}\n`);
}
