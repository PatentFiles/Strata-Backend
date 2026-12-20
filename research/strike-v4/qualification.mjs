import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { calibrateMarkets } from './calibration.mjs';
import { attribute } from './attribution.mjs';
import { loadBrtiSamples, recorderDiagnostics } from './diagnostics.mjs';
import { rollingPerformance } from './performance.mjs';

const SCORE_HORIZON_MS = 30_000;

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

function completeWindow(samples, closeMs) {
  const window = samples.filter(sample => Number.isFinite(closeMs)
    && sample.observedMs > closeMs - 60_000 && sample.observedMs <= closeMs)
    .sort((a, b) => a.observedMs - b.observedMs);
  if (window.length < 60) return { complete: false, samples: window.length };
  for (let i = 1; i < window.length; i++) {
    const gap = window[i].observedMs - window[i - 1].observedMs;
    if (gap < 500 || gap > 1_500) return { complete: false, samples: window.length };
  }
  return { complete: true, samples: window.length };
}

function executableBook(book, closeMs) {
  if (!book || !Number.isFinite(closeMs) || (book.observedMs ?? 0) > closeMs) return false;
  const yesAsk = Number.isFinite(book.yesAsk) ? book.yesAsk : (Number.isFinite(book.noBid) ? 1 - book.noBid : null);
  const noAsk = Number.isFinite(book.noAsk) ? book.noAsk : (Number.isFinite(book.yesBid) ? 1 - book.yesBid : null);
  const liquidity = Number(book.yesLiquidityContracts ?? book.liquidityContracts ?? 0)
    + Number(book.noLiquidityContracts ?? 0);
  return Number.isFinite(book.yesBid) && Number.isFinite(book.noBid) && Number.isFinite(yesAsk) && Number.isFinite(noAsk)
    && yesAsk > 0 && noAsk > 0 && liquidity > 0;
}

function chooseDecision(decisions, closeMs) {
  const eligible = decisions.filter(row => !row.missing && Number.isFinite(row.yesProbability)
    && Number.isFinite(row.observedMs) && row.observedMs < closeMs)
    .sort((a, b) => a.observedMs - b.observedMs);
  const horizon = eligible.filter(row => row.observedMs <= closeMs - SCORE_HORIZON_MS);
  return (horizon.length ? horizon : eligible).at(-1) ?? null;
}

function modeledOutcome(decision, result) {
  if (!decision?.entryEligible) return { realizedGross: null, realizedNet: null };
  const yes = result === 'yes';
  const sideYes = decision.entryReason === 'YES_IOC';
  const ask = (sideYes ? decision.yesAskMicros : decision.noAskMicros) / 1_000_000;
  const payout = sideYes === yes ? 1 : 0;
  const fee = Number.isFinite(decision.feeMicros) ? decision.feeMicros / 1_000_000 : 0;
  const friction = 0.0045;
  return { realizedGross: payout - ask, realizedNet: payout - ask - fee - friction };
}

/** Join recorded observations to later finalized results. Missing books and BRTI stay missing. */
export function qualify(root, extras = {}) {
  const settlements = new Map();
  const books = new Map();
  const bookHistory = new Map();
  const strikes = new Map();
  const recorded = new Set();
  const decisions = new Map();
  const decisionReasons = {};
  const brti = new Map();
  let observations = 0;
  let errors = 0;
  let duplicateSettlements = 0;
  let latestBookMs = null;
  let bookRecords = 0;
  let missingBookRecords = 0;
  for (const sample of loadBrtiSamples(root)) brti.set(sample.observedMs, sample);
  const recoveredPath = join(root, 'recovered-settlements.json');
  if (existsSync(recoveredPath)) {
    try {
      for (const market of JSON.parse(readFileSync(recoveredPath, 'utf8'))) {
        if (market?.ticker && (market.result === 'yes' || market.result === 'no')) {
          if (settlements.has(market.ticker)) duplicateSettlements++;
          settlements.set(market.ticker, market);
        }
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
          if (market?.ticker && (market.result === 'yes' || market.result === 'no')) {
            if (settlements.has(market.ticker)) duplicateSettlements++;
            settlements.set(market.ticker, market);
          }
        }
      }
      if (record.kind === 'ORDERBOOK') {
        bookRecords++;
        if (record.missing || !record.ticker) missingBookRecords++;
        const bookMs = record.receivedMs ?? record.observedMs;
        if (!record.missing && Number.isFinite(bookMs) && (latestBookMs == null || bookMs > latestBookMs)) latestBookMs = bookMs;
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
      if (record.kind === 'DECISION' && record.ticker) {
        recorded.add(record.ticker);
        if (!decisions.has(record.ticker)) decisions.set(record.ticker, []);
        decisions.get(record.ticker).push(record);
        const reason = record.missing ? (record.reason ?? 'MISSING') : 'CORE_PROBABILITY';
        decisionReasons[reason] = (decisionReasons[reason] ?? 0) + 1;
      }
    }
  }
  const recordedFinalized = [...recorded].filter(ticker => settlements.has(ticker));
  const historicalFinalizedOnly = [...settlements.keys()].filter(ticker => !recorded.has(ticker));
  const matched = recordedFinalized.map(ticker => {
    const market = settlements.get(ticker);
    const closeMs = Date.parse(market.closeTime);
    const book = books.get(ticker);
    const window = completeWindow([...brti.values()], closeMs);
    const decision = Number.isFinite(closeMs) ? chooseDecision(decisions.get(ticker) ?? [], closeMs) : null;
    const bookBeforeClose = Boolean(book && Number.isFinite(closeMs) && (book.observedMs ?? 0) <= closeMs);
    const yesAsk = book && Number.isFinite(book.yesAsk) ? book.yesAsk : (book && Number.isFinite(book.noBid) ? 1 - book.noBid : null);
    const yesBid = book && Number.isFinite(book.yesBid) ? book.yesBid : null;
    const economics = decision ? modeledOutcome(decision, market.result) : { realizedGross: null, realizedNet: null };
    return {
      market: ticker,
      closeMs,
      outcome: { result: market.result },
      bookObserved: bookBeforeClose,
      executableBook: executableBook(book, closeMs),
      brtiObserved: window.samples > 0,
      completeBrtiWindow: window.complete,
      brtiWindowSamples: window.samples,
      p: decision?.yesProbability ?? null,
      marketImplied: Number.isFinite(yesBid) && Number.isFinite(yesAsk) ? (yesBid + yesAsk) / 2 : null,
      remainingMs: decision?.remainingMs ?? null,
      regime: decision?.regime ?? null,
      priceMicros: decision?.yesAskMicros ?? (Number.isFinite(yesAsk) ? Math.round(yesAsk * 1_000_000) : null),
      noAskMicros: decision?.noAskMicros ?? null,
      yesAskMicros: decision?.yesAskMicros ?? null,
      spreadMicros: Number.isFinite(yesAsk) && Number.isFinite(yesBid) ? Math.round((yesAsk - yesBid) * 1_000_000) : null,
      liquidityContracts: book ? Number(book.yesLiquidityContracts ?? book.liquidityContracts ?? 0) : null,
      momentum: decision?.momentum ?? null,
      normalizedDistance: decision?.normalizedDistance ?? null,
      entryEligible: Boolean(decision?.entryEligible),
      evaluationReason: decision ? decision.reason : (decisions.get(ticker)?.length ? 'CORE_DECISION_INCOMPLETE' : 'NO_CORE_DECISION'),
      realizedGross: economics.realizedGross,
      realizedNet: economics.realizedNet,
      strategyId: 'strike-quantitative-v4',
      parameterHash: decision?.parameterHash ?? null,
      implementationHash: decision?.implementationHash ?? null,
    };
  });
  const scored = matched.filter(row => Number.isFinite(row.p));
  const latestBrti = [...brti.values()].sort((a, b) => (b.observedMs ?? 0) - (a.observedMs ?? 0))[0] ?? null;
  const performance = rollingPerformance(scored);
  const all = performance.windows.all;
  return {
    matchedMarkets: matched.length,
    distinctMarkets: recorded.size,
    recordedMarkets: recorded.size,
    finalizedMarkets: recordedFinalized.length,
    historicalFinalizedOnly: historicalFinalizedOnly.length,
    recoveredOrHistoricalFinalized: settlements.size,
    recordedFinalizedMarkets: recordedFinalized.length,
    completeBrtiMarkets: matched.filter(row => row.completeBrtiWindow).length,
    executableBookMarkets: matched.filter(row => row.executableBook).length,
    probabilityEligibleMarkets: scored.length,
    economicEligibleMarkets: scored.filter(row => row.entryEligible).length,
    independentUnit: 'MARKET',
    scoreHorizonMs: SCORE_HORIZON_MS,
    recordedObservations: observations,
    booksObserved: matched.filter(row => row.bookObserved).length,
    booksMissing: matched.filter(row => !row.bookObserved).length,
    brtiObservations: brti.size,
    missingBrtiMarkets: matched.filter(row => !row.brtiObserved).length,
    probabilitiesAvailable: scored.length,
    modelEvaluations: scored.length,
    coreDecisionMarkets: [...decisions.keys()].filter(ticker => (decisions.get(ticker) ?? []).some(row => !row.missing)).length,
    decisionReasons,
    calibration: calibrateMarkets(scored),
    calibrationSampleSize: scored.length,
    marketImpliedComparison: all.marketImpliedBaseline,
    feeAdjustedModeledExpectancy: all.economics.opportunityMarkets ? {
      markets: all.economics.opportunityMarkets,
      meanNetPerContract: all.economics.feeAdjustedModeledExpectancy,
      class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
      feeClass: 'quadratic',
      feeMultiplier: 1,
    } : null,
    modeledRisk: modeledRisk(scored),
    expectedVersusActual: scored.length ? {
      markets: scored.length,
      meanModelProbability: all.calibration.meanProbability,
      observedYesRate: all.calibration.observedYesRate,
      class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
    } : null,
    rollingReports: performance.windows,
    conditionAnalysis: performance.outOfSample,
    exchangeConfirmedResults: false,
    attribution: attribute([]),
    executableValidation: false,
    profitabilityEstablished: false,
    modeledResults: scored.length > 0,
    dataFreshnessMs: latestBrti ? Date.now() - latestBrti.observedMs : null,
    storageBytes: bytes(root),
    recorderErrors: errors,
    duplicateSettlements,
    diagnostics: recorderDiagnostics(root, {
      ...extras,
      bookFreshMs: latestBookMs == null ? null : Date.now() - latestBookMs,
      bookRecords,
      missingBookRecords,
    }),
    strategyId: 'strike-quantitative-v4',
    strategyVersion: '4.0.0',
    decisionImplementation: 'CORE_EVALUATE',
    note: 'Recorded markets, recovered historical settlements, complete BRTI windows and scored probabilities are separate populations. Adjacent quarter-hour contracts are not independent trials. Repeated observations of one contract are not independent outcomes.',
    unresolvedTickers: [...recorded].filter(ticker => !settlements.has(ticker)),
    markets: matched,
  };
}

function modeledRisk(rows) {
  const trades = rows.filter(row => row.entryEligible && Number.isFinite(row.realizedNet)).map(row => row.realizedNet);
  if (!trades.length) return null;
  let equity = 0, peak = 0, drawdown = 0;
  for (const trade of trades) {
    equity += trade;
    if (equity > peak) peak = equity;
    drawdown = Math.max(drawdown, peak - equity);
  }
  const scored = rows.filter(row => Number.isFinite(row.p));
  const yesRate = scored.length ? scored.filter(row => row.outcome.result === 'yes').length / scored.length : null;
  const n = scored.length;
  const z = 1.96;
  const center = yesRate == null ? null : (yesRate + z * z / (2 * n)) / (1 + z * z / n);
  const margin = yesRate == null || !n ? null : z * Math.sqrt((yesRate * (1 - yesRate) + z * z / (4 * n)) / n) / (1 + z * z / n);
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

export function writeQualification(root, extras = {}) {
  const report = qualify(root, extras);
  writeFileSync(join(root, 'qualification.json'), JSON.stringify(report), { mode: 0o600 });
  return report;
}

if (process.argv[1]?.endsWith('qualification.mjs')) {
  const root = process.argv[2];
  process.stdout.write(`${JSON.stringify(process.argv[3] === 'write' ? writeQualification(root) : qualify(root))}\n`);
}
