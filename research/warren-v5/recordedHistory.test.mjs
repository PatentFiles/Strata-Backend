import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeCsv, selectPointInTimeObservations, fetchFinalizedMarket, verifyRecordedHistory } from './recordedHistory.mjs';

const ticker = 'KXBTC15M-26DEC221715-15';
const close = Date.parse('2026-12-22T22:15:00Z');
function csvLine(remaining, p, observedAt = close - remaining, market = ticker) {
  return [market,'LIVE_DECISION','PASS','4.1.0',new Date(observedAt).toISOString(),
    p,'0.03',remaining,'450000','560000', 'json, "quoted", fact'].map(v =>
    '"' + String(v).replaceAll('"','""') + '"').join(',') + '\r\n';
}
const header = 'market,record_type,status,strategy_version,observed_at,fact_yesProbability,' +
  'fact_modelUncertainty,fact_remainingMs,fact_executableYesPriceMicros,fact_executableNoPriceMicros,details\r\n';
test('RFC4180 parser handles BOM, quoted commas and escaped quotes', () => {
  const rows = decodeCsv('\ufeff' + header + csvLine(120000, 0.61));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].details, 'json, "quoted", fact');
});
test('selects one prespecified timestamp instead of hindsight-maximizing probability', () => {
  const report = selectPointInTimeObservations(header + csvLine(120000,0.61) +
    csvLine(118000,0.98) + csvLine(70000,0.999));
  assert.equal(report.totalRows, 3);
  assert.equal(report.observationMarkets, 1);
  assert.equal(report.selectedMarkets[0].rawYesProbability, 0.61);
});
test('blocked but valid probability forecasts are included to prevent selection bias', () => {
  const row = csvLine(120000, 0.53).replace('"PASS"', '"BLOCKED"');
  const selection = selectPointInTimeObservations(header + row);
  assert.equal(selection.observationMarkets, 1);
  assert.equal(selection.selectedMarkets[0].rawYesProbability, 0.53);
});
test('unsettled and incorrect close-time evidence cannot enter calibration', async () => {
  const data = header + csvLine(120000,0.61);
  const unverified = await verifyRecordedHistory(data, { requestDelayMs: 0,
    fetchMarket: async ticker => ({ ticker, refusal: 'NOT_FINALIZED' }) });
  assert.equal(unverified.independentlyFinalizedMarkets, 0);
  assert.equal(unverified.insufficientForCalibration, true);
  const wrong = await verifyRecordedHistory(data, { requestDelayMs: 0,
    fetchMarket: async ticker => ({ ticker, result: 'yes', closeMs: close - 20_000 }) });
  assert.equal(wrong.independentlyFinalizedMarkets, 0);
  assert.equal(wrong.unmatched[0].refusal, 'CLOSE_TIME_MISMATCH');
});
test('finalized exact market yields one actual outcome, never a realized fill claim', async () => {
  const data = header + csvLine(120000,0.61);
  const report = await verifyRecordedHistory(data, { requestDelayMs: 0,
    fetchMarket: async ticker => ({ ticker, result: 'yes', closeMs: close }) });
  assert.equal(report.independentlyFinalizedMarkets, 1);
  assert.equal(report.samples[0].actualYes, true);
  assert.equal(report.hasRealizedExecutionEvidence, false);
  assert.equal(report.actual85PercentWinRateVerified, false);
  assert.equal(report.correctDirectionalForecasts, 1);
  assert.equal(report.directionalForecastAccuracy, 1);
  assert.equal(report.conservativePositiveEdgesBeforeFees, 1);
  assert.ok(report.rawBrier > 0);
});
test('public Kalshi finalized response validated by ticker and status', async () => {
  const good = await fetchFinalizedMarket(ticker, {
    fetchImpl: async () => ({ ok:true, text:async () => JSON.stringify({
      market: { ticker, result:'no', status:'finalized', close_time:new Date(close).toISOString() } }) }),
  });
  assert.equal(good.result, 'no');
  assert.equal(good.closeMs, close);
  const bad = await fetchFinalizedMarket(ticker, {
    fetchImpl: async () => ({ ok:true, text:async () => JSON.stringify({
      market: { ticker, result:'yes', status:'active', close_time:new Date(close).toISOString() } }) }),
  });
  assert.equal(bad.refusal, 'NOT_FINALIZED_OR_INVALID_RESULT');
});
