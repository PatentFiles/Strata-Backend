import { pool } from '@workspace/db';
import { collectIntelligence } from './intelligence';
import { liveCryptoExecutionEnabled } from './identities';
import { persistEvidence } from './persistence';

let timer: NodeJS.Timeout | null = null;
let running = false;
let generation = 0;
let busy = false;
let overrunReported = false;
function warn(code: string): void {
  try { console.warn(code); } catch { /* Diagnostics must not strand the poller. */ }
}

export function startCryptoIntelligenceWorker(intervalMs = 20_000): { started: boolean; executionEnabled: boolean } {
  if (running) return { started: true, executionEnabled: liveCryptoExecutionEnabled() };
  running = true;
  const session = ++generation;
  const tick = async () => {
    if (!running || session !== generation) return;
    if (busy) {
      if (!overrunReported) warn('crypto_intelligence_poll_still_pending');
      overrunReported = true;
      return;
    }
    busy = true;
    try {
      const snapshot = await collectIntelligence();
      if (running && session === generation) await persistEvidence(pool, 'intelligence', snapshot);
    } catch {
      warn('crypto_intelligence_poll_failed');
    } finally {
      busy = false;
      overrunReported = false;
    }
  };
  void tick();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  return { started: true, executionEnabled: liveCryptoExecutionEnabled() };
}

export function stopCryptoIntelligenceWorker(): void {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
}

export function cryptoWorkerStatus() {
  return { intelligenceRunning: running, liveExecutionEnabled: liveCryptoExecutionEnabled(), executionWorkerStarted: false };
}
