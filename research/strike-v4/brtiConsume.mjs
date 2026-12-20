import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FRESH_MS = 5_000;

export function acceptBrtiObservation(value, now = Date.now(), previous = null) {
  if (!value || typeof value !== 'object') return { ok: false, reason: 'missing' };
  if (value.source !== 'EXISTING_BRTI_PUBLISHER' || value.indexId !== 'BRTI' || value.channel !== 'cfbenchmarks_value') {
    return { ok: false, reason: 'not_brti' };
  }
  if (value.tradingAuthority !== false || value.credentialsStored !== false) return { ok: false, reason: 'authority' };
  if (!Number.isFinite(value.priceUsd) || value.priceUsd <= 0) return { ok: false, reason: 'price' };
  if (!Number.isFinite(value.sourceAtMs) || !Number.isFinite(value.receivedAtMs)) return { ok: false, reason: 'clock' };
  if (value.sourceAtMs > now + 2_000 || now - value.sourceAtMs > FRESH_MS) return { ok: false, reason: 'stale' };
  if (previous && value.sourceAtMs < previous.sourceAtMs) return { ok: false, reason: 'sequence' };
  if (previous && value.sourceAtMs === previous.sourceAtMs && value.priceUsd !== previous.priceUsd) {
    return { ok: false, reason: 'duplicate_conflict' };
  }
  const duplicate = Boolean(previous && value.sourceAtMs === previous.sourceAtMs);
  return {
    ok: true,
    duplicate,
    observation: {
      kind: 'BRTI',
      missing: false,
      reconstructed: false,
      source: 'EXISTING_BRTI_PUBLISHER',
      indexId: 'BRTI',
      channel: 'cfbenchmarks_value',
      priceUsd: value.priceUsd,
      observedMs: value.sourceAtMs,
      receivedMs: value.receivedAtMs,
      sequence: value.sequence ?? value.sourceAtMs,
      finalMinuteAverageUsd: value.finalMinuteAverageUsd ?? null,
      finalMinuteWindowSize: value.finalMinuteWindowSize ?? null,
    },
  };
}

export function brtiStorePath(root, sourceAtMs) {
  const day = new Date(sourceAtMs).toISOString().slice(0, 10);
  const dir = join(root, 'brti', day);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, 'samples.jsonl');
}

export function appendBrtiSample(root, observation) {
  const path = brtiStorePath(root, observation.observedMs);
  if (existsSync(path)) {
    const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    const last = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
    if (last && last.observedMs === observation.observedMs) return { path, duplicate: true };
  }
  appendFileSync(path, `${JSON.stringify(observation)}\n`, { mode: 0o600 });
  return { path, duplicate: false };
}

export async function fetchBrtiObservation({ origin, token, fetchImpl = fetch, now = Date.now, previous = null } = {}) {
  if (!origin || !token) return { ok: false, reason: 'unconfigured' };
  const url = new URL('/internal/strike-brti', origin);
  const response = await fetchImpl(url, {
    method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(2_500),
    headers: { accept: 'application/json', authorization: `Bearer ${token}` },
  });
  if (response.status === 503) return { ok: false, reason: 'unavailable' };
  if (!response.ok) return { ok: false, reason: `http_${response.status}` };
  const body = await response.json();
  return acceptBrtiObservation(body, now(), previous);
}
