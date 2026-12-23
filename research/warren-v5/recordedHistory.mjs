import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const TICKER = /^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:00|15|30|45)(?:-(?:00|15|30|45))?$/;
const sha = data => createHash('sha256').update(data).digest('hex');

/** Parse RFC4180 CSV with embedded JSON facts, quoted commas and newlines. */
export function decodeCsv(csv) {
  if (typeof csv !== 'string' || csv.length > 250_000_000) throw new Error('CSV_INVALID_OR_TOO_LARGE');
  const rows = [];
  let field = '', row = [], quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (c === ',' && !quoted) { row.push(field); field = ''; }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && csv[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw new Error('CSV_UNTERMINATED_QUOTE');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) throw new Error('CSV_EMPTY');
  const headers = rows.shift().map(x => x.replace(/^\ufeff/, ''));
  if (new Set(headers).size !== headers.length) throw new Error('CSV_DUPLICATE_HEADERS');
  const needed = ['market','record_type','status','strategy_version','observed_at','fact_yesProbability',
    'fact_modelUncertainty','fact_remainingMs','fact_executableYesPriceMicros','fact_executableNoPriceMicros'];
  if (needed.some(x => !headers.includes(x))) throw new Error('CSV_MISSING_V4_FACTS');
  return rows.map((cells, i) => {
    if (cells.length !== headers.length) throw new Error('CSV_FIELD_COUNT_' + i);
    return Object.fromEntries(headers.map((key, j) => [key, cells[j]]));
  });
}

/** ONE fixed two-minute-horizon point-in-time forecast for each market. */
export function selectPointInTimeObservations(csv, { horizonMs = 120_000, toleranceMs = 5_000 } = {}) {
  if (!Number.isSafeInteger(horizonMs) || horizonMs < 5_000 || horizonMs > 850_000 ||
    !Number.isSafeInteger(toleranceMs) || toleranceMs > 10_000 || toleranceMs < 0)
    throw new Error('INVALID_HORIZON');
  const rows = decodeCsv(csv), markets = new Map();
  let evaluatedRows = 0;
  for (const r of rows) {
    if (r.record_type !== 'LIVE_DECISION' || !['PASS','BLOCKED'].includes(r.status) ||
      r.strategy_version !== '4.1.0' || !TICKER.test(r.market ?? '')) continue;
    evaluatedRows++;
    const at = Date.parse(r.observed_at), p = Number(r.fact_yesProbability),
      uncertainty = Number(r.fact_modelUncertainty), remaining = Number(r.fact_remainingMs);
    const yesAsk = Number(r.fact_executableYesPriceMicros),
      noAsk = Number(r.fact_executableNoPriceMicros);
    if (!Number.isSafeInteger(at) || !Number.isFinite(p) || p < 0 || p > 1 ||
      !Number.isFinite(uncertainty) || uncertainty < 0 || uncertainty > 1 ||
      !Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 900_000 ||
      !Number.isSafeInteger(yesAsk) || yesAsk <= 0 || yesAsk >= 1_000_000 ||
      !Number.isSafeInteger(noAsk) || noAsk <= 0 || noAsk >= 1_000_000 ||
      Math.abs(remaining - horizonMs) > toleranceMs) continue;
    const closeMs = at + remaining;
    const candidate = { ticker: r.market, observedAtMs: at, closeMs,
      rawYesProbability: p, modelUncertainty: uncertainty, yesAskMicros: yesAsk,
      noAskMicros: noAsk, strategyVersion: r.strategy_version, observedRemainingMs: remaining };
    const prior = markets.get(r.market), d = Math.abs(remaining - horizonMs);
    if (!prior || d < Math.abs(prior.observedRemainingMs - horizonMs) ||
      (d === Math.abs(prior.observedRemainingMs - horizonMs) && at < prior.observedAtMs))
      markets.set(r.market, candidate);
  }
  return { sourceDigest: sha(csv), totalRows: rows.length, evaluatedRows, horizonMs, toleranceMs,
    selectedMarkets: [...markets.values()].sort((a,b) => a.closeMs - b.closeMs),
    observationMarkets: markets.size };
}

/** Requires exact Kalshi ticker and actual finalized venue outcome. */
export async function fetchFinalizedMarket(ticker, { fetchImpl = fetch,
  origin = 'https://external-api.kalshi.com', timeoutMs = 8_000, now = Date.now } = {}) {
  if (!TICKER.test(ticker)) throw new Error('INVALID_MARKET_TICKER');
  const url = origin + '/trade-api/v2/markets/' + encodeURIComponent(ticker);
  const response = await fetchImpl(url, { method: 'GET', redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (!response.ok) return { ticker, refusal: 'HTTP_' + response.status, observedAtMs: now() };
  const text = await response.text();
  if (text.length > 1_000_000) return { ticker, refusal: 'RESPONSE_TOO_LARGE' };
  const m = JSON.parse(text).market;
  if (m?.ticker !== ticker || !['finalized','settled'].includes(m.status) ||
    !['yes','no'].includes(m.result)) return { ticker,
      refusal: 'NOT_FINALIZED_OR_INVALID_RESULT', observedAtMs: now() };
  const closeMs = Date.parse(m.close_time);
  if (!Number.isSafeInteger(closeMs)) return { ticker, refusal: 'INVALID_CLOSE_TIME' };
  return { ticker, result: m.result, closeMs, settlementTs: m.settlement_ts ?? null,
    observedAtMs: now(), source: url, responseDigest: sha(text) };
}

export async function verifyRecordedHistory(csv, { horizonMs = 120_000, toleranceMs = 5_000,
  maxMarkets = 800, requestDelayMs = 175, fetchMarket = fetchFinalizedMarket } = {}) {
  const selection = selectPointInTimeObservations(csv, { horizonMs, toleranceMs });
  if (selection.selectedMarkets.length > maxMarkets) throw new Error('TOO_MANY_MARKETS_SPLIT_INPUT');
  const outcomes = [], samples = [], unmatched = [];
  for (const candidate of selection.selectedMarkets) {
    let verified;
    try { verified = await fetchMarket(candidate.ticker); }
    catch { verified = { ticker: candidate.ticker, refusal: 'PROVIDER_FETCH_FAILED' }; }
    if (verified.result && verified.ticker === candidate.ticker &&
      Math.abs(verified.closeMs - candidate.closeMs) <= 1_000) {
      outcomes.push(verified);
      samples.push({ ticker: candidate.ticker, observedAtMs: candidate.observedAtMs,
        closeMs: candidate.closeMs, rawYesProbability: candidate.rawYesProbability,
        modelUncertainty: candidate.modelUncertainty,
        yesAskMicros: candidate.yesAskMicros, noAskMicros: candidate.noAskMicros,
        actualYes: verified.result === 'yes' });
    } else unmatched.push({ ticker: candidate.ticker, refusal:
      verified.result ? 'CLOSE_TIME_MISMATCH' : (verified.refusal ?? 'UNVERIFIED') });
    if (requestDelayMs > 0) await new Promise(resolve => setTimeout(resolve, requestDelayMs));
  }
  const wins = samples.filter(x => x.actualYes).length;
  // Count correct direction separately from economically tradable opportunities.
  // No historical quote is upgraded to an actual exchange fill.
  const correctDirection = samples.filter(x => (x.rawYesProbability >= 0.5) === x.actualYes).length;
  const rawEdges = samples.map(x => {
    const winP = Math.max(x.rawYesProbability, 1 - x.rawYesProbability);
    const ask = (x.rawYesProbability >= 0.5 ? x.yesAskMicros : x.noAskMicros) / 1_000_000;
    return { grossBeforeFees: winP - ask,
      conservativeBeforeFees: winP - x.modelUncertainty - ask };
  });
  const brier = samples.length ? samples.reduce((s,x) => s +
    (x.rawYesProbability - Number(x.actualYes)) ** 2, 0) / samples.length : null;
  return { version: 'WARREN_V5_RECORDED_HISTORY_V1', strategyVersion: '4.1.0',
    sourceDigest: selection.sourceDigest, scoreHorizonMs: horizonMs,
    horizonToleranceMs: toleranceMs, inputDecisionRows: selection.totalRows,
    eligibleObservedDecisionRows: selection.evaluatedRows,
    independentlySelectedMarkets: selection.observationMarkets,
    independentlyFinalizedMarkets: samples.length,
    insufficientForCalibration: samples.length < 400,
    hasRealizedExecutionEvidence: false, actual85PercentWinRateVerified: false,
    yesSettlements: wins, noSettlements: samples.length - wins,
    correctDirectionalForecasts: correctDirection,
    directionalForecastAccuracy: samples.length ? correctDirection / samples.length : null,
    grossPositiveEdgesBeforeFees: rawEdges.filter(x => x.grossBeforeFees > 0).length,
    conservativePositiveEdgesBeforeFees: rawEdges.filter(x => x.conservativeBeforeFees > 0).length,
    meanGrossEdgeBeforeFees: rawEdges.length ? rawEdges.reduce((s,x) => s + x.grossBeforeFees, 0) / rawEdges.length : null,
    rawBrier: brier, samples, outcomes, unmatched };
}
export async function createHistoryReport(csvPath, outputPath, options = {}) {
  const result = await verifyRecordedHistory(readFileSync(csvPath, 'utf-8'), options);
  writeFileSync(outputPath, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return result;
}
