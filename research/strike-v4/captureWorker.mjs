// All blocking archive IO stays in this single writer. The HTTP thread
// never traverses the volume, even when a qualification client connects.
import { parentPort, workerData } from 'node:worker_threads';
import { existsSync, readFileSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertRecorderIsolation, captureOnce } from './recorder.mjs';
import { publicQualification, qualify, writeQualification } from './qualification.mjs';
import { recoverSettlements } from './settlementRecovery.mjs';
import { syncEvidence } from './evidence.mjs';

assertRecorderIsolation();
const root = workerData?.root;
if (!root || !parentPort) throw new Error('recorder_context_required');
let brtiPollFailures = 0, brtiDuplicatesSkipped = 0;
parentPort.on('message', stats => {
  brtiPollFailures = stats.brtiPollFailures;
  brtiDuplicatesSkipped = stats.brtiDuplicatesSkipped;
});

function storage() {
  const s = statfsSync(root);
  return { bytes: s.bavail * s.bsize, blocks: s.blocks, freeBlocks: s.bavail };
}

for (;;) {
  let phase = 'capture';
  try {
    const stored = await captureOnce({ root });
    const space = storage();
    // A duplicate or a qualification output must not advance capture time.
    const newestMs = Math.floor(statSync(stored.path).mtimeMs);
    parentPort.postMessage({ kind: 'capture', newestMs, files: stored.health.files,
      bytes: stored.health.bytes, storage: space, missing: stored.health.missing ?? null });
    phase = 'qualification';
    const extras = { brtiPollFailures, brtiDuplicatesSkipped, storageFreeBytes: space.bytes,
      lastError: null, recorderErrors: 0 };
    const current = qualify(root, extras);
    const recovered = await recoverSettlements(current.unresolvedTickers ?? []);
    if (recovered.length) {
      const path = join(root, 'recovered-settlements.json');
      const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
      const merged = new Map([...previous, ...recovered].map(row => [row.ticker, row]));
      writeFileSync(path, JSON.stringify([...merged.values()]), { mode: 0o600 });
    }
    const result = recovered.length ? writeQualification(root, extras) : current;
    if (!recovered.length) writeFileSync(join(root, 'qualification.json'), JSON.stringify(current), { mode: 0o600 });
    syncEvidence(root, result);
    parentPort.postMessage({ kind: 'report', atMs: Date.now(), report: publicQualification(result) });
  } catch (error) {
    // Never return paths, upstream bodies, or credential-bearing errors.
    const code = /^http_[0-9]{3}$/.test(error?.message) ? error.message :
      error?.name === 'TimeoutError' ? 'timeout' : 'failed';
    parentPort.postMessage({ kind: 'failure', reason: phase + '_' + code });
  }
  await new Promise(resolve => setTimeout(resolve, 5_000));
}
