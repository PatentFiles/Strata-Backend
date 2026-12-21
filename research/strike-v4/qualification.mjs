import { readdirSync, readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { calibrateMarkets } from './calibration.mjs';
import { attribute } from './attribution.mjs';
import { bookTime, quoteBook } from './bookQuotes.mjs';
import { loadBrtiSamples, recorderDiagnostics } from './diagnostics.mjs';
import { evidenceFromCompact, loadEvidence, RAW_RETENTION_DAYS, DERIVED_RETENTION_DAYS } from './evidence.mjs';
import { evaluateHorizons } from './horizons.mjs';
import { rollingPerformance } from './performance.mjs';
import { classifyEvaluation, countBy, primaryConstraint } from './rejection.mjs';
import { complementaryReport } from './complementary.mjs';
import { discoveryReport } from './discovery.mjs';
import { allocationReport, bottleneckReport, makerTakerReport, settlementWindowEconomics } from './edgeScan.mjs';
import { candidateReport } from './candidates.mjs';

const SCORE_HORIZON_MS = 30_000;
const BOOK_SYNC_MS = 8_000;

function walk(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    if (name.isDirectory() && (name.name === 'evidence' || name.name === 'brti')) continue;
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

function chooseDecision(decisions, closeMs) {
  const eligible = decisions.filter(row => !row.missing && Number.isFinite(row.yesProbability)
    && Number.isFinite(row.observedMs) && row.observedMs < closeMs)
    .sort((a, b) => a.observedMs - b.observedMs);
  const horizon = eligible.filter(row => row.observedMs <= closeMs - SCORE_HORIZON_MS);
  return (horizon.length ? horizon : eligible).at(-1) ?? null;
}

function contemporaneousBook(books, decision, closeMs) {
  const ordered = (books ?? []).filter(book => {
    const at = bookTime(book);
    return Number.isFinite(at) && at <= closeMs;
  }).sort((a, b) => bookTime(a) - bookTime(b));
  if (!ordered.length) return null;
  if (!decision || !Number.isFinite(decision.observedMs)) return ordered.at(-1);
  let chosen = null;
  for (const book of ordered) {
    const at = bookTime(book);
    if (at <= decision.observedMs + 1_000) chosen = book;
  }
  if (chosen && Math.abs(bookTime(chosen) - decision.observedMs) <= BOOK_SYNC_MS) return chosen;
  return chosen ?? ordered.filter(book => bookTime(book) <= decision.observedMs).at(-1) ?? null;
}

function latestExecutable(books, closeMs) {
  return (books ?? []).filter(book => {
    const at = bookTime(book);
    return Number.isFinite(at) && at <= closeMs && quoteBook(book).executable;
  }).sort((a, b) => bookTime(a) - bookTime(b)).at(-1) ?? null;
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

function modeledHoldExit(decision, books, result, closeMs) {
  if (!decision?.entryEligible) return { modeledHoldNet: null, modeledExitNet: null };
  const sideYes = decision.entryReason === 'YES_IOC';
  const askMicros = sideYes ? decision.yesAskMicros : decision.noAskMicros;
  if (!Number.isFinite(askMicros)) return { modeledHoldNet: null, modeledExitNet: null };
  const ask = askMicros / 1_000_000;
  const fee = Number.isFinite(decision.feeMicros) ? decision.feeMicros / 1_000_000 : 0;
  const friction = 0.0045;
  const payout = (sideYes ? result === 'yes' : result === 'no') ? 1 : 0;
  const later = (books ?? []).filter(book => {
    const at = bookTime(book);
    return Number.isFinite(at) && at > decision.observedMs && at < closeMs && quoteBook(book).executable;
  }).sort((a, b) => bookTime(a) - bookTime(b)).at(-1);
  if (!later) return { modeledHoldNet: payout - ask - fee - friction, modeledExitNet: null };
  const quotes = quoteBook(later);
  const bid = sideYes ? quotes.yesBid : quotes.noBid;
  if (!Number.isFinite(bid)) return { modeledHoldNet: payout - ask - fee - friction, modeledExitNet: null };
  return {
    modeledHoldNet: payout - ask - fee - friction,
    modeledExitNet: bid - ask - fee - friction,
  };
}

function attachQuotes(decision, book) {
  const quotes = quoteBook(book ?? decision);
  return {
    ...decision,
    yesBid: Number.isFinite(decision?.yesBid) ? decision.yesBid : quotes.yesBid,
    noBid: Number.isFinite(decision?.noBid) ? decision.noBid : quotes.noBid,
    yesAsk: Number.isFinite(decision?.yesAsk) ? decision.yesAsk : quotes.yesAsk,
    noAsk: Number.isFinite(decision?.noAsk) ? decision.noAsk : quotes.noAsk,
    spread: Number.isFinite(decision?.spread) ? decision.spread : quotes.spread,
    marketImplied: Number.isFinite(decision?.marketImplied) ? decision.marketImplied : quotes.marketImplied,
    liquidityContracts: Number.isFinite(decision?.liquidityContracts) ? decision.liquidityContracts : quotes.liquidityContracts,
  };
}

function remainingBucket(remainingMs) {
  if (!Number.isFinite(remainingMs)) return 'UNKNOWN';
  if (remainingMs > 120_000) return '>120s';
  if (remainingMs > 68_000) return '69-120s';
  if (remainingMs >= 52_000) return '60s_window';
  if (remainingMs > 36_000) return '37-51s';
  if (remainingMs >= 24_000) return '30s_window';
  if (remainingMs > 20_000) return '21-23s';
  if (remainingMs >= 10_000) return '15s_window';
  return '<10s';
}

function remainingCoverage(decisionMap) {
  const successful = {};
  const missing = {};
  const missingReasons = {};
  for (const rows of decisionMap.values()) {
    for (const row of rows) {
      const bucket = remainingBucket(row.remainingMs);
      if (!row.missing && Number.isFinite(row.yesProbability)) {
        successful[bucket] = (successful[bucket] ?? 0) + 1;
      } else {
        missing[bucket] = (missing[bucket] ?? 0) + 1;
        const reason = String(row.reason ?? 'MISSING');
        missingReasons[reason] = (missingReasons[reason] ?? 0) + 1;
      }
    }
  }
  return {
    unit: 'DECISION',
    windows: {
      '60s_window': '52-68s remaining, matching the 60s horizon tolerance',
      '30s_window': '24-36s remaining, matching the 30s horizon tolerance',
      '15s_window': '10-20s remaining, matching the 15s horizon tolerance',
    },
    successful,
    missing,
    missingReasons,
  };
}

function funnelFrom(matched, recordedSize) {
  const finalized = matched.length;
  const completeEvidence = matched.filter(row => row.completeBrtiWindow && row.executableBook).length;
  const evaluated = matched.filter(row => Number.isFinite(row.p)).length;
  const positiveGross = matched.filter(row => Number.isFinite(row.modeledBestGross) && row.modeledBestGross > 0).length;
  const positiveFeeAdjusted = matched.filter(row => Number.isFinite(row.modeledBestNet) && row.modeledBestNet > 0).length;
  const uncertainty = matched.filter(row => row.passedUncertainty).length;
  const liquidity = matched.filter(row => row.executableBook && Number(row.liquidityContracts) > 0).length;
  const eligible = matched.filter(row => row.entryEligible).length;
  return {
    window: 'RECORDED_AND_FINALIZED',
    unit: 'MARKET',
    marketsObserved: recordedSize,
    marketsFinalized: finalized,
    marketsWithCompleteRequiredEvidence: completeEvidence,
    marketsSuccessfullyEvaluated: evaluated,
    marketsWithPositiveGrossEdge: positiveGross,
    marketsWithPositiveFeeAdjustedEdge: positiveFeeAdjusted,
    marketsPassingUncertaintyAdjustment: uncertainty,
    marketsPassingLiquidityRequirements: liquidity,
    marketsPassingAllStrategyEligibility: eligible,
    missingEvidenceMarkets: matched.filter(row => !Number.isFinite(row.p)).length,
    economicallyUnfavorableMarkets: matched.filter(row => Number.isFinite(row.p) && !row.entryEligible).length,
    definitions: {
      marketsObserved: 'Distinct tickers recorded since recording began, including derived evidence after raw retention.',
      marketsFinalized: 'Recorded tickers with an authoritative YES or NO settlement.',
      marketsWithCompleteRequiredEvidence: 'Finalized recorded markets with a complete BRTI settlement window and an executable pre-close book.',
      marketsSuccessfullyEvaluated: 'Finalized recorded markets with one stored core probability.',
      marketsWithPositiveGrossEdge: 'Evaluated markets whose score observation had a positive modeled gross edge on YES or NO at the executable ask.',
      marketsWithPositiveFeeAdjustedEdge: 'Evaluated markets whose best modeled gross edge remained positive after estimated fees and frozen friction.',
      marketsPassingUncertaintyAdjustment: 'Evaluated markets whose uncertainty-adjusted lower probability still cleared the executable ask, fee and friction.',
      marketsPassingLiquidityRequirements: 'Finalized recorded markets with positive executable depth before close.',
      marketsPassingAllStrategyEligibility: 'Scored markets whose core decision was entry-eligible.',
      missingEvidenceMarkets: 'Finalized recorded markets without a stored core probability.',
      economicallyUnfavorableMarkets: 'Successfully evaluated markets that did not meet frozen entry eligibility.',
    },
  };
}

/** Join recorded observations to later finalized results. Missing books and BRTI stay missing. */
export function qualify(root, extras = {}) {
  const settlements = new Map();
  const bookHistory = new Map();
  const strikes = new Map();
  const recorded = new Set();
  const decisions = new Map();
  const decisionReasons = {};
  const brti = new Map();
  const coinbase = [];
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
  const derived = loadEvidence(root);
  for (const file of walk(root)) {
    if (file.endsWith('recovered-settlements.json')) continue;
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
        if (!bookHistory.has(record.ticker)) bookHistory.set(record.ticker, []);
        bookHistory.get(record.ticker).push(record);
      }
      if (record.kind === 'BRTI' && !record.missing && Number.isFinite(record.priceUsd) && record.source === 'EXISTING_BRTI_PUBLISHER') {
        brti.set(record.observedMs ?? record.receivedMs, record);
      }
      if (record.kind === 'COINBASE_BTC_USD') coinbase.push(record);
      if (record.kind === 'DECISION' && record.ticker) {
        recorded.add(record.ticker);
        if (!decisions.has(record.ticker)) decisions.set(record.ticker, []);
        decisions.get(record.ticker).push(record);
        const reason = record.missing ? (record.reason ?? 'MISSING') : 'CORE_PROBABILITY';
        decisionReasons[reason] = (decisionReasons[reason] ?? 0) + 1;
      }
    }
  }
  for (const row of derived) {
    recorded.add(row.ticker);
    if ((row.settlement?.result === 'yes' || row.settlement?.result === 'no') && !settlements.has(row.ticker)) {
      settlements.set(row.ticker, {
        ticker: row.ticker, result: row.settlement.result,
        closeTime: Number.isFinite(row.closeMs) ? new Date(row.closeMs).toISOString() : null,
      });
    }
    if (Number.isFinite(row.floorStrike) && !strikes.has(row.ticker)) strikes.set(row.ticker, row.floorStrike);
  }
  const recordedFinalized = [...recorded].filter(ticker => settlements.has(ticker));
  const historicalFinalizedOnly = [...settlements.keys()].filter(ticker => !recorded.has(ticker));
  const derivedByTicker = new Map(derived.map(row => [row.ticker, row]));
  const matched = recordedFinalized.map(ticker => {
    const market = settlements.get(ticker);
    const closeMs = Date.parse(market.closeTime);
    const rawDecisions = decisions.get(ticker) ?? [];
    const rawBooks = bookHistory.get(ticker) ?? [];
    if (!rawDecisions.length && derivedByTicker.has(ticker) && derivedByTicker.get(ticker).settlement) {
      return evidenceFromCompact(derivedByTicker.get(ticker));
    }
    const window = completeWindow([...brti.values()], closeMs);
    const decision = Number.isFinite(closeMs) ? chooseDecision(rawDecisions, closeMs) : null;
    const book = contemporaneousBook(rawBooks, decision, closeMs) ?? latestExecutable(rawBooks, closeMs);
    const executable = latestExecutable(rawBooks, closeMs);
    const quotedDecision = decision ? attachQuotes(decision, book) : null;
    const quotes = quoteBook(book ?? quotedDecision);
    const economics = quotedDecision ? modeledOutcome(quotedDecision, market.result) : { realizedGross: null, realizedNet: null };
    const holdExit = quotedDecision ? modeledHoldExit(quotedDecision, rawBooks, market.result, closeMs) : { modeledHoldNet: null, modeledExitNet: null };
    const quotedDecisions = rawDecisions.map(row => attachQuotes(row, contemporaneousBook(rawBooks, row, closeMs)));
    const horizons = Number.isFinite(closeMs) ? evaluateHorizons(quotedDecisions, closeMs) : {};
    const yesAsk = quotes.yesAsk;
    const modeledBestGross = quotedDecision && Number.isFinite(quotedDecision.yesProbability) && Number.isFinite(yesAsk) && Number.isFinite(quotes.noAsk)
      ? Math.max(quotedDecision.yesProbability - yesAsk, (1 - quotedDecision.yesProbability) - quotes.noAsk)
      : quotedDecision?.modeledBestGross ?? null;
    const fee = quotedDecision && Number.isFinite(quotedDecision.feeMicros) ? quotedDecision.feeMicros / 1_000_000
      : yesAsk != null ? 0.07 * yesAsk * (1 - yesAsk) : 0;
    const modeledBestNet = Number.isFinite(modeledBestGross) ? modeledBestGross - fee - 0.0045 : null;
    const uncertainty = quotedDecision?.uncertainty;
    const passedUncertainty = Boolean(quotedDecision && Number.isFinite(uncertainty) && Number.isFinite(modeledBestGross)
      && ((quotedDecision.yesProbability - uncertainty - yesAsk - fee - 0.0045 > 0)
        || ((1 - quotedDecision.yesProbability) - uncertainty - quotes.noAsk - fee - 0.0045 > 0)));
    const rejectionObservations = countBy(quotedDecisions, classifyEvaluation);
    return {
      market: ticker,
      closeMs,
      floorStrike: strikes.get(ticker) ?? quotedDecision?.floorStrike ?? null,
      outcome: { result: market.result },
      bookObserved: Boolean(book && Number.isFinite(closeMs) && bookTime(book) <= closeMs),
      executableBook: Boolean(executable),
      brtiObserved: window.samples > 0,
      completeBrtiWindow: window.complete,
      brtiWindowSamples: window.samples,
      p: quotedDecision?.yesProbability ?? null,
      uncertainty: quotedDecision?.uncertainty ?? null,
      marketImplied: Number.isFinite(quotedDecision?.marketImplied) ? quotedDecision.marketImplied : quotes.marketImplied,
      remainingMs: quotedDecision?.remainingMs ?? null,
      regime: quotedDecision?.regime ?? null,
      priceMicros: quotedDecision?.yesAskMicros ?? (Number.isFinite(yesAsk) ? Math.round(yesAsk * 1_000_000) : null),
      noAskMicros: quotedDecision?.noAskMicros ?? (Number.isFinite(quotes.noAsk) ? Math.round(quotes.noAsk * 1_000_000) : null),
      yesAskMicros: quotedDecision?.yesAskMicros ?? (Number.isFinite(yesAsk) ? Math.round(yesAsk * 1_000_000) : null),
      yesBid: quotes.yesBid,
      noBid: quotes.noBid,
      yesAsk: quotes.yesAsk,
      noAsk: quotes.noAsk,
      spread: quotes.spread,
      spreadMicros: Number.isFinite(quotes.spread) ? Math.round(quotes.spread * 1_000_000) : null,
      liquidityContracts: quotes.liquidityContracts,
      momentum: quotedDecision?.momentum ?? null,
      normalizedDistance: quotedDecision?.normalizedDistance ?? null,
      meanReversionGap: quotedDecision?.meanReversionGap ?? null,
      observedSamples: quotedDecision?.observedSamples ?? null,
      remainingSamples: quotedDecision?.remainingSamples ?? null,
      candidateModels: quotedDecision?.candidateModels ?? null,
      entryEligible: Boolean(quotedDecision?.entryEligible),
      evaluationReason: quotedDecision ? quotedDecision.reason : (rawDecisions.length ? 'CORE_DECISION_INCOMPLETE' : 'NO_CORE_DECISION'),
      rejectionClass: quotedDecision ? classifyEvaluation(quotedDecision) : primaryConstraint(quotedDecisions),
      primaryConstraint: primaryConstraint(quotedDecisions, quotedDecision),
      rejectionObservations,
      feeMicros: quotedDecision?.feeMicros ?? null,
      grossEdgeMicros: quotedDecision?.grossEdgeMicros ?? null,
      netEdgeMicros: quotedDecision?.netEdgeMicros ?? null,
      modeledBestGross,
      modeledBestNet,
      passedUncertainty,
      realizedGross: economics.realizedGross,
      realizedNet: economics.realizedNet,
      modeledHoldNet: holdExit.modeledHoldNet,
      modeledExitNet: holdExit.modeledExitNet,
      horizons,
      scoreObservedMs: quotedDecision?.observedMs ?? null,
      strategyId: 'strike-quantitative-v4',
      parameterHash: quotedDecision?.parameterHash ?? null,
      implementationHash: quotedDecision?.implementationHash ?? null,
    };
  });
  const scored = matched.filter(row => Number.isFinite(row.p));
  const latestBrti = [...brti.values()].sort((a, b) => (b.observedMs ?? 0) - (a.observedMs ?? 0))[0] ?? null;
  const performance = rollingPerformance(scored, Date.now(), matched);
  const all = performance.windows.all;
  const observationRows = [...decisions.values()].flat();
  const derivedObservationClasses = derived.flatMap(row => Object.entries(row.rejectionObservations ?? {}).flatMap(([label, count]) => Array(count).fill(label)));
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
    coreDecisionMarkets: [...new Set([
      ...[...decisions.keys()].filter(ticker => (decisions.get(ticker) ?? []).some(row => !row.missing)),
      ...derived.filter(row => Number.isFinite(row.score?.p)).map(row => row.ticker),
    ])].length,
    decisionReasons,
    remainingTimeCoverage: remainingCoverage(decisions),
    displayName: 'Warren Buffett — STRIKE V4',
    savedStrategyUnchanged: true,
    legacyWarrenId: 'warren-buffett-delayed-cross-v1',
    complementaryScan: complementaryReport(matched.map(row => latestExecutable(bookHistory.get(row.market) ?? [], row.closeMs))),
    discovery: discoveryReport({
      brti: [...brti.values()],
      coinbase,
      books: [...bookHistory.values()].flat(),
    }),
    candidateRegimes: candidateReport(scored),
    officialSettlementSpec: {
      series: 'KXBTC15M',
      source: 'KALSHI_MARKET_RULES',
      comparison: 'greater_or_equal',
      roundingDigits: 2,
      window: 'simple average of 60 CF BRTI prices before close versus the simple average of 60 CF BRTI prices before open',
      feeType: 'quadratic',
      feeMultiplier: 1,
      makerMultiplier: 0,
      verified: true,
    },
    bottleneckAttribution: bottleneckReport(matched),
    makerTaker: makerTakerReport(scored),
    settlementWindowEconomics: settlementWindowEconomics(scored, performance.horizonReports),
    allocationComparison: allocationReport(scored),
    rejectionAttribution: {
      observations: countBy(observationRows.length ? observationRows : derivedObservationClasses.map(label => ({ rejectionClass: label })), row => row.rejectionClass ?? classifyEvaluation(row)),
      markets: countBy(matched, row => row.primaryConstraint),
      unitObservations: 'DECISION',
      unitMarkets: 'MARKET',
    },
    opportunityFunnel: funnelFrom(matched, recorded.size),
    horizonReports: performance.horizonReports,
    calibration: calibrateMarkets(scored),
    calibrationSampleSize: scored.length,
    marketImpliedComparison: all.marketImpliedBaseline,
    marketImpliedMethod: 'YES_BID_ASK_MIDPOINT',
    executablePriceMethod: 'SIDE_ASK_FROM_OPPOSITE_BID',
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
    holdVersusExit: performance.holdVersusExit,
    evidenceRetention: {
      rawRetentionDays: RAW_RETENTION_DAYS,
      derivedRetentionDays: DERIVED_RETENTION_DAYS,
      derivedMarkets: derived.length,
      rawBrtiInDerivedEvidence: false,
      licensedBooksInDerivedEvidence: false,
      historicalReportsReproducibleFromDerived: true,
    },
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
      derivedMarkets: derived.length,
    }),
    strategyId: 'strike-quantitative-v4',
    strategyVersion: '4.0.0',
    decisionImplementation: 'CORE_EVALUATE',
    note: 'Recorded markets, recovered historical settlements, complete BRTI windows and scored probabilities are separate populations. Adjacent quarter-hour contracts are not independent trials. Repeated observations of one contract are not independent outcomes. Midpoint market-implied probability is not an executable acquisition price.',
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
  const diagnostics = {
    ...(aggregate.diagnostics ?? {}),
    alerts: extras.alerts ?? aggregate.diagnostics?.alerts ?? [],
  };
  return {
    ...aggregate,
    diagnostics,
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
