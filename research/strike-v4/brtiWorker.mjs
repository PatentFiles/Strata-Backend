import { parentPort, workerData } from 'node:worker_threads';
import { appendBrtiSample, fetchBrtiObservation } from './brtiConsume.mjs';

const root = workerData?.root;
const origin = workerData?.origin;
const token = workerData?.token;
if (!root) throw new Error('recorder_root_required');

let previous = null;
let brtiCycles = 0;
let brtiPollFailures = 0;
let brtiDuplicatesSkipped = 0;

function publish() {
  parentPort?.postMessage({ brtiCycles, brtiPollFailures, brtiDuplicatesSkipped, sourceAtMs: previous?.sourceAtMs ?? null });
}

async function pollBrti() {
  for (;;) {
    try {
      const read = await fetchBrtiObservation({ origin, token, previous });
      if (read.ok && !read.duplicate) {
        const stored = appendBrtiSample(root, read.observation);
        if (stored.duplicate) brtiDuplicatesSkipped++;
        previous = { sourceAtMs: read.observation.observedMs, priceUsd: read.observation.priceUsd };
      } else if (read.ok) {
        brtiDuplicatesSkipped++;
        previous = { sourceAtMs: read.observation.observedMs, priceUsd: read.observation.priceUsd };
      } else {
        brtiPollFailures++;
      }
      brtiCycles++;
    } catch {
      brtiPollFailures++;
    }
    publish();
    // Keep sampling off the recorder thread. Qualification walks must not
    // delay the 1 Hz publisher long enough to create a two-second gap.
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

void pollBrti();
