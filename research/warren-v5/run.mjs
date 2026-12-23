#!/usr/bin/env node
/**
 * Offline Warren V5 qualification runner. Never connects to the authenticated
 * exchange, deploys code, or changes the owner account.
 *
 * Usage:
 *   node research/warren-v5/run.mjs test
 *   node research/warren-v5/run.mjs calibrate <strike-v4-observations-dir> <new-artifact.json>
 *   node research/warren-v5/run.mjs inspect <strike-v4-observations-dir>
 *   node research/warren-v5/run.mjs evaluate <v5-snapshot.json>
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qualify } from '../strike-v4/qualification.mjs';
import { createHistoryReport } from './recordedHistory.mjs';

const home = resolve(fileURLToPath(new URL('.', import.meta.url)));
const api = resolve(home, '../../artifacts/api-server');
const require = createRequire(join(api, 'package.json'));
const { buildSync } = require('esbuild');
const [cmd, ...args] = process.argv.slice(2);
const temporary = mkdtempSync(join(tmpdir(), 'warren-v5-'));
const file = path => JSON.parse(readFileSync(resolve(path), 'utf8'));
const fail = message => { throw new Error(message); };
const emit = obj => process.stdout.write(JSON.stringify(obj, null, 2) + '\n');

function build(entry) {
  const dest = join(temporary, entry + '.cjs');
  buildSync({
    absWorkingDir: api,
    entryPoints: ['src/lib/strike/v5/' + entry + '.ts'], bundle: true, platform: 'node',
    format: 'cjs', outfile: dest, logLevel: 'warning',
  });
  return require(dest);
}
function samples(root) {
  const report = qualify(resolve(root));
  const marketRows = report.markets ?? [];
  const valid = marketRows.filter(row =>
    row.outcome && ['yes','no'].includes(row.outcome.result) &&
    Number.isFinite(row.p) &&
    Number.isSafeInteger(row.scoreObservedMs) &&
    Number.isSafeInteger(row.closeMs) &&
    row.scoreObservedMs < row.closeMs);
  // Do not synthesize independent markets by treating every one-second
  // worker evaluation as a separate outcome.
  const rows = valid.map(row => ({
    ticker: row.market,
    observedAtMs: row.scoreObservedMs,
    closeMs: row.closeMs,
    rawYesProbability: row.p,
    actualYes: row.outcome.result === 'yes',
  }));
  return { rows, recordedMarkets: report.recordedMarkets,
    finalizedMarkets: report.finalizedMarkets,
    missingIndependentEvidence: marketRows.length - rows.length };
}
try {
  if (cmd === 'test' && !args.length) {
    const dest = join(temporary, 'opportunity.test.cjs');
    buildSync({ absWorkingDir: api,
      entryPoints: ['src/lib/strike/v5/opportunity.test.ts'],
      bundle: true, platform: 'node', format: 'cjs', outfile: dest,
      logLevel: 'warning' });
    const makerDest = join(temporary, 'orderLifecycle.test.cjs');
    buildSync({ absWorkingDir: api,
      entryPoints: ['src/lib/strike/v5/orderLifecycle.test.ts'],
      bundle: true, platform: 'node', format: 'cjs', outfile: makerDest,
      logLevel: 'warning' });
    const bridgeDest = join(temporary, 'requestBridge.test.cjs');
    buildSync({ absWorkingDir: api,
      entryPoints: ['src/lib/strike/v5/requestBridge.test.ts'],
      bundle: true, platform: 'node', format: 'cjs', outfile: bridgeDest,
      logLevel: 'warning' });
    const fillDest = join(temporary, 'venueFillHistory.test.cjs');
    buildSync({ absWorkingDir: api,
      entryPoints: ['src/lib/strike/v5/venueFillHistory.test.ts'],
      bundle: true, platform: 'node', format: 'cjs', outfile: fillDest,
      logLevel: 'warning' });
    const releaseDest = join(temporary, 'qualification.test.cjs');
    buildSync({absWorkingDir:api,
      entryPoints:['src/lib/strike/v5/qualification.test.ts'],
      bundle:true,platform:'node',format:'cjs',outfile:releaseDest,
      logLevel:'warning'});
    // Original live BRTI/book capture and owner-scoped readiness are tested
    // alongside the fee/ledger model, without creating a trading session.
    const readinessDest = join(temporary, 'ownerReadiness.test.cjs');
    buildSync({absWorkingDir:api,
      entryPoints:['src/lib/strike/v5/ownerReadiness.test.ts'],
      bundle:true,platform:'node',format:'cjs',outfile:readinessDest,
      logLevel:'warning'});
    const observationDest = join(temporary, 'strikeLiveDecision.test.cjs');
    buildSync({absWorkingDir:api,
      entryPoints:['src/lib/strike/v4/strikeLiveDecision.test.ts'],
      bundle:true,platform:'node',format:'cjs',outfile:observationDest,
      logLevel:'warning',external:['pg-native']});
    const dataDest = join(temporary, 'dataOnlyWorker.test.cjs');
    buildSync({absWorkingDir:api,
      entryPoints:['src/lib/strike/v5/dataOnlyWorker.test.ts'],
      bundle:true,platform:'node',format:'cjs',outfile:dataDest,
      logLevel:'warning',external:['pg-native']});
    const routerDest = join(temporary, 'botRuntimeRouting.test.cjs');
    buildSync({absWorkingDir:api,
      entryPoints:['src/lib/strata/botRuntimeRouting.test.ts'],
      bundle:true,platform:'node',format:'cjs',outfile:routerDest,
      logLevel:'warning',external:['pg-native']});
    const test = spawnSync(process.execPath, ['--test', dest, makerDest, bridgeDest, fillDest, releaseDest, readinessDest, observationDest, dataDest, routerDest, join(home, 'recordedHistory.test.mjs')],
      { stdio: 'inherit', cwd: api });
    process.exitCode = test.status ?? 1;
  } else if (cmd === 'validate-history-csv' && args.length === 2) {
    const report = await createHistoryReport(resolve(args[0]), resolve(args[1]));
    emit({ output: resolve(args[1]), sourceDigest: report.sourceDigest,
      inputDecisionRows: report.inputDecisionRows,
      independentlySelectedMarkets: report.independentlySelectedMarkets,
      independentlyFinalizedMarkets: report.independentlyFinalizedMarkets,
      directionalForecastAccuracy: report.directionalForecastAccuracy,
      correctDirectionalForecasts: report.correctDirectionalForecasts,
      grossPositiveEdgesBeforeFees: report.grossPositiveEdgesBeforeFees,
      conservativePositiveEdgesBeforeFees: report.conservativePositiveEdgesBeforeFees,
      rawBrier: report.rawBrier, insufficientForCalibration: report.insufficientForCalibration,
      actual85PercentWinRateVerified: false, hasRealizedExecutionEvidence: false });
  } else if (cmd === 'inspect' && args.length === 1) {
    const s = samples(args[0]);
    emit({ strategy: 'Warren V5 candidate', independentSettledMarkets: s.rows.length,
      recordedMarkets: s.recordedMarkets, finalizedMarkets: s.finalizedMarkets,
      missingIndependentEvidence: s.missingIndependentEvidence,
      probabilityCalibrationReady: s.rows.length >= 400,
      realizedProfitEstablished: false,
      targetWinRate85Established: false });
  } else if (cmd === 'calibrate' && args.length === 2) {
    const s = samples(args[0]);
    const result = build('probability').trainV5Calibration(s.rows);
    const artifact = {
      ...result, qualificationSource: 'STRIKE_V4_AUTHENTIC_RECORDED_MARKETS',
      recordedMarkets: s.recordedMarkets,
      finalizedMarkets: s.finalizedMarkets,
      missingIndependentEvidence: s.missingIndependentEvidence,
      strategy: 'warren-v5.0.0-candidate',
      realizedProfitEstablished: false,
      targetWinRate85Established: false,
    };
    // A new immutable record only; never overwrite old studies.
    writeFileSync(resolve(args[1]), JSON.stringify(artifact, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
    emit({ output: resolve(args[1]),
      admittedForOpportunityScreening: result.admittedForOpportunityScreening,
      refusal: result.refusal, sampleCounts: result.sampleCounts });
  } else if (cmd === 'evaluate' && args.length === 1) {
    // Input must include genuine verified point-in-time evidence; this
    // research CLI does not sign or submit the resulting candidate.
    const plan = build('opportunity').planV5(file(args[0]));
    emit({ strategy: 'warren-v5.0.0-candidate', executionAuthority: 'NONE', plan });
  } else fail('Usage: test | validate-history-csv CSV NEW.json | inspect DIR | calibrate DIR NEW.json | evaluate SNAPSHOT.json');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
