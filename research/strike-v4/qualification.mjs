import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calibrateMarkets } from './calibration.mjs';
import { attribute } from './attribution.mjs';

function walk(dir, files = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) walk(path, files);
    else if (name.name.endsWith('.json') && name.name !== 'health.json' && name.name !== 'qualification.json') files.push(path);
  }
  return files;
}

/** Join recorded public observations to later finalized results. Missing books stay missing. */
export function qualify(root) {
  const settlements = new Map();
  const books = new Map();
  const brti = new Map();
  for (const file of walk(root)) {
    const row = JSON.parse(readFileSync(file, 'utf8'));
    for (const record of row.records ?? []) {
      if (record.kind === 'SETTLEMENT') {
        for (const market of record.markets ?? []) {
          if (market?.ticker && (market.result === 'yes' || market.result === 'no')) settlements.set(market.ticker, market);
        }
      }
      if (record.kind === 'ORDERBOOK' && record.ticker && !record.missing) {
        const previous = books.get(record.ticker);
        if (!previous || (record.observedMs ?? 0) >= (previous.observedMs ?? 0)) books.set(record.ticker, record);
      }
      if (record.kind === 'BRTI' && !record.missing && Number.isFinite(record.priceUsd)) {
        brti.set(record.observedMs ?? record.receivedMs, record);
      }
    }
  }
  const matched = [...settlements.values()].map(market => {
    const closeMs = Date.parse(market.closeTime);
    const book = books.get(market.ticker);
    const bookBeforeClose = Boolean(book && Number.isFinite(closeMs) && (book.observedMs ?? 0) <= closeMs);
    return {
      market: market.ticker,
      closeMs,
      outcome: { result: market.result },
      bookObserved: bookBeforeClose,
      brtiObserved: brti.size > 0,
      p: null,
    };
  });
  return {
    matchedMarkets: matched.length,
    independentUnit: 'MARKET',
    booksObserved: matched.filter(row => row.bookObserved).length,
    booksMissing: matched.filter(row => !row.bookObserved).length,
    brtiObservations: brti.size,
    probabilitiesAvailable: 0,
    calibration: calibrateMarkets([]),
    attribution: attribute([]),
    executableValidation: false,
    profitabilityEstablished: false,
    modeledResults: false,
    exchangeConfirmedResults: false,
    note: 'Public recorder rows do not contain BRTI-based probabilities. Adjacent quarter-hour contracts are not independent trials. Calibration stays unavailable until those observations exist.',
    markets: matched,
  };
}

export function writeQualification(root) {
  const report = qualify(root);
  writeFileSync(join(root, 'qualification.json'), JSON.stringify(report), { mode: 0o600 });
  return report;
}

if (process.argv[1]?.endsWith('qualification.mjs')) {
  const root = process.argv[2];
  process.stdout.write(`${JSON.stringify(process.argv[3] === 'write' ? writeQualification(root) : qualify(root))}\n`);
}
