const clip = p => Math.min(1 - 1e-6, Math.max(1e-6, p));
const yes = row => Number(row.outcome.result === 'yes');
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function wilson(successes, n) {
  if (!n) return null;
  const z = 1.96, p = successes / n;
  const center = (p + z * z / (2 * n)) / (1 + z * z / n);
  const margin = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / (1 + z * z / n);
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

function meanInterval(values) {
  if (values.length < 2) return null;
  const m = mean(values);
  const variance = values.reduce((sum, value) => sum + (value - m) ** 2, 0) / (values.length - 1);
  const margin = 1.96 * Math.sqrt(variance / values.length);
  return [m - margin, m + margin];
}

function scores(rows) {
  if (!rows.length) return { markets: 0, brier: null, logLoss: null, meanProbability: null, observedYesRate: null };
  return {
    markets: rows.length,
    brier: mean(rows.map(row => (row.p - yes(row)) ** 2)),
    logLoss: mean(rows.map(row => {
      const p = clip(row.p);
      return -(yes(row) ? Math.log(p) : Math.log(1 - p));
    })),
    meanProbability: mean(rows.map(row => row.p)),
    observedYesRate: mean(rows.map(yes)),
    yesRateInterval95: wilson(rows.filter(row => row.outcome.result === 'yes').length, rows.length),
  };
}

function marketBaseline(rows) {
  const paired = rows.filter(row => Number.isFinite(row.marketImplied));
  if (!paired.length) return null;
  return {
    markets: paired.length,
    modelBrier: mean(paired.map(row => (row.p - yes(row)) ** 2)),
    marketBrier: mean(paired.map(row => (row.marketImplied - yes(row)) ** 2)),
    modelLogLoss: mean(paired.map(row => {
      const p = clip(row.p); return -(yes(row) ? Math.log(p) : Math.log(1 - p));
    })),
    marketLogLoss: mean(paired.map(row => {
      const p = clip(row.marketImplied); return -(yes(row) ? Math.log(p) : Math.log(1 - p));
    })),
  };
}

function economics(rows) {
  const entered = rows.filter(row => row.entryEligible && Number.isFinite(row.realizedGross) && Number.isFinite(row.realizedNet));
  const costs = entered.map(row => row.realizedGross - row.realizedNet);
  return {
    eligibleMarkets: rows.length,
    opportunityMarkets: entered.length,
    opportunityFrequency: rows.length ? entered.length / rows.length : null,
    grossModeledExpectancy: mean(entered.map(row => row.realizedGross)),
    feeAdjustedModeledExpectancy: mean(entered.map(row => row.realizedNet)),
    estimatedTransactionCosts: mean(costs),
    feeAdjustedInterval95: meanInterval(entered.map(row => row.realizedNet)),
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
  };
}

function slice(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const label = key(row);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return Object.fromEntries([...groups].map(([label, subset]) => [label, {
    ...scores(subset),
    ...economics(subset),
  }]));
}

function windowReport(rows) {
  return {
    unit: 'MARKET',
    serialDependence: 'ADJACENT_BTC_MARKETS_NOT_INDEPENDENT',
    observationIndependence: 'ONE_DECISION_PER_CONTRACT',
    eligibleMarkets: rows.length,
    calibration: scores(rows),
    marketImpliedBaseline: marketBaseline(rows),
    economics: economics(rows),
    byPriceRange: slice(rows, row => row.yesAskMicros == null ? 'UNKNOWN' : row.yesAskMicros < 350_000 ? '<35c' : row.yesAskMicros < 650_000 ? '35-65c' : '>=65c'),
    byTimeRemaining: slice(rows, row => row.remainingMs == null ? 'UNKNOWN' : row.remainingMs <= 60_000 ? '<=60s' : row.remainingMs <= 300_000 ? '61-300s' : '>300s'),
    byVolatility: slice(rows, row => row.regime ?? 'UNKNOWN'),
    profitabilityEstablished: false,
  };
}

function conditions(rows) {
  return {
    earlyVsLate: slice(rows, row => row.remainingMs == null ? 'UNKNOWN' : row.remainingMs > 300_000 ? 'EARLY' : 'LATE'),
    volatility: slice(rows, row => row.regime ?? 'UNKNOWN'),
    directional: slice(rows, row => !Number.isFinite(row.momentum) ? 'UNKNOWN' : Math.abs(row.momentum) >= 1 ? 'STRONG' : 'WEAK'),
    strikeDistance: slice(rows, row => !Number.isFinite(row.normalizedDistance) ? 'UNKNOWN' : Math.abs(row.normalizedDistance) < 0.5 ? 'NEAR' : 'FAR'),
    priceRange: slice(rows, row => row.yesAskMicros == null ? 'UNKNOWN' : row.yesAskMicros < 350_000 ? '<35c' : row.yesAskMicros < 650_000 ? '35-65c' : '>=65c'),
    spread: slice(rows, row => row.spreadMicros == null ? 'UNKNOWN' : row.spreadMicros <= 20_000 ? 'NARROW' : 'WIDE'),
    liquidity: slice(rows, row => row.liquidityContracts == null ? 'UNKNOWN' : row.liquidityContracts >= 50 ? 'HIGH' : 'LOW'),
    settlementWindow: slice(rows, row => row.completeBrtiWindow == null ? 'UNKNOWN' : row.completeBrtiWindow ? 'COMPLETE' : 'INCOMPLETE'),
    holdVersusExit: holdVersusExit(rows),
  };
}

function holdVersusExit(rows) {
  const paired = rows.filter(row => Number.isFinite(row.modeledHoldNet) && Number.isFinite(row.modeledExitNet));
  if (!paired.length) return { status: 'UNAVAILABLE_NO_MODELED_POSITIONS', class: 'MODELED_NOT_EXCHANGE_CONFIRMED' };
  return {
    status: 'MODELED_ISOLATED',
    markets: paired.length,
    meanHoldNet: mean(paired.map(row => row.modeledHoldNet)),
    meanExitNet: mean(paired.map(row => row.modeledExitNet)),
    holdMinusExit: mean(paired.map(row => row.modeledHoldNet - row.modeledExitNet)),
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
  };
}

export function scoreHorizons(rows) {
  const ids = ['15m', '10m', '5m', '3m', '2m', '60s', '30s', '15s'];
  return Object.fromEntries(ids.map(id => {
    const scored = [];
    let missing = 0;
    for (const row of rows) {
      const horizon = row.horizons?.[id];
      if (!horizon || horizon.status !== 'SCORED' || !Number.isFinite(horizon.p) || !row.outcome) {
        missing++;
        continue;
      }
      scored.push({
        p: horizon.p,
        marketImplied: Number.isFinite(horizon.marketImplied) ? horizon.marketImplied : null,
        outcome: row.outcome,
      });
    }
    return [id, {
      unit: 'MARKET',
      serialDependence: 'ADJACENT_BTC_MARKETS_NOT_INDEPENDENT',
      observationIndependence: 'ONE_HORIZON_DECISION_PER_CONTRACT',
      scoredMarkets: scored.length,
      missingMarkets: missing,
      calibration: scores(scored),
      marketImpliedBaseline: marketBaseline(scored),
      profitabilityEstablished: false,
    }];
  }));
}

/** One settled contract is one outcome. Rolling windows use close time. */
export function rollingPerformance(rows, nowMs = Date.now(), finalized = rows) {
  const markets = [...rows].filter(row => Number.isFinite(row.p) && row.outcome && Number.isFinite(row.closeMs))
    .sort((a, b) => a.closeMs - b.closeMs);
  const windows = {
    last24h: markets.filter(row => nowMs - row.closeMs <= 86_400_000),
    last7d: markets.filter(row => nowMs - row.closeMs <= 7 * 86_400_000),
    last14d: markets.filter(row => nowMs - row.closeMs <= 14 * 86_400_000),
    last30d: markets.filter(row => nowMs - row.closeMs <= 30 * 86_400_000),
    all: markets,
  };
  const holdoutStart = Math.floor(markets.length * 0.6);
  const holdout = markets.slice(holdoutStart);
  const conditionCount = 8;
  return {
    windows: Object.fromEntries(Object.entries(windows).map(([name, subset]) => [name, windowReport(subset)])),
    horizonReports: scoreHorizons([...finalized].filter(row => row.outcome && Number.isFinite(row.closeMs))),
    holdVersusExit: holdVersusExit(markets),
    outOfSample: {
      method: 'CHRONOLOGICAL_LAST_40_PERCENT',
      trainMarkets: holdoutStart,
      holdoutMarkets: holdout.length,
      adopted: false,
      promoted: false,
      baseline: 'FROZEN_STRIKE_V4',
      multipleComparisons: {
        slices: conditionCount,
        correction: 'BONFERRONI_DESCRIPTIVE',
        familyAlpha: 0.05,
        sliceAlpha: 0.05 / conditionCount,
        note: 'Holdout slices are descriptive. Favorable subsets are not independently validated and are not promoted.',
      },
      conditions: conditions(holdout),
      calibration: scores(holdout),
      economics: economics(holdout),
    },
    exchangeConfirmedTrading: { fills: 0, realizedNet: null, class: 'UNAVAILABLE' },
    profitabilityEstablished: false,
  };
}
