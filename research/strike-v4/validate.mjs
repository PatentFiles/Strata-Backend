import { checkOutcome, isDigest, isTicker, isTime, sha256 } from './outcomes.mjs';
import { centicontracts, executionAmounts, integer, micros, quoteTicks } from './cash.mjs';
import { calibrationHistory, summarize } from './metrics.mjs';

const identity = ['strategyId', 'version', 'parameterHash', 'implementationHash'];
const lanes = ['MODELED', 'ACTUAL'];
const amount = x => Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER;
const positive = x => amount(x) && x > 0;
const tag = x => typeof x === 'string' && /^[A-Za-z0-9_.:+/-]{1,120}$/.test(x);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function fields(row, allowed, label) {
  check(row && typeof row === 'object' && !Array.isArray(row) &&
    Object.keys(row).every(key => allowed.includes(key)), `invalid ${label} fields`);
}

// Digest JSON records independent of object key order; array order is significant.
export function recordHash(record) {
  return sha256(JSON.stringify(record, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))
      : value));
}

function unique(rows, label) {
  check(Array.isArray(rows), `missing ${label} array`);
  const map = new Map();
  for (const row of rows) {
    check(isTicker(row?.ticker) && !map.has(row.ticker), `invalid or duplicate ${label} ticker`);
    map.set(row.ticker, row);
  }
  return map;
}

function checkPlan(p) {
  fields(p, [...identity, 'markets', 'warmupMarkets', 'testMarkets', 'purgeMs', 'bankrollCents',
    'registeredMs', 'datasetKind'], 'plan');
  check(p.strategyId === 'strike-quantitative-v4' && p.version === '4.0.0' &&
    isDigest(p.parameterHash) && isDigest(p.implementationHash), 'invalid strategy identity');
  check(p.datasetKind === undefined || ['RECORDED', 'SYNTHETIC'].includes(p.datasetKind), 'invalid datasetKind');
  check(Number.isSafeInteger(p.warmupMarkets) && p.warmupMarkets >= 1 &&
    Number.isSafeInteger(p.testMarkets) && p.testMarkets > 0 &&
    Number.isSafeInteger(p.purgeMs) && p.purgeMs >= 0 && positive(p.bankrollCents), 'invalid split or bankroll');
  micros(p.bankrollCents);
  const markets = unique(p.markets, 'plan');
  check(markets.size > 0, 'empty plan');
  let previous = 0;
  for (const m of markets.values()) {
    fields(m, ['ticker', 'closeMs', 'decisionMs'], 'market');
    check(isTime(m.decisionMs) && isTime(m.closeMs) && m.decisionMs > previous &&
      m.decisionMs < m.closeMs && m.closeMs - m.decisionMs <= 900_000, 'invalid decision schedule');
    previous = m.decisionMs;
  }
  check(p.registeredMs === undefined || (isTime(p.registeredMs) &&
    p.registeredMs < p.markets[0].decisionMs), 'late registration');
  return markets;
}

function checkObservation(o, plan, market) {
  const entry = o.action !== 'ABSTAIN';
  fields(o, [...identity, 'ticker', 'decisionMs', 'regime', 'reason', 'pYes', 'action', 'sources',
    ...(entry ? ['quantity', 'entryCents', 'expectedNetCents'] : [])], 'observation');
  check(market && o.decisionMs === market.decisionMs, 'unscheduled observation');
  check(identity.every(k => o[k] === plan[k]), 'mismatched strategy identity');
  check(['ABSTAIN', 'YES', 'NO'].includes(o.action) && tag(o.reason) && tag(o.regime), 'invalid decision');
  check((!entry && o.pYes === null) || (Number.isFinite(o.pYes) && o.pYes >= 0 && o.pYes <= 1),
    'invalid pYes');
  if (entry) {
    check(positive(o.entryCents) && o.entryCents < 100 && positive(o.quantity) && amount(o.quantity * 100) &&
      (o.expectedNetCents === null || amount(o.expectedNetCents)), 'invalid entry terms');
    quoteTicks(o.entryCents);
    integer(centicontracts(o.quantity) * 10_000n);
  }
  check(Array.isArray(o.sources) && o.sources.length, 'missing decision sources');
  for (const s of o.sources) {
    fields(s, ['kind', 'sha256', 'observedMs', 'receivedMs'], 'source');
    check(tag(s.kind) && isDigest(s.sha256) && isTime(s.observedMs) && isTime(s.receivedMs) &&
      s.observedMs <= s.receivedMs && s.receivedMs <= o.decisionMs, 'invalid or future decision source');
  }
}

function checkExecution(e, o, market, outcome) {
  const early = e.exit === 'EARLY';
  fields(e, ['ticker', 'kind', 'decisionHash', 'sha256', 'receivedMs', 'entryMs', 'filled',
    'fillCents', 'feesCents', 'exit', ...(e.exit === 'NO_FILL' ? [] : ['entryCostMicros']),
    ...(early ? ['exitMs', 'exitCents', 'exitReason', 'exitProceedsMicros'] : [])], 'execution');
  check(o && o.action !== 'ABSTAIN' && e.decisionHash === recordHash(o) &&
    isDigest(e.sha256) && lanes.includes(e.kind), 'unbound execution');
  check(isTime(e.entryMs) && o.decisionMs <= e.entryMs && e.entryMs < market.closeMs &&
    isTime(e.receivedMs) && e.entryMs <= e.receivedMs, 'invalid execution time');
  check(amount(e.feesCents) && e.feesCents >= 0, 'missing or invalid fees');
  if (e.exit === 'NO_FILL') {
    check(e.filled === 0 && e.fillCents === null && e.feesCents === 0, 'invalid no-fill evidence');
    return;
  }
  check(positive(e.filled) && e.filled <= o.quantity, 'invalid fill evidence');
  executionAmounts(e, o);
  if (early) {
    check(isTime(e.exitMs) && e.entryMs <= e.exitMs && e.exitMs < market.closeMs &&
      e.exitMs <= e.receivedMs && tag(e.exitReason), 'invalid early exit');
  } else {
    check(e.exit === 'SETTLEMENT' && e.receivedMs >= (outcome?.settledMs ?? market.closeMs),
      'invalid settlement evidence');
  }
}

function walkForward(rows, plan) {
  // A historical download today cannot become a training label yesterday.
  const labels = rows.filter(r => r.observation && r.outcome)
    .sort((a, b) => a.outcome.receivedMs - b.outcome.receivedMs);
  const history = calibrationHistory();
  const folds = [];
  let eligible = 0;
  for (let i = plan.warmupMarkets; i < rows.length; i += plan.testMarkets) {
    const block = rows.slice(i, i + plan.testMarkets);
    const cutoffMs = rows[i].decisionMs - plan.purgeMs;
    // Receipt is after close, hence eligible labels necessarily precede this block.
    while (eligible < labels.length && labels[eligible].outcome.receivedMs < cutoffMs) {
      history.add(labels[eligible++]);
    }
    const fold = folds.length + 1;
    for (const row of block) {
      row.fold = fold;
      row.baselinePYes = history.predict(row.observation?.pYes);
    }
    folds.push({
      fold, cutoffMs, trainingMarkets: eligible, unavailableOrPurged: i - eligible,
      calibrationTraining: history.snapshot(),
      testTickers: block.map(r => r.ticker), ...summarize(block, plan.bankrollCents, false),
    });
  }
  return folds;
}

export function validateStudy({ plan, observations, outcomes = [], executions = [] }) {
  const markets = checkPlan(plan);
  const decisions = unique(observations, 'observation');
  for (const o of decisions.values()) checkObservation(o, plan, markets.get(o.ticker));
  const labels = unique(outcomes, 'outcome');
  let unmatchedOutcomes = 0;
  for (const row of labels.values()) {
    fields(row, ['ticker', 'status', 'result', 'closeMs', 'settledMs', 'receivedMs', 'sha256', 'url'], 'outcome');
    checkOutcome(row);
    const market = markets.get(row.ticker);
    if (!market) unmatchedOutcomes++;
    else check(market.closeMs === row.closeMs, 'outcome close mismatch');
  }
  const rows = plan.markets.map(m => ({
    ...m, fold: null, observation: decisions.get(m.ticker) ?? null, outcome: labels.get(m.ticker) ?? null,
    MODELED: null, ACTUAL: null,
  }));
  const outcomeDigests = new Set(outcomes.map(o => o.sha256));
  for (const o of observations) {
    check(!o.sources.some(s => outcomeDigests.has(s.sha256)), 'outcome used as decision source');
  }
  const byTicker = new Map(rows.map(r => [r.ticker, r]));
  check(Array.isArray(executions), 'invalid executions');
  const executionDigests = new Set();
  for (const e of executions) {
    const row = byTicker.get(e?.ticker);
    check(row, 'unscheduled execution');
    checkExecution(e, row.observation, row, row.outcome);
    check(e.kind !== 'ACTUAL' || plan.datasetKind === 'RECORDED', 'actual execution requires recorded study');
    check(!row[e.kind] && !executionDigests.has(e.sha256) && !outcomeDigests.has(e.sha256) &&
      !row.observation.sources.some(s => s.sha256 === e.sha256), 'duplicate or reused execution evidence');
    executionDigests.add(e.sha256);
    row[e.kind] = e;
  }
  const folds = walkForward(rows, plan);
  const test = rows.filter(r => r.fold !== null);
  return {
    ...Object.fromEntries(identity.map(k => [k, plan[k]])),
    researchOnly: true, promotionAuthority: false, executionAuthority: false, provenanceVerified: false,
    datasetKind: plan.datasetKind ?? 'UNVERIFIED', declaredRegistrationMs: plan.registeredMs ?? null,
    planHash: recordHash(plan), observationsHash: recordHash(observations),
    outcomesHash: recordHash(outcomes), executionsHash: recordHash(executions),
    scheduledMarkets: rows.length, unmatchedOutcomes, warmupMarkets: rows.length - test.length,
    fixedModelNoRefit: true, folds, test: summarize(test, plan.bankrollCents, true), rows,
  };
}
