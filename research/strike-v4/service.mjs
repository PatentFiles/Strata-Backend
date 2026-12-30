import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertRecorderIsolation, captureOnce } from './recorder.mjs';
import { writeQualification } from './qualification.mjs';

function authorized(req, expected) {
  const header = req.headers.authorization ?? '';
  if (!expected || expected.length < 32 || !header.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

// Store only small, completed summaries. Compute age on every request so a
// stalled producer cannot keep the dashboard green with an old snapshot.
export function recorderServer(recorder, brtiWorker, token, now = Date.now) {
  const isolation = assertRecorderIsolation();
  const started = now();
  let capture = null, summary = null, lastError = null, cycles = 0, brti = {};
  brtiWorker.on('message', stats => {
    brti = stats;
    recorder.postMessage({ brtiPollFailures: stats.brtiPollFailures,
      brtiDuplicatesSkipped: stats.brtiDuplicatesSkipped });
  });
  recorder.on('message', value => {
    if (value.kind === 'capture') {
      capture = value;
      cycles++;
    } else if (value.kind === 'report') {
      summary = value;
      lastError = null;
    } else if (value.kind === 'failure') {
      lastError = value.reason;
    }
  });
  return createServer((req, res) => {
    const send = (code, value) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    const url = req.url;
    const time = now();
    const space = capture?.storage ?? { bytes: null, blocks: null, freeBlocks: null };
    if (req.method === 'GET' && url === '/qualification') {
      if (!authorized(req, token)) return send(401, { error: 'Unauthorized' });
      if (!summary || time < summary.atMs || time - summary.atMs > 120_000)
        return send(503, { error: 'qualification_unavailable' });
      return send(200, { ...summary.report, recorderUptimeMs: time - started,
        qualificationAgeMs: time - summary.atMs, cycles, lastError, storage: space,
        storageFreeBytes: space.bytes, recorderErrors: lastError ? 1 : 0,
        brtiCycles: brti.brtiCycles ?? 0, brtiPollFailures: brti.brtiPollFailures ?? 0,
        brtiDuplicatesSkipped: brti.brtiDuplicatesSkipped ?? 0, ...isolation });
    }
    if (req.method !== 'GET' || (url !== '/healthz' && url !== '/health'))
      return send(404, { error: 'not_found', ...isolation });
    const newestMs = capture?.newestMs ?? null;
    const stale = !Number.isFinite(newestMs) || newestMs > time || time - newestMs > 120_000;
    const brtiLive = Number.isFinite(brti.sourceAtMs) && time >= brti.sourceAtMs && time - brti.sourceAtMs <= 3_000;
    const capacityAlert = space.bytes != null && space.bytes < 50_000_000;
    const alerts = [];
    if (stale) alerts.push({ code: 'CAPTURE_STALE', severity: 'error' });
    if (!brtiLive) alerts.push({ code: 'BRTI_STALE', severity: 'error' });
    if (capacityAlert) alerts.push({ code: 'STORAGE_LOW', severity: 'error' });
    if (lastError) alerts.push({ code: 'RECORDER_ERROR', severity: 'error' });
    const state = { files: capture?.files ?? null, bytes: capture?.bytes ?? null, newestMs,
      stale, brti: brtiLive ? 'PRESENT' : 'MISSING', cycles, lastError, role: 'STRIKE_MARKET_RECORDER',
      storage: space, capacityAlert, alerts, ...isolation };
    // Railway checks process liveness. The dashboard gets actual readiness.
    return send(url === '/healthz' || alerts.length === 0 ? 200 : 503, state);
  });
}

async function start() {
  assertRecorderIsolation();
  const root = process.env.STRIKE_RECORDER_ROOT;
  if (!root) throw new Error('recorder_root_required');
  const port = Number(process.env.PORT || 8080);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('recorder_port_invalid');
  if (process.env.STRIKE_RECORDER_ONCE === '1') {
    await captureOnce({ root });
    writeQualification(root);
    return;
  }
  const recorder = new Worker(new URL('./captureWorker.mjs', import.meta.url), { workerData: { root } });
  const brti = new Worker(new URL('./brtiWorker.mjs', import.meta.url), {
    workerData: { root, origin: process.env.STRIKE_BRTI_ORIGIN, token: process.env.STRIKE_BRTI_EXPORT_TOKEN },
  });
  // Do not keep a live-looking service with a dead worker. One supervised
  // process owns both threads and the archive. No overlapping writer retries.
  for (const thread of [recorder, brti]) {
    thread.once('error', () => console.error('recorder_worker_failed'));
    thread.once('exit', () => process.exit(1));
  }
  recorderServer(recorder, brti, process.env.STRIKE_QUALIFICATION_TOKEN).listen(port, '0.0.0.0');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await start();
