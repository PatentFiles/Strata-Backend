import { createServer } from 'node:http';
import { readFileSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { assertRecorderIsolation, captureOnce, health } from './recorder.mjs';
import { publicQualification, qualify, writeQualification } from './qualification.mjs';
import { loadDecisionCore } from './decisionCore.mjs';
import { appendBrtiSample, fetchBrtiObservation } from './brtiConsume.mjs';
import { recoverSettlements } from './settlementRecovery.mjs';
import { existsSync, writeFileSync } from 'node:fs';

const forbidden = assertRecorderIsolation();
const root = process.env.STRIKE_RECORDER_ROOT;
if (!root) throw new Error('recorder_root_required');
const port = Number(process.env.PORT || 8080);
if (!Number.isInteger(port) || port <= 0) throw new Error('recorder_port_invalid');

let lastError = null;
let cycles = 0;
let brtiCycles = 0;
let brtiPollFailures = 0;
let brtiDuplicatesSkipped = 0;
let previousBrti = null;
let cachedQualification = null;
let cachedQualificationMs = 0;
const startedAt = Date.now();
try { loadDecisionCore(); } catch (error) {
  lastError = error instanceof Error ? error.message : 'core_unavailable';
}

function authorized(req) {
  const expected = process.env.STRIKE_QUALIFICATION_TOKEN ?? '';
  const header = req.headers.authorization ?? '';
  if (expected.length < 32 || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

function storage() {
  try {
    const stats = statfsSync(root);
    return { bytes: stats.bavail * stats.bsize, blocks: stats.blocks, freeBlocks: stats.bavail };
  } catch {
    return { bytes: null, blocks: null, freeBlocks: null };
  }
}

const server = createServer((req, res) => {
  const url = req.url ?? '';
  if (req.method === 'GET' && url === '/qualification') {
    if (!authorized(req)) {
      res.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const extras = {
      recorderUptimeMs: Date.now() - startedAt,
      cycles,
      brtiCycles,
      brtiPollFailures,
      brtiDuplicatesSkipped,
      lastError,
      storage: storage(),
    };
    const fresh = cachedQualification && Date.now() - cachedQualificationMs < 15_000
      ? cachedQualification : writeQualification(root, extras);
    cachedQualification = fresh;
    cachedQualificationMs = Date.now();
    const report = publicQualification(fresh, extras);
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(report));
    return;
  }
  if (req.method !== 'GET' || (url !== '/healthz' && url !== '/health')) {
    res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'not_found', ...forbidden }));
    return;
  }
  let brti = 'MISSING';
  try {
    const saved = JSON.parse(readFileSync(join(root, 'health.json'), 'utf8'));
    if (saved?.brti === 'PRESENT' || saved?.brti === 'MISSING') brti = saved.brti;
  } catch { /* first cycle has not written health yet */ }
  const space = storage();
  const capacityAlert = space.bytes != null && space.bytes < 50_000_000;
  const state = { ...health(root), brti, cycles, lastError, role: 'STRIKE_MARKET_RECORDER', storage: space, capacityAlert, ...forbidden };
  const code = url === '/healthz' ? 200 : (state.stale || lastError ? 503 : 200);
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(state));
});

server.listen(port, '0.0.0.0');

async function pollBrti() {
  for (;;) {
    try {
      const read = await fetchBrtiObservation({
        origin: process.env.STRIKE_BRTI_ORIGIN,
        token: process.env.STRIKE_BRTI_EXPORT_TOKEN,
        previous: previousBrti,
      });
      if (read.ok && !read.duplicate) {
        const stored = appendBrtiSample(root, read.observation);
        if (stored.duplicate) brtiDuplicatesSkipped++;
        previousBrti = { sourceAtMs: read.observation.observedMs, priceUsd: read.observation.priceUsd };
      } else if (read.ok) {
        brtiDuplicatesSkipped++;
        previousBrti = { sourceAtMs: read.observation.observedMs, priceUsd: read.observation.priceUsd };
      } else {
        brtiPollFailures++;
      }
      brtiCycles++;
    } catch {
      brtiPollFailures++;
      /* missing sample stays missing; the next poll may recover */
    }
    // Poll faster than the 1 Hz publisher. A 1 s poll can miss a sample and
    // leave a 2 s gap, which the frozen model rejects as volatility_history_gap.
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function run() {
  void pollBrti();
  for (;;) {
    try {
      await captureOnce({ root });
      const current = qualify(root);
      const recovered = await recoverSettlements(current.unresolvedTickers ?? []);
      if (recovered.length) {
        const path = join(root, 'recovered-settlements.json');
        const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
        const merged = new Map([...previous, ...recovered].map(row => [row.ticker, row]));
        writeFileSync(path, JSON.stringify([...merged.values()]), { mode: 0o600 });
      }
      cachedQualification = writeQualification(root, { brtiPollFailures, brtiDuplicatesSkipped });
      cachedQualificationMs = Date.now();
      lastError = null;
      cycles++;
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'recorder_failed';
      if (!error?.retry && error?.name !== 'TimeoutError' && error?.cause?.code !== 'ECONNRESET') {
        process.stderr.write(`${lastError}\n`);
      }
    }
    await new Promise(resolve => setTimeout(resolve, 5_000));
  }
}

if (process.env.STRIKE_RECORDER_ONCE === '1') {
  await captureOnce({ root });
  writeQualification(root);
  server.close();
} else {
  void run();
}
