import { centicontracts, cents, executionAmounts, integer, micros } from './cash.mjs';

const total = (rows, fn) => rows.reduce((sum, r) => sum + fn(r), 0);
const sumUnits = (rows, fn) => rows.reduce((sum, r) => sum + fn(r), 0n);
const meanNet = rows => rows.length ? cents(sumUnits(rows, r => r.net)) / rows.length : null;
const mean = (rows, fn) => rows.length ? total(rows, fn) / rows.length : null;
const ratio = (x, n) => n ? x / n : null;
const isEntry = r => r.observation && r.observation.action !== 'ABSTAIN';
const yes = r => Number(r.outcome.result === 'yes');
const brier = r => (r.observation.pYes - yes(r)) ** 2;
const logLoss = (p, y) => -Math.log(Math.max(1e-15, y ? p : 1 - p));
const decile = p => Math.min(9, Math.floor(p * 10));

// Caller advances this accumulator only at a fold boundary with purged labels.
export function calibrationHistory() {
  const priorWeight = 20;
  const bins = Array.from({ length: 10 }, () => ({ n: 0, yesCount: 0 }));
  return {
    add(row) {
      const p = row.observation.pYes;
      if (p === null) return;
      const bin = bins[decile(p)];
      bin.n++;
      bin.yesCount += yes(row);
    },
    predict(p) {
      if (!Number.isFinite(p)) return null;
      const { n, yesCount } = bins[decile(p)];
      return n ? (yesCount + priorWeight * p) / (n + priorWeight) : null;
    },
    snapshot() {
      return {
        priorWeight, bins: bins.map(({ n, yesCount }, i) => ({
          lower: i / 10, upper: (i + 1) / 10, n, yesCount,
          observedYesRate: ratio(yesCount, n), historyWeight: n / (n + priorWeight),
        })),
      };
    },
  };
}

function calibrationComparison(scored) {
  const paired = scored.filter(r => r.baselinePYes != null);
  const scores = prediction => ({
    brier: mean(paired, r => (prediction(r) - yes(r)) ** 2),
    logLoss: mean(paired, r => logLoss(prediction(r), yes(r))),
  });
  const raw = scores(r => r.observation.pYes);
  const baseline = scores(r => r.baselinePYes);
  return {
    adopted: false, n: paired.length, unsupported: scored.length - paired.length, raw, baseline,
    baselineMinusRaw: {
      brier: paired.length ? baseline.brier - raw.brier : null,
      logLoss: paired.length ? baseline.logLoss - raw.logLoss : null,
    },
  };
}

function indexSampler(seed) {
  return length => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * length);
  };
}

// Each input unit is one distinct market, never an individual fill or tick.
function interval(rows, value, cash = false) {
  if (rows.length < 2) return null;
  const values = rows.map(value);
  const sample = indexSampler(400);
  const means = [];
  for (let i = 0; i < 2000; i++) {
    let sum = cash ? 0n : 0;
    for (let j = 0; j < values.length; j++) {
      sum += values[sample(values.length)];
    }
    means.push(Number(sum) / (cash ? 10_000 : 1) / values.length);
  }
  means.sort((a, b) => a - b);
  return [means[49], means[1949]];
}

function forecasts(rows, detailed) {
  const scored = rows.filter(r => r.outcome && Number.isFinite(r.observation?.pYes));
  const result = {
    n: scored.length, brier: mean(scored, brier),
    logLoss: mean(scored, r => logLoss(r.observation.pYes, yes(r))),
    meanPYes: mean(scored, r => r.observation.pYes), observedYesRate: mean(scored, yes),
    historicalCalibration: calibrationComparison(scored),
  };
  if (detailed) {
    result.brierCI95 = interval(scored, brier);
    result.calibration = Array.from({ length: 10 }, (_, i) => {
      const bin = scored.filter(r => decile(r.observation.pYes) === i);
      return { lower: i / 10, upper: (i + 1) / 10, n: bin.length,
        meanPYes: mean(bin, r => r.observation.pYes), observedYesRate: mean(bin, yes) };
    });
    result.ece = scored.length ? result.calibration.reduce((sum, bin) =>
      sum + (bin.n ? bin.n / scored.length * Math.abs((bin.meanPYes ?? 0) - (bin.observedYesRate ?? 0)) : 0), 0) : null;
  }
  return result;
}

function financialRow(r, lane) {
  const e = r[lane];
  const o = r.observation;
  const { cost, sale, fees, slippage, payout } = executionAmounts(e, o);
  const gross = (sale ?? (r.outcome.result.toUpperCase() === o.action ? payout : 0n)) - cost;
  return {
    realizedMs: e.exit === 'SETTLEMENT' ? r.outcome.settledMs : (e.exitMs ?? e.entryMs),
    expected: o.expectedNetCents, gross, net: gross - fees,
    fees, stakeAndFees: cost + fees, slippage, filled: e.filled,
  };
}

function risk(known, bankrollCents) {
  let equity = micros(bankrollCents);
  let peak = equity;
  let drawdown = 0n;
  let worstCase = equity;
  let lossesToRuin = null;
  let fills = 0;
  let gains = 0n;
  let losses = 0n;
  for (const k of [...known].sort((a, b) => a.realizedMs - b.realizedMs)) {
    equity += k.net;
    if (equity > peak) peak = equity;
    if (peak - equity > drawdown) drawdown = peak - equity;
    if (k.net > 0n) gains += k.net;
    else losses -= k.net;
    if (k.filled > 0) fills++;
    worstCase -= k.stakeAndFees;
    if (worstCase <= 0n && lossesToRuin === null) lossesToRuin = fills;
  }
  return {
    bankrollCents, bankrollMicros: integer(micros(bankrollCents)),
    maxDrawdownMicros: integer(drawdown), maxDrawdownCents: cents(drawdown),
    grossGainsMicros: integer(gains), grossLossesMicros: integer(losses),
    grossGainsCents: cents(gains), grossLossesCents: cents(losses),
    profitFactor: ratio(integer(gains), integer(losses)),
    allFillsLose: { endingMicros: integer(worstCase), endingCents: cents(worstCase), lossesToRuin },
  };
}

function cashTotals(known) {
  const amounts = {};
  for (const [name, key] of [['fees', 'fees'], ['entrySlippage', 'slippage'], ['gross', 'gross'], ['net', 'net']]) {
    const value = sumUnits(known, k => k[key]);
    amounts[`${name}Micros`] = known.length ? integer(value) : null;
    amounts[`${name}Cents`] = known.length ? cents(value) : null;
  }
  return amounts;
}

// Preserve the 15-minute market clock, including observed abstentions. Never
// compress missing observations, settlements or executions into a return series.
function depletionStress(rows, lane, known, fills, bankroll) {
  const spec = { horizonMarkets: 96, blockMarkets: 8, minFills: 30, paths: 2000, seed: 401 };
  const skip = reason => ({ ...spec, score: null, depletedPaths: null, reason });
  if (rows.length < spec.horizonMarkets) return skip('INSUFFICIENT_MARKETS');
  const returns = [];
  let attempt = 0;
  for (const [i, row] of rows.entries()) {
    if (i && row.closeMs - rows[i - 1].closeMs !== 900_000) return skip('NONCONTIGUOUS_MARKETS');
    if (!row.observation || !row.outcome || (isEntry(row) && !row[lane])) return skip('INCOMPLETE_EVIDENCE');
    const trade = isEntry(row) ? known[attempt++] : null;
    if (trade && rows[i + 1] && trade.realizedMs > rows[i + 1].decisionMs) return skip('OVERLAPPING_EXPOSURE');
    returns.push(trade?.net ?? 0n);
  }
  if (fills < spec.minFills) return skip('INSUFFICIENT_FILLS');
  const sample = indexSampler(spec.seed);
  const initial = micros(bankroll);
  let depletedPaths = 0;
  for (let path = 0; path < spec.paths; path++) {
    let equity = initial;
    for (let t = 0; t < spec.horizonMarkets; t += spec.blockMarkets) {
      const start = sample(returns.length - spec.blockMarkets + 1);
      for (let j = 0; j < spec.blockMarkets; j++) {
        equity += returns[start + j];
        if (equity <= 0n) break;
      }
      if (equity <= 0n) {
        depletedPaths++;
        break;
      }
    }
  }
  return { ...spec, score: depletedPaths / spec.paths, depletedPaths, reason: null };
}

function financials(rows, lane, bankroll, detailed) {
  const entries = rows.filter(isEntry);
  const evidence = entries.filter(r => r[lane]);
  const filled = evidence.filter(r => r[lane].filled > 0);
  const known = evidence.filter(r => r.outcome).map(r => financialRow(r, lane));
  const matched = known.filter(k => k.expected !== null);
  const result = {
    executionRecords: evidence.length, missingExecution: entries.length - evidence.length,
    missingOutcomeWithExecution: evidence.length - known.length,
    noFills: evidence.length - filled.length, fills: filled.length,
    partialFills: filled.filter(r => r[lane].filled < r.observation.quantity).length,
    fillRate: ratio(filled.length, evidence.length),
    quantityFillRate: ratio(integer(sumUnits(evidence, r => centicontracts(r[lane].filled))),
      integer(sumUnits(evidence, r => centicontracts(r.observation.quantity)))),
    scoredAttempts: known.length, ...cashTotals(known),
    netExpectancyCents: meanNet(known),
    netPerFilledMarketCents: meanNet(known.filter(k => k.filled > 0)),
    expectedVsRealized: {
      n: matched.length, meanExpectedCents: mean(matched, k => k.expected),
      meanRealizedCents: meanNet(matched), meanErrorCents: matched.length
        ? (cents(sumUnits(matched, k => k.net)) - total(matched, k => k.expected)) / matched.length : null,
    },
  };
  if (detailed) {
    result.netExpectancyCI95Cents = interval(known, k => k.net, true);
    result.risk = known.length ? risk(known, bankroll) : null;
    result.depletionStress = depletionStress(rows, lane, known, filled.length, bankroll);
  }
  return result;
}

function group(rows, key, lane) {
  const buckets = new Map();
  for (const r of rows) {
    const label = key(r);
    if (!buckets.has(label)) buckets.set(label, []);
    buckets.get(label).push(r);
  }
  return Object.fromEntries([...buckets].map(([label, subset]) => [
    label, lane
      ? { markets: subset.length, ...financials(subset, lane, null, false) }
      : summarize(subset, null, false),
  ]));
}

export function summarize(rows, bankroll, detailed) {
  const observed = rows.filter(r => r.observation);
  const entries = observed.filter(isEntry);
  const expected = entries.filter(r => r.observation.expectedNetCents !== null);
  const result = {
    markets: rows.length, missingObservation: rows.length - observed.length,
    missingOutcome: rows.filter(r => !r.outcome).length,
    abstentions: observed.length - entries.length, entries: entries.length,
    missingForecast: observed.filter(r => r.observation.pYes === null).length,
    expectedNetCents: { n: expected.length, mean: mean(expected, r => r.observation.expectedNetCents) },
    forecasts: forecasts(rows, detailed),
    MODELED: financials(rows, 'MODELED', bankroll, detailed),
    ACTUAL: financials(rows, 'ACTUAL', bankroll, detailed),
  };
  if (detailed) {
    result.groups = {
      regime: group(observed, r => r.observation.regime),
      direction: group(observed, r => r.observation.action),
      timeOfDayUTC: group(observed, r => new Date(r.decisionMs).toISOString().slice(11, 13)),
      entryCents: group(observed, r => isEntry(r) ? `${Math.floor(r.observation.entryCents / 10) * 10}+` : 'ABSTAIN'),
      timeLeft: group(observed, r => {
        const ms = r.closeMs - r.decisionMs;
        return ms <= 30_000 ? '<=30s' : ms <= 60_000 ? '30-60s' : ms <= 300_000 ? '60-300s' : '>300s';
      }),
    };
    for (const lane of ['MODELED', 'ACTUAL']) {
      result[lane].byExit = group(entries, r => r[lane]?.exitReason
        ? `EARLY:${r[lane].exitReason}` : r[lane]?.exit ?? 'MISSING', lane);
    }
  }
  return result;
}
