import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { calibrateMarkets } from './calibration.mjs';
import { attribute } from './attribution.mjs';
import { evaluateMarket } from './marketEvaluation.mjs';

function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) walk(path, files);
    else if (name.name.endsWith('.json') && name.name !== 'health.json' && name.name !== 'qualification.json') files.push(path);
  }
  return files;
}

function bytes(dir) {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    total += name.isDirectory() ? bytes(path) : statSync(path).size;
  }
  return total;
}

function loadBrtiSamples(root) {
  const samples = [];
  const base = join(root, 'brti');
  if (!existsSync(base)) return samples;
  for (const day of readdirSync(base, { withFileTypes: true })) {
    if (!day.isDirectory()) continue;
    const path = join(base, day.name, 'samples.jsonl');
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (row?.source === 'EXISTING_BRTI_PUBLISHER' && row.indexId === 'BRTI' && Number.isFinite(row.observedMs)) samples.push(row);
    }
  }
  return samples;
}

/** Join recorded observations to later finalized results. Missing books and BRTI stay missing. */
export function qualify(root) {
  const settlements = new Map();
  const books = new Map();
  const bookHistory = new Map();
  const strikes = new Map();
  const recorded = new Set();
  const brti = new Map();
  let observations = 0;
  let errors = 0;
  for (const sample of loadBrtiSamples(root)) brti.set(sample.observedMs, sample);
  const recoveredPath = join(root, 'recovered-settlements.json');
  if (existsSync(recoveredPath)) {
    try {
      for (const market of JSON.parse(readFileSync(recoveredPath, 'utf8'))) {
        if (market?.ticker && (market.result === 'yes' || market.result === 'no')) settlements.set(market.ticker, market);
      }
    } catch { errors++; }
  }
  for (const file of walk(root)) {
    if (file.split(/[/\\]/).includes('brti') || file.endsWith('recovered-settlements.json')) continue;
    let row;
    try { row = JSON.parse(readFileSync(file, 'utf8')); }
    catch { errors++; continue; }
    observations++;
    if (row.market?.ticker) {
      recorded.add(row.market.ticker);
      if (Number.isFinite(row.market.floorStrike)) strikes.set(row.market.ticker, row.market.floorStrike);
    }
    for (const market of row.markets ?? []) {
      if (market?.ticker) recorded.add(market.ticker);
      if (market?.ticker && Number.isFinite(market.floorStrike)) strikes.set(market.ticker, market.floorStrike);
    }
    for (const record of row.records ?? []) {
      if (record.kind === 'SETTLEMENT') {
        for (const market of record.markets ?? []) {
          if (market?.ticker && (market.result === 'yes' || market.result === 'no')) settlements.set(market.ticker, market);
        }
      }
      if (record.kind === 'ORDERBOOK' && record.ticker && !record.missing) {
        recorded.add(record.ticker);
        const previous = books.get(record.ticker);
        if (!previous || (record.observedMs ?? 0) >= (previous.observedMs ?? 0)) books.set(record.ticker, record);
        if (!bookHistory.has(record.ticker)) bookHistory.set(record.ticker, []);
        bookHistory.get(record.ticker).push(record);
      }
      if (record.kind === 'BRTI' && !record.missing && Number.isFinite(record.priceUsd) && record.source === 'EXISTING_BRTI_PUBLISHER') {
        brti.set(record.observedMs ?? record.receivedMs, record);
      }
    }
  }
  const matched = [...settlements.values()].map(market => {
    const closeMs = Date.parse(market.closeTime);
    const book = books.get(market.ticker);
    const bookBeforeClose = Boolean(book && Number.isFinite(closeMs) && (book.observedMs ?? 0) <= closeMs);
    const window = [...brti.values()].filter(sample => Number.isFinite(closeMs)
      && sample.observedMs > closeMs - 60_000 && sample.observedMs <= closeMs);
    const evaluation = Number.isFinite(closeMs) ? evaluateMarket({
      closeMs,
      floorStrike: strikes.get(market.ticker) ?? market.floorStrike,
      books: bookHistory.get(market.ticker) ?? [],
      brti: [...brti.values()],
    }) : { p: null, marketImplied: null, remainingMs: null, reason: 'INCOMPLETE_EVIDENCE' };
    return {
      market: market.ticker,
      closeMs,
      outcome: { result: market.result },
      bookObserved: bookBeforeClose,
      executableBook: Boolean(book && Number.isFinite(book.yesBid) && Number.isFinite(book.noBid)),
      brtiObserved: window.length > 0,
      brtiWindowSamples: window.length,
      p: evaluation.p,
      marketImplied: evaluation.marketImplied ?? null,
      remainingMs: evaluation.remainingMs ?? null,
      regime: evaluation.regime ?? null,
      priceMicros: evaluation.priceMicros ?? null,
      noAskMicros: evaluation.noAskMicros ?? null,
      evaluationReason: evaluation.reason,
      strategyId: 'strike-quantitative-v4',
    };
  });
  const scored = matched.filter(row => Number.isFinite(row.p));
  const latestBrti = [...brti.values()].sort((a, b) => (b.observedMs ?? 0) - (a.observedMs ?? 0))[0] ?? null;
  return {
    matchedMarkets: matched.length,
    distinctMarkets: recorded.size,
    finalizedMarkets: settlements.size,
    completeBrtiMarkets: matched.filter(row => row.brtiObserved).length,
    executableBookMarkets: matched.filter(row => row.executableBook).length,
    independentUnit: 'MARKET',
    recordedObservations: observations,
    booksObserved: matched.filter(row => row.bookObserved).length,
    booksMissing: matched.filter(row => !row.bookObserved).length,
    brtiObservations: brti.size,
    missingBrtiMarkets: matched.filter(row => !row.brtiObserved).length,
    probabilitiesAvailable: scored.length,
    modelEvaluations: scored.length,
    calibration: calibrateMarkets(scored),
    calibrationSampleSize: scored.length,
    marketImpliedComparison: scored.length ? {
      markets: scored.length,
      modelBrier: scored.reduce((sum, row) => sum + (row.p - Number(row.outcome.result === 'yes')) ** 2, 0) / scored.length,
      marketBrier: scored.filter(row => Number.isFinite(row.marketImplied)).length
        ? scored.filter(row => Number.isFinite(row.marketImplied)).reduce((sum, row) => sum + (row.marketImplied - Number(row.outcome.result === 'yes')) ** 2, 0)
          / scored.filter(row => Number.isFinite(row.marketImplied)).length
        : null,
    } : null,
    feeAdjustedModeledExpectancy: modeledExpectancy(scored),
    modeledRisk: modeledRisk(scored),
    expectedVersusActual: scored.length ? {
      markets: scored.length,
      meanModelProbability: scored.reduce((sum, row) => sum + row.p, 0) / scored.length,
      observedYesRate: scored.reduce((sum, row) => sum + Number(row.outcome.result === 'yes'), 0) / scored.length,
      class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
    } : null,
    attribution: attribute([]),
    executableValidation: false,
    profitabilityEstablished: false,
    modeledResults: scored.length > 0,
    exchangeConfirmedResults: matched.length > 0,
    dataFreshnessMs: latestBrti ? Date.now() - latestBrti.observedMs : null,
    storageBytes: bytes(root),
    recorderErrors: errors,
    strategyId: 'strike-quantitative-v4',
    strategyVersion: '4.0.0',
    note: 'Public recorder rows do not contain BRTI-based probabilities. Adjacent quarter-hour contracts are not independent trials. Calibration stays unavailable until those observations exist.',
    unresolvedTickers: [...recorded].filter(ticker => !settlements.has(ticker)),
    markets: matched,
  };
}

function takerFee(price) {
  const raw = 0.07 * price * (1 - price);
  return Math.ceil(raw * 10_000) / 10_000;
}

function modeledRisk(rows) {
  const trades = [];
  for (const row of rows) {
    if (!Number.isFinite(row.p) || !Number.isFinite(row.priceMicros)) continue;
    const yesAsk = row.priceMicros / 1_000_000;
    const yesFee = takerFee(yesAsk);
    const yes = row.outcome.result === 'yes' ? 1 : 0;
    if (row.p - yesAsk - yesFee > 0.01) trades.push(yes - yesAsk - yesFee);
    else if (Number.isFinite(row.noAskMicros)) {
      const noAsk = row.noAskMicros / 1_000_000;
      const noFee = takerFee(noAsk);
      if ((1 - row.p) - noAsk - noFee > 0.01) trades.push((1 - yes) - noAsk - noFee);
    }
  }
  if (!trades.length) return null;
  let equity = 0, peak = 0, drawdown = 0;
  for (const trade of trades) {
    equity += trade;
    if (equity > peak) peak = equity;
    drawdown = Math.max(drawdown, peak - equity);
  }
  const yesRate = rows.filter(row => Number.isFinite(row.p)).length
    ? rows.filter(row => row.outcome.result === 'yes').length / rows.filter(row => Number.isFinite(row.p)).length
    : null;
  const n = rows.filter(row => Number.isFinite(row.p)).length;
  const z = 1.96;
  const center = yesRate == null ? null : (yesRate + z * z / (2 * n)) / (1 + z * z / n);
  const margin = yesRate == null ? null : z * Math.sqrt((yesRate * (1 - yesRate) + z * z / (4 * n)) / n) / (1 + z * z / n);
  return {
    markets: trades.length,
    maxDrawdownPerContract: drawdown,
    observedYesRate: yesRate,
    yesRateInterval95: center == null ? null : [Math.max(0, center - margin), Math.min(1, center + margin)],
    serialDependence: 'ADJACENT_MARKETS_NOT_INDEPENDENT',
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
    riskOfRuin: trades.length < 200 ? 'INSUFFICIENT_MARKETS' : 'NOT_ESTIMATED_FROM_MODELED_TRADES_ALONE',
  };
}

function modeledExpectancy(rows) {
  const trades = [];
  for (const row of rows) {
    if (!Number.isFinite(row.p) || !Number.isFinite(row.priceMicros)) continue;
    const yesAsk = row.priceMicros / 1_000_000;
    const yesFee = takerFee(yesAsk);
    const yesEdge = row.p - yesAsk - yesFee;
    const yes = row.outcome.result === 'yes' ? 1 : 0;
    if (yesEdge > 0.01) trades.push(yes - yesAsk - yesFee);
    else if (Number.isFinite(row.noAskMicros)) {
      const noAsk = row.noAskMicros / 1_000_000;
      const noFee = takerFee(noAsk);
      if ((1 - row.p) - noAsk - noFee > 0.01) trades.push((1 - yes) - noAsk - noFee);
    }
  }
  if (!trades.length) return null;
  return {
    markets: trades.length,
    meanNetPerContract: trades.reduce((sum, value) => sum + value, 0) / trades.length,
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
    feeClass: 'quadratic',
    feeMultiplier: 1,
  };
}

export function publicQualification(report, extras = {}) {
  const { markets, unresolvedTickers, ...aggregate } = report;
  void unresolvedTickers;
  return {
    ...aggregate,
    matchedMarketCount: markets.length,
    ...extras,
    rawBrtiExposed: false,
    credentialsStored: false,
    ordersSubmitted: 0,
    financialWrites: 0,
    profitabilityEstablished: false,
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
