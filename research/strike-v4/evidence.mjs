import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const EVIDENCE_SCHEMA = 'STRIKE_DERIVED_EVIDENCE_V1';
export const RAW_RETENTION_DAYS = 14;
export const DERIVED_RETENTION_DAYS = 400;

const secret = /(?:api[_-]?key|private[_-]?key|authorization|password|secret|credential|priceUsd|yesBids|noBids|orderbook)/i;

function evidenceDir(root) {
  return join(root, 'evidence', 'markets');
}

function compactHorizon(row) {
  if (!row) return { status: 'MISSING', reason: 'NO_OBSERVATION_IN_TOLERANCE' };
  return {
    status: row.status,
    reason: row.reason ?? null,
    observedMs: row.observedMs ?? null,
    actualRemainingMs: row.actualRemainingMs ?? null,
    targetRemainingMs: row.targetRemainingMs ?? null,
    toleranceMs: row.toleranceMs ?? null,
    p: row.p ?? null,
    marketImplied: row.marketImplied ?? null,
    yesAsk: row.yesAsk ?? null,
    noAsk: row.noAsk ?? null,
  };
}

/** Compact derived record. Raw BRTI prices and licensed book ladders stay out. */
export function compactMarket(row) {
  const body = {
    schema: EVIDENCE_SCHEMA,
    version: 1,
    ticker: row.market,
    closeMs: row.closeMs ?? null,
    floorStrike: row.floorStrike ?? null,
    strategyId: row.strategyId ?? 'strike-quantitative-v4',
    strategyVersion: '4.0.0',
    parameterHash: row.parameterHash ?? null,
    implementationHash: row.implementationHash ?? null,
    completeBrtiWindow: Boolean(row.completeBrtiWindow),
    brtiWindowSamples: row.brtiWindowSamples ?? 0,
    executableBook: Boolean(row.executableBook),
    settlement: row.outcome?.result === 'yes' || row.outcome?.result === 'no' ? { result: row.outcome.result } : null,
    score: Number.isFinite(row.p) ? {
      observedMs: row.scoreObservedMs ?? null,
      remainingMs: row.remainingMs ?? null,
      p: row.p,
      uncertainty: row.uncertainty ?? null,
      yesBid: row.yesBid ?? null,
      yesAsk: row.yesAsk ?? null,
      noBid: row.noBid ?? null,
      noAsk: row.noAsk ?? null,
      spread: row.spread ?? null,
      marketImplied: row.marketImplied ?? null,
      liquidityContracts: row.liquidityContracts ?? null,
      feeMicros: row.feeMicros ?? null,
      grossEdgeMicros: row.grossEdgeMicros ?? null,
      netEdgeMicros: row.netEdgeMicros ?? null,
      entryEligible: Boolean(row.entryEligible),
      evaluationReason: row.evaluationReason ?? null,
      rejectionClass: row.rejectionClass ?? null,
      regime: row.regime ?? null,
      momentum: row.momentum ?? null,
      normalizedDistance: row.normalizedDistance ?? null,
      meanReversionGap: row.meanReversionGap ?? null,
      observedSamples: row.observedSamples ?? null,
      remainingSamples: row.remainingSamples ?? null,
      candidateModels: row.candidateModels ?? null,
    } : null,
    horizons: Object.fromEntries(Object.entries(row.horizons ?? {}).map(([id, horizon]) => [id, compactHorizon(horizon)])),
    primaryConstraint: row.primaryConstraint ?? null,
    rejectionObservations: row.rejectionObservations ?? {},
    realizedGross: row.realizedGross ?? null,
    realizedNet: row.realizedNet ?? null,
    modeledHoldNet: row.modeledHoldNet ?? null,
    modeledExitNet: row.modeledExitNet ?? null,
    recordedMs: Date.now(),
  };
  const text = JSON.stringify(body);
  if (secret.test(text) || text.includes('priceUsd')) throw new Error('derived_evidence_rejected');
  return body;
}

export function writeMarketEvidence(root, row) {
  if (!row?.market) return null;
  const dir = evidenceDir(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = compactMarket(row);
  const path = join(dir, `${row.market}.json`);
  const tmp = `${path}.partial`;
  writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  renameSync(tmp, path);
  return path;
}

export function loadEvidence(root) {
  const dir = evidenceDir(root);
  if (!existsSync(dir)) return [];
  const rows = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const row = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (row?.schema === EVIDENCE_SCHEMA && row.ticker) rows.push(row);
    } catch { /* corrupt derived file stays missing */ }
  }
  return rows;
}

export function retainEvidence(root, keepDays = DERIVED_RETENTION_DAYS, now = Date.now()) {
  const dir = evidenceDir(root);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    try {
      const row = JSON.parse(readFileSync(path, 'utf8'));
      const closeMs = Number(row.closeMs);
      if (Number.isFinite(closeMs) && now - closeMs > keepDays * 86_400_000) {
        rmSync(path, { force: true });
        removed++;
      }
    } catch { /* keep unreadable files for inspection */ }
  }
  return removed;
}

export function syncEvidence(root, report) {
  const written = [];
  for (const row of report.markets ?? []) written.push(writeMarketEvidence(root, row));
  const manifest = {
    schema: EVIDENCE_SCHEMA,
    version: 1,
    rawRetentionDays: RAW_RETENTION_DAYS,
    derivedRetentionDays: DERIVED_RETENTION_DAYS,
    markets: loadEvidence(root).length,
    rawBrtiRetainedInDerived: false,
    licensedBooksRetainedInDerived: false,
    updatedMs: Date.now(),
  };
  mkdirSync(join(root, 'evidence'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'evidence', 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
  retainEvidence(root);
  return { written: written.filter(Boolean).length, markets: manifest.markets };
}

function restoredConstraint(row, score) {
  if (score?.entryEligible) return 'ENTRY_ELIGIBLE';
  if (score?.rejectionClass && score.rejectionClass !== 'ENTRY_ELIGIBLE') return score.rejectionClass;
  if (!score) {
    if (!row.primaryConstraint || row.primaryConstraint === 'MISSING_MARKET_DATA' || row.primaryConstraint === 'ENTRY_ELIGIBLE')
      return 'MISSING_CORE_EVALUATION';
    return row.primaryConstraint;
  }
  if (!row.primaryConstraint || row.primaryConstraint === 'ENTRY_ELIGIBLE') return 'EXECUTION_ELIGIBILITY';
  return row.primaryConstraint;
}

export function evidenceFromCompact(row) {
  const score = row.score;
  return {
    market: row.ticker,
    closeMs: row.closeMs,
    floorStrike: row.floorStrike ?? null,
    outcome: row.settlement ?? { result: null },
    bookObserved: Boolean(row.executableBook),
    executableBook: Boolean(row.executableBook),
    brtiObserved: (row.brtiWindowSamples ?? 0) > 0,
    completeBrtiWindow: Boolean(row.completeBrtiWindow),
    brtiWindowSamples: row.brtiWindowSamples ?? 0,
    p: score?.p ?? null,
    uncertainty: score?.uncertainty ?? null,
    marketImplied: score?.marketImplied ?? null,
    remainingMs: score?.remainingMs ?? null,
    regime: score?.regime ?? null,
    priceMicros: Number.isFinite(score?.yesAsk) ? Math.round(score.yesAsk * 1_000_000) : null,
    yesAskMicros: Number.isFinite(score?.yesAsk) ? Math.round(score.yesAsk * 1_000_000) : null,
    noAskMicros: Number.isFinite(score?.noAsk) ? Math.round(score.noAsk * 1_000_000) : null,
    yesBid: score?.yesBid ?? null,
    noBid: score?.noBid ?? null,
    yesAsk: score?.yesAsk ?? null,
    noAsk: score?.noAsk ?? null,
    spread: score?.spread ?? null,
    spreadMicros: Number.isFinite(score?.spread) ? Math.round(score.spread * 1_000_000) : null,
    liquidityContracts: score?.liquidityContracts ?? null,
    momentum: score?.momentum ?? null,
    normalizedDistance: score?.normalizedDistance ?? null,
    meanReversionGap: score?.meanReversionGap ?? null,
    observedSamples: score?.observedSamples ?? null,
    remainingSamples: score?.remainingSamples ?? null,
    candidateModels: score?.candidateModels ?? null,
    entryEligible: Boolean(score?.entryEligible),
    evaluationReason: score?.evaluationReason ?? 'NO_CORE_DECISION',
    rejectionClass: score?.rejectionClass ?? restoredConstraint(row, score),
    primaryConstraint: restoredConstraint(row, score),
    rejectionObservations: row.rejectionObservations ?? {},
    feeMicros: score?.feeMicros ?? null,
    grossEdgeMicros: score?.grossEdgeMicros ?? null,
    netEdgeMicros: score?.netEdgeMicros ?? null,
    realizedGross: row.realizedGross ?? null,
    realizedNet: row.realizedNet ?? null,
    modeledHoldNet: row.modeledHoldNet ?? null,
    modeledExitNet: row.modeledExitNet ?? null,
    horizons: row.horizons ?? {},
    scoreObservedMs: score?.observedMs ?? null,
    strategyId: row.strategyId ?? 'strike-quantitative-v4',
    parameterHash: row.parameterHash ?? null,
    implementationHash: row.implementationHash ?? null,
    fromDerivedEvidence: true,
  };
}
