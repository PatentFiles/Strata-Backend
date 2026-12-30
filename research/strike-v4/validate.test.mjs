import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordHash, validateStudy } from './validate.mjs';
import { collectOutcomes } from './outcomes.mjs';

// Every record in this file is synthetic. All GETs are stubbed.
const url = 'https://external-api-read.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=settled&limit=';
const start = 1_700_000_000_000;
const identity = {
  strategyId: 'strike-quantitative-v4', version: '4.0.0',
  parameterHash: 'a'.repeat(64), implementationHash: 'b'.repeat(64),
};

function fixture() {
  const markets = Array.from({ length: 6 }, (_, i) => {
    const closeMs = start + i * 900_000;
    return { ticker: `KXBTC15M-TEST-${i}`, decisionMs: closeMs - (i + 1) * 20_000, closeMs };
  });
  const plan = {
    ...identity, markets, warmupMarkets: 1, testMarkets: 2, purgeMs: 500,
    bankrollCents: 100, datasetKind: 'SYNTHETIC', registeredMs: start - 900_000,
  };
  const observations = markets.map(({ ticker, decisionMs }, i) => ({
    ...identity, ticker, decisionMs, action: ['YES', 'YES', 'NO', 'YES', 'ABSTAIN', 'ABSTAIN'][i],
    reason: 'TEST', regime: i < 3 ? 'FAST' : 'SLOW', pYes: [0, 0.75, 0.25, 0.5, 1, null][i],
    sources: [{ kind: 'fixture', observedMs: decisionMs - 10, receivedMs: decisionMs, sha256: recordHash(i) }],
    ...(i < 4 ? { entryCents: 45, quantity: 2, expectedNetCents: 5 } : {}),
  }));
  const outcomes = markets.map(({ ticker, closeMs }, i) => ({
    ticker, closeMs, settledMs: closeMs + 1000, receivedMs: closeMs + 2000,
    result: i === 3 ? 'no' : 'yes', status: 'finalized', sha256: 'd'.repeat(64), url: url + 6,
  }));
  const executions = [1, 2, 3].map(i => ({
    ticker: markets[i].ticker, kind: 'MODELED', decisionHash: recordHash(observations[i]),
    sha256: recordHash(`fixture-${i}`), receivedMs: outcomes[i].receivedMs,
    entryMs: markets[i].decisionMs + 200, filled: 2, fillCents: 46, feesCents: 2, exit: 'SETTLEMENT',
    ...(i === 2 ? { filled: 1 } : {}),
    ...(i === 3 ? { filled: 0, fillCents: null, feesCents: 0, exit: 'NO_FILL' } : {}),
  }));
  return { plan, observations, outcomes, executions };
}

test('one market per scheduled observation, warmup excluded, forecasts include abstentions', () => {
  const f = fixture();
  const report = validateStudy(f);
  const t = report.test;
  assert.equal(report.promotionAuthority, false);
  assert.equal(report.executionAuthority, false);
  assert.equal(report.provenanceVerified, false);
  assert.equal(report.planHash, recordHash(f.plan));
  assert.equal(t.markets, 5);
  assert.equal(t.abstentions, 2);
  assert.equal(t.missingForecast, 1);
  assert.equal(t.forecasts.n, 4);
  assert.equal(t.forecasts.brier, (0.25 ** 2 + 0.75 ** 2 + 0.5 ** 2) / 4);
  assert.equal(t.forecasts.logLoss, (-Math.log(0.75) - Math.log(0.25) - Math.log(0.5)) / 4);
  assert.equal(t.forecasts.calibration[9].observedYesRate, 1);
  assert.equal(t.groups.regime.FAST.markets, 2);
  assert.equal(t.groups.direction.ABSTAIN.forecasts.n, 1);
  assert.equal(t.groups.entryCents['40+'].markets, 3);
  assert.equal(t.groups.timeLeft['30-60s'].markets, 2);
  assert.ok(Object.keys(t.groups.timeOfDayUTC).length);
  assert.deepEqual(report.rows.map(r => r.fold), [null, 1, 1, 2, 2, 3]);
  assert.deepEqual(report.folds.map(r => r.trainingMarkets), [1, 3, 5]);
  assert.deepEqual(t, validateStudy({ ...f, observations: f.observations.toReversed() }).test);
});

test('late receipt or equality at purge boundary precludes training, not evaluation', () => {
  const f = fixture();
  f.outcomes[0].receivedMs = f.plan.markets[1].decisionMs - f.plan.purgeMs;
  f.outcomes[1].receivedMs = start + 9_000_000;
  const result = validateStudy(f);
  assert.deepEqual(result.folds.map(r => r.trainingMarkets), [0, 2, 4]);
  assert.deepEqual(result.folds.map(r => r.unavailableOrPurged), [1, 1, 1]);
  assert.equal(result.test.forecasts.n, 4);
});

test('partial, lost NO, won YES and explicit nonfill: after-cost expectancy and downside', () => {
  const t = validateStudy(fixture()).test;
  const m = t.MODELED;
  assert.equal(m.fills, 2);
  assert.equal(m.noFills, 1);
  assert.equal(m.partialFills, 1);
  assert.equal(m.fillRate, 2 / 3);
  assert.equal(m.quantityFillRate, 0.5);
  assert.equal(m.entrySlippageCents, 3);
  assert.equal(m.feesCents, 4);
  assert.equal(m.netCents, 106 - 48);
  assert.equal(m.netExpectancyCents, 58 / 3);
  assert.equal(m.netPerFilledMarketCents, 29);
  assert.equal(m.expectedVsRealized.meanErrorCents, 43 / 3);
  assert.equal(m.risk.maxDrawdownCents, 48);
  assert.equal(m.risk.profitFactor, 106 / 48);
  assert.deepEqual(m.risk.allFillsLose, { endingMicros: -420000, endingCents: -42, lossesToRuin: 2 });
  assert.deepEqual(m.netExpectancyCI95Cents, [-48, 106]);
  assert.equal(t.ACTUAL.netCents, null);
  assert.equal(t.ACTUAL.risk, null);
  assert.equal(t.ACTUAL.missingExecution, 3);
});

test('integer micros retain cancellation, fractional fills, fees and drawdown', () => {
  const f = fixture();
  Object.assign(f.executions[0], { filled: 0.29, fillCents: 49.99, feesCents: 0.0001 });
  Object.assign(f.executions[1], { filled: 0.29, fillCents: 50.01, feesCents: 0.0002 });
  const m = validateStudy(f).test.MODELED;
  assert.equal(m.grossMicros, 0);
  assert.equal(m.feesMicros, 3);
  assert.equal(m.netMicros, -3);
  assert.equal(m.netCents, -0.0003);
  assert.equal(m.entrySlippageMicros, 29000);
  assert.equal(m.risk.grossGainsMicros, 145028);
  assert.equal(m.risk.grossLossesMicros, 145031);
  assert.equal(m.risk.maxDrawdownMicros, 145031);
  assert.equal(m.risk.allFillsLose.endingMicros, 709997);
  assert.equal(m.byExit.SETTLEMENT.netMicros, -3);
});

test('exact VWAP and explicit repeating-VWAP cash totals yield costed early exits', () => {
  const f = fixture();
  const e = f.executions[0];
  Object.assign(e, { filled: 0.02, fillCents: 40.005, feesCents: 0.0001,
    exit: 'EARLY', exitCents: 50.005, exitMs: e.entryMs + 100, exitReason: 'SALE' });
  const sale = () => validateStudy(f).test.MODELED.byExit['EARLY:SALE'];
  assert.equal(sale().grossMicros, 2000);
  assert.equal(sale().netMicros, 1999);
  Object.assign(e, { filled: 0.03, fillCents: null, entryCostMicros: 12001,
    exitCents: null, exitProceedsMicros: 15002 });
  assert.equal(sale().grossMicros, 3001);
  assert.equal(sale().netMicros, 3000);
  assert.equal(sale().entrySlippageMicros, -1499);
  for (const patch of [{ fillCents: 40 }, { entryCostMicros: 0 }, { entryCostMicros: 12001.5 },
    { exitProceedsMicros: 30000 }, { exitCents: 50 }]) {
    const bad = structuredClone(f);
    Object.assign(bad.executions[0], patch);
    assert.throws(() => validateStudy(bad), /VWAP/);
  }
});

test('rejects off-grid quantities, cash, quote ticks and non-integral VWAP products before scoring', () => {
  for (const change of [
    f => f.plan.bankrollCents = 0.00001,
    f => f.plan.bankrollCents = Number.MAX_SAFE_INTEGER,
    f => f.observations[0].entryCents = 50.001,
    f => f.observations[0].quantity = 0.001,
    f => f.executions[0].feesCents = 0.00001,
    f => f.executions[0].filled = 0.001,
    f => Object.assign(f.executions[0], { filled: 0.01, fillCents: 45.005 }),
    f => Object.assign(f.executions[0], { filled: 0.03, fillCents: 40.00333333333333 }),
  ]) {
    const f = fixture();
    f.outcomes.length = 0;
    change(f);
    assert.throws(() => validateStudy(f), /precision|unsafe integer/, String(change));
  }
});

test('shrunk historical baseline freezes purged bin counts for a whole test fold, never the strategy', () => {
  const f = fixture();
  f.executions = [];
  for (const o of f.observations) o.pYes = 0.75;
  f.outcomes[0].receivedMs = f.plan.markets[1].decisionMs - f.plan.purgeMs;
  f.outcomes[1].receivedMs = start + 9_000_000;
  f.outcomes[2].result = 'no';
  const report = validateStudy(f);
  const [first, second, third] = report.folds;
  assert.equal(first.forecasts.historicalCalibration.n, 0);
  assert.equal(first.forecasts.historicalCalibration.raw.brier, null);
  assert.equal(first.calibrationTraining.bins[7].n, 0);
  assert.equal(second.calibrationTraining.priorWeight, 20);
  assert.equal(second.calibrationTraining.bins[7].n, 2);
  assert.equal(second.calibrationTraining.bins[7].yesCount, 1);
  assert.equal(second.calibrationTraining.bins[7].historyWeight, 2 / 22);
  assert.equal(third.calibrationTraining.bins[7].n, 4);
  assert.equal(report.rows[3].baselinePYes, 16 / 22);
  assert.equal(report.rows[4].baselinePYes, 16 / 22);
  assert.equal(report.rows[3].observation.pYes, 0.75);
  const paired = report.test.forecasts.historicalCalibration;
  assert.equal(paired.adopted, false);
  assert.equal(paired.n, 3);
  assert.equal(paired.unsupported, 2);
  assert.equal(paired.raw.brier, (0.75 ** 2 + 2 * 0.25 ** 2) / 3);
  assert.equal(paired.baselineMinusRaw.logLoss, paired.baseline.logLoss - paired.raw.logLoss);
  f.outcomes[3].result = 'yes';
  const changed = validateStudy(f);
  assert.equal(changed.rows[4].baselinePYes, report.rows[4].baselinePYes);
  assert.notEqual(changed.rows[5].baselinePYes, report.rows[5].baselinePYes);
  assert.equal(validateStudy(fixture()).test.forecasts.historicalCalibration.n, 0);
});

function longStudy() {
  const { plan } = fixture();
  plan.markets = [];
  plan.testMarkets = 24;
  const observations = [], outcomes = [], executions = [];
  for (let i = 0; i <= 96; i++) {
    const ticker = `KXBTC15M-LONG-${i}`;
    const closeMs = start + i * 900_000;
    const decisionMs = closeMs - 50_000;
    plan.markets.push({ ticker, closeMs, decisionMs });
    const o = { ...identity, ticker, decisionMs, action: 'YES', reason: 'TEST', regime: 'TEST',
      pYes: 0.5, entryCents: 50, quantity: 1, expectedNetCents: 0,
      sources: [{ kind: 'fixture', observedMs: decisionMs, receivedMs: decisionMs, sha256: recordHash(i) }] };
    observations.push(o);
    outcomes.push({ ticker, closeMs, settledMs: closeMs + 1, receivedMs: closeMs + 2,
      result: 'no', status: 'finalized', sha256: 'c'.repeat(64), url: url + 100 });
    executions.push({ ticker, decisionHash: recordHash(o), kind: 'MODELED', sha256: recordHash(ticker),
      entryMs: decisionMs + 1, receivedMs: closeMs + 3, exit: 'SETTLEMENT', feesCents: 0,
      fillCents: 50, filled: 1 });
  }
  return { plan, observations, outcomes, executions };
}

test('finite moving-block stress checks depletion within 96 slots, uses exact equity, is deterministic', () => {
  const f = longStudy();
  const stress = () => validateStudy(f).test.MODELED.depletionStress;
  f.plan.bankrollCents = 4800;
  const allLose = stress();
  assert.equal(allLose.score, 1);
  assert.equal(allLose.depletedPaths, allLose.paths);
  f.plan.bankrollCents = 4800.0001;
  assert.equal(stress().score, 0);
  f.plan.bankrollCents = 500;
  f.outcomes.forEach((o, i) => { if (i % 16 < 8) o.result = 'yes'; });
  const clustered = stress();
  assert.ok(clustered.score > 0 && clustered.score < 1);
  assert.deepEqual(stress(), clustered);
  // Same marginal returns in alternating order; each block now has zero net.
  f.outcomes.forEach((o, i) => { o.result = i % 2 ? 'yes' : 'no'; });
  assert.equal(stress().score, 0);
});

test('no stress score on short, sparse, overlapping, skipped or unobserved studies', () => {
  const f = longStudy();
  assert.equal(validateStudy(fixture()).test.MODELED.depletionStress.reason, 'INSUFFICIENT_MARKETS');
  assert.equal(validateStudy(f).test.ACTUAL.depletionStress.score, null);
  for (const [reason, change] of [
    ['INCOMPLETE_EVIDENCE', x => x.executions.pop()],
    ['INCOMPLETE_EVIDENCE', x => x.outcomes.pop()],
    ['NONCONTIGUOUS_MARKETS', x => { x.plan.markets[2].closeMs--; x.outcomes[2].closeMs--; }],
    ['OVERLAPPING_EXPOSURE', x => {
      x.outcomes[2].settledMs = x.outcomes[2].receivedMs = x.executions[2].receivedMs = x.plan.markets[3].closeMs;
    }],
    ['INSUFFICIENT_FILLS', x => {
      for (const e of x.executions.slice(30)) Object.assign(e, { filled: 0, fillCents: null, exit: 'NO_FILL' });
    }],
  ]) {
    const input = structuredClone(f);
    change(input);
    const stress = validateStudy(input).test.MODELED.depletionStress;
    assert.equal(stress.score, null);
    assert.equal(stress.reason, reason);
  }
});

test('early exit uses sale proceeds once and stays separate from supplied execution evidence', () => {
  const f = fixture();
  const e = f.executions[0];
  const hypotheticalActual = { ...e, kind: 'ACTUAL', sha256: recordHash('test-only'), fillCents: 40 };
  Object.assign(e, { exit: 'EARLY', exitReason: 'STOP', exitCents: 30, exitMs: e.entryMs + 50 });
  f.executions.push(hypotheticalActual);
  assert.throws(() => validateStudy(f), /requires recorded/);
  // Exercise the recorded branch with mock data only; no report is persisted.
  f.plan.datasetKind = 'RECORDED';
  const t = validateStudy(f).test;
  assert.equal(t.MODELED.byExit['EARLY:STOP'].netCents, -34);
  assert.equal(t.ACTUAL.netCents, 118);
  assert.equal(t.ACTUAL.netExpectancyCI95Cents, null);
  assert.equal(t.ACTUAL.risk.profitFactor, null);
});

test('unobserved, unpriced, unsettled and unexecuted are not zeros or abstentions', () => {
  const f = fixture();
  f.observations.pop();
  f.outcomes.splice(1, 1);
  f.executions.splice(1, 2);
  f.observations[2].expectedNetCents = null;
  const t = validateStudy(f).test;
  assert.equal(t.markets, 5);
  assert.equal(t.abstentions, 1);
  assert.equal(t.missingObservation, 1);
  assert.equal(t.missingOutcome, 1);
  assert.equal(t.expectedNetCents.n, 2);
  assert.equal(t.MODELED.missingOutcomeWithExecution, 1);
  assert.equal(t.MODELED.missingExecution, 2);
  assert.equal(t.MODELED.netExpectancyCents, null);
  assert.equal(t.MODELED.feesCents, null);
  assert.equal(t.MODELED.noFills, 0);
  const empty = validateStudy({ plan: f.plan, observations: [] }).test;
  assert.equal(empty.missingObservation, 5);
  assert.equal(empty.forecasts.brier, null);
  assert.equal(empty.forecasts.brierCI95, null);
});

test('rejects identity drift, duplicate/unscheduled observations, leaks, and incomplete clocks', () => {
  for (const change of [
    f => delete f.plan.parameterHash,
    f => delete f.plan.implementationHash,
    f => f.plan.version = '4.0.1',
    f => f.plan.markets.reverse(),
    f => f.plan.registeredMs = f.plan.markets[0].decisionMs,
    f => f.plan.markets.push(f.plan.markets[0]),
    f => f.observations.push(f.observations[0]),
    f => f.observations[0].decisionMs++,
    f => delete f.observations[0].parameterHash,
    f => f.observations[0].implementationHash = 'f'.repeat(64),
    f => f.observations[0].pYes = -1,
    f => f.observations[0].result = 'yes',
    f => f.observations[0].quantity = 1e305,
    f => f.observations[0].sources = [],
    f => f.observations[5].sources[0].receivedMs++,
    f => f.observations[0].sources[0].observedMs += 20,
    f => f.observations[0].sources[0].sha256 = f.outcomes[0].sha256,
    f => delete f.observations[0].sources[0].sha256,
    f => f.observations[0].sources[0].receivedMs = null,
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => validateStudy(f), Error, String(change));
  }
});

test('rejects provisional, mismatched and ambiguous evidence', () => {
  for (const change of [
    f => f.outcomes.push(f.outcomes[0]),
    f => f.outcomes[0].status = 'determined',
    f => f.outcomes[0].result = 'void',
    f => f.outcomes[0].closeMs--,
    f => f.outcomes[0].url += '&extra=1',
    f => f.outcomes[0].settledMs += 2000,
    f => f.executions[0].entryMs = start,
    f => f.executions[0].decisionHash = 'e'.repeat(64),
    f => f.executions[0].sha256 = f.outcomes[0].sha256,
    f => f.executions[0].filled = 3,
    f => f.executions[0].feesCents = null,
    f => f.executions[0].accountId = 'unwanted-field',
    f => f.executions[2].filled = 1,
    f => f.executions.push(f.executions[0]),
    f => f.executions[0].ticker = f.observations[4].ticker,
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => validateStudy(f), Error, String(change));
  }
});

test('one bounded anonymous GET, exact projection, no redirects or nonfinal labels', async t => {
  const market = {
    ticker: 'KXBTC15M-TEST', market_type: 'binary', result: 'no', status: 'finalized',
    close_time: new Date(start).toISOString(), settlement_ts: new Date(start + 1000).toISOString(),
    unneeded: 'discard',
  };
  const mock = t.mock.method(globalThis, 'fetch', async (source, options) => {
    assert.equal(source, url + 2);
    assert.equal(options.method, 'GET');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json({ markets: [market, { ...market, status: 'determined' }] });
  });
  await assert.rejects(collectOutcomes(101), /limit/);
  const { outcomes, skipped } = await collectOutcomes(2);
  assert.equal(skipped, 1);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].unneeded, undefined);
  assert.equal(outcomes[0].settledMs, start + 1000);
  assert.match(outcomes[0].sha256, /^[a-f0-9]{64}$/);
  assert.equal(mock.mock.callCount(), 1);
  mock.mock.mockImplementation(async () => new Response('x'.repeat(2 ** 21 + 1)));
  await assert.rejects(collectOutcomes(), /oversized/);
  mock.mock.mockImplementation(async () => Response.json({ markets: [] }));
  await assert.rejects(collectOutcomes(), /no finalized/);
});

test('offline CLI reports the library result on synthetic files', () => {
  const root = fileURLToPath(new URL('./tmp/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, 'synthetic-test-'));
  try {
    const f = fixture();
    const paths = Object.entries(f).map(([key, data]) => {
      const path = join(directory, `${key}.json`);
      writeFileSync(path, JSON.stringify(data), { flag: 'wx' });
      return path;
    });
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...paths],
      { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), validateStudy(f));
    writeFileSync(paths[0], JSON.stringify(f.plan).replace('"bankrollCents":100', '"bankrollCents":100.00000000000000001'));
    const invalid = spawnSync(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...paths],
      { encoding: 'utf8' });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /lost financial precision/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});
