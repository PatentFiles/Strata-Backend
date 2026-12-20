import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function percentile(values, p) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(p * ordered.length) - 1))];
}

function walkBytes(dir) {
  if (!existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0, bytes = 0;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, name.name);
    if (name.isDirectory()) {
      const child = walkBytes(path);
      files += child.files; bytes += child.bytes;
    } else {
      files++; bytes += statSync(path).size;
    }
  }
  return { files, bytes };
}

export function loadBrtiSamples(root) {
  const samples = [];
  const base = join(root, 'brti');
  if (!existsSync(base)) return samples;
  for (const day of readdirSync(base, { withFileTypes: true })) {
    if (!day.isDirectory()) continue;
    const path = join(base, day.name, 'samples.jsonl');
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line) continue;
      try {
        const row = JSON.parse(line);
        if (row?.source === 'EXISTING_BRTI_PUBLISHER' && row.indexId === 'BRTI' && Number.isFinite(row.observedMs)) samples.push(row);
      } catch { /* corrupt line stays missing */ }
    }
  }
  return samples.sort((a, b) => a.observedMs - b.observedMs);
}

/** Aggregate recorder quality. Raw BRTI prices stay off this report. */
export function recorderDiagnostics(root, extras = {}) {
  const samples = loadBrtiSamples(root);
  const gaps = [];
  const skews = [];
  let duplicateTimestamps = 0;
  let missingIntervals = 0;
  let futureSources = 0;
  const now = Date.now();
  for (let i = 0; i < samples.length; i++) {
    const row = samples[i];
    if (Number.isFinite(row.receivedMs) && Number.isFinite(row.observedMs)) skews.push(row.receivedMs - row.observedMs);
    if (row.observedMs > now + 2_000) futureSources++;
    if (!i) continue;
    const gap = row.observedMs - samples[i - 1].observedMs;
    if (gap === 0) duplicateTimestamps++;
    else {
      gaps.push(gap);
      if (gap > 1_500) missingIntervals += Math.max(0, Math.round(gap / 1000) - 1);
    }
  }
  const latest = samples.at(-1) ?? null;
  const store = walkBytes(root);
  const recentCutoff = now - 180_000;
  const recentGaps = [];
  let recentMissing = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].observedMs < recentCutoff || samples[i - 1].observedMs < recentCutoff) continue;
    const gap = samples[i].observedMs - samples[i - 1].observedMs;
    if (gap === 0) continue;
    recentGaps.push(gap);
    if (gap > 1_500) recentMissing += Math.max(0, Math.round(gap / 1000) - 1);
  }
  return {
    brtiSamples: samples.length,
    brtiFreshMs: latest ? now - latest.observedMs : null,
    cadenceMedianMs: percentile(gaps, 0.5),
    cadenceP95Ms: percentile(gaps, 0.95),
    missingSampleEstimate: missingIntervals,
    recentCadenceMedianMs: percentile(recentGaps, 0.5),
    recentCadenceP95Ms: percentile(recentGaps, 0.95),
    recentMissingSampleEstimate: recentMissing,
    recentWindowMs: 180_000,
    duplicateTimestamps,
    clockSkewMedianMs: percentile(skews, 0.5),
    clockSkewP95Ms: percentile(skews, 0.95),
    futureSourceCount: futureSources,
    storageFiles: store.files,
    storageBytes: store.bytes,
    retentionDays: 14,
    rawRetentionDays: 14,
    derivedRetentionDays: extras.derivedRetentionDays ?? 400,
    derivedMarkets: extras.derivedMarkets ?? 0,
    brtiPollFailures: extras.brtiPollFailures ?? 0,
    brtiDuplicatesSkipped: extras.brtiDuplicatesSkipped ?? 0,
    reconnects: extras.brtiPollFailures ?? 0,
    bookFreshMs: extras.bookFreshMs ?? null,
    bookRecords: extras.bookRecords ?? 0,
    missingBookRecords: extras.missingBookRecords ?? 0,
    rawBrtiExposed: false,
    alerts: operationalAlerts({
      brtiFreshMs: latest ? now - latest.observedMs : null,
      recentMissingSampleEstimate: recentMissing,
      bookFreshMs: extras.bookFreshMs ?? null,
      storageBytes: extras.storageFreeBytes ?? null,
      recorderErrors: extras.recorderErrors ?? 0,
      lastError: extras.lastError ?? null,
    }),
  };
}

function operationalAlerts(state) {
  const alerts = [];
  if (state.brtiFreshMs == null || state.brtiFreshMs > 3_000) alerts.push({ code: 'BRTI_STALE', severity: 'error' });
  if ((state.recentMissingSampleEstimate ?? 0) > 0) alerts.push({ code: 'BRTI_CADENCE_GAP', severity: 'warning' });
  if (state.bookFreshMs == null || state.bookFreshMs > 15_000) alerts.push({ code: 'BOOK_STALE', severity: 'error' });
  if (state.storageBytes != null && state.storageBytes < 50_000_000) alerts.push({ code: 'STORAGE_LOW', severity: 'error' });
  if (state.lastError) alerts.push({ code: 'RECORDER_ERROR', severity: 'error' });
  return alerts;
}
