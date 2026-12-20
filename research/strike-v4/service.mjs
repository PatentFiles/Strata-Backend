import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertRecorderIsolation, captureOnce, health } from './recorder.mjs';
import { writeQualification } from './qualification.mjs';

const forbidden = assertRecorderIsolation();
const root = process.env.STRIKE_RECORDER_ROOT;
if (!root) throw new Error('recorder_root_required');
const port = Number(process.env.PORT || 8080);
if (!Number.isInteger(port) || port <= 0) throw new Error('recorder_port_invalid');

let lastError = null;
let cycles = 0;

const server = createServer((req, res) => {
  if (req.method !== 'GET' || (req.url !== '/healthz' && req.url !== '/health')) {
    res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: 'not_found', ...forbidden }));
    return;
  }
  let brti = 'MISSING';
  try {
    const saved = JSON.parse(readFileSync(join(root, 'health.json'), 'utf8'));
    if (saved?.brti === 'PRESENT' || saved?.brti === 'MISSING') brti = saved.brti;
  } catch { /* first cycle has not written health yet */ }
  const state = { ...health(root), brti, cycles, lastError, role: 'STRIKE_MARKET_RECORDER', ...forbidden };
  const code = req.url === '/healthz' ? 200 : (state.stale || lastError ? 503 : 200);
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(state));
});

server.listen(port, '0.0.0.0');

async function run() {
  for (;;) {
    try {
      await captureOnce({ root });
      writeQualification(root);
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
