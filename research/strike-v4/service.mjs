import { createServer } from 'node:http';
import { readFileSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { assertRecorderIsolation, captureOnce, health } from './recorder.mjs';
import { syncEvidence } from './evidence.mjs';
import { publicQualification, qualify, writeQualification } from './qualification.mjs';
import { loadDecisionCore } from './decisionCore.mjs';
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
    const space = storage();
    const extras = {
      recorderUptimeMs: Date.now() - startedAt,
      cycles,
      brtiCycles,
      brtiPollFailures,
      brtiDuplicatesSkipped,
      lastError,
      storage: space,
      storageFreeBytes: space.bytes,
      recorderErrors: lastError ? 1 : 0,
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
  const alerts = [];
  if (brti !== 'PRESENT') alerts.push({ code: 'BRTI_STALE', severity: 'error' });
  if (capacityAlert) alerts.push({ code: 'STORAGE_LOW', severity: 'error' });
  if (lastError) alerts.push({ code: 'RECORDER_ERROR', severity: 'error' });
  const state = { ...health(root), brti, cycles, lastError, role: 'STRIKE_MARKET_RECORDER', storage: space, capacityAlert, alerts, ...forbidden };
  const code = url === '/healthz' ? 200 : (state.stale || lastError ? 503 : 200);
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(state));
});

server.listen(port, '0.0.0.0');

function startBrtiWorker(delay = 1_000) {
  // The sampler runs forever. Even a zero exit ends coverage unexpectedly.
  // Keep cumulative diagnostics and retry only after the old thread has exited.
  const previous = { brtiCycles, brtiPollFailures, brtiDuplicatesSkipped };
  const retry = () => {
    brtiPollFailures++;
    console.warn('strike_recorder_brti_worker_unavailable');
    setTimeout(() => startBrtiWorker(Math.min(30_000, delay * 2)), delay);
  };
  let worker;
  try {
    worker = new Worker(new URL('./brtiWorker.mjs', import.meta.url), {
      workerData: {
        root,
        origin: process.env.STRIKE_BRTI_ORIGIN,
        token: process.env.STRIKE_BRTI_EXPORT_TOKEN,
      },
    });
  } catch {
    retry();
    return;
  }
  // An unhandled worker error would terminate the recorder before its exit
  // listener could recover. Do not log exception text or count the exit twice.
  let failed = false;
  worker.on('error', () => { failed = true; });
  worker.on('message', stats => {
    if (failed || !stats || typeof stats !== 'object') return;
    if (Number.isSafeInteger(stats.brtiCycles) && stats.brtiCycles > 0) {
      brtiCycles = previous.brtiCycles + stats.brtiCycles;
      delay = 1_000;
    }
    if (Number.isSafeInteger(stats.brtiPollFailures) && stats.brtiPollFailures >= 0)
      brtiPollFailures = previous.brtiPollFailures + stats.brtiPollFailures;
    if (Number.isSafeInteger(stats.brtiDuplicatesSkipped) && stats.brtiDuplicatesSkipped >= 0)
      brtiDuplicatesSkipped = previous.brtiDuplicatesSkipped + stats.brtiDuplicatesSkipped;
  });
  worker.once('exit', retry);
}

async function run() {
  startBrtiWorker();
  for (;;) {
    try {
      await captureOnce({ root });
      const extras = { brtiPollFailures, brtiDuplicatesSkipped, storageFreeBytes: storage().bytes, lastError, recorderErrors: lastError ? 1 : 0 };
      const current = qualify(root, extras);
      const recovered = await recoverSettlements(current.unresolvedTickers ?? []);
      if (recovered.length) {
        const path = join(root, 'recovered-settlements.json');
        const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
        const merged = new Map([...previous, ...recovered].map(row => [row.ticker, row]));
        writeFileSync(path, JSON.stringify([...merged.values()]), { mode: 0o600 });
      }
      cachedQualification = recovered.length ? writeQualification(root, extras) : current;
      if (!recovered.length) writeFileSync(join(root, 'qualification.json'), JSON.stringify(current), { mode: 0o600 });
      syncEvidence(root, cachedQualification);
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
