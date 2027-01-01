import { reviewMarket } from './advisory';
import { pool } from '@workspace/db';
import { collectIntelligence } from './intelligence';
import { liveCryptoExecutionEnabled } from './identities';
import { persistEvidence } from './persistence';

let timer: NodeJS.Timeout | null = null;
let running = false;
let active = false;

export function startCryptoIntelligenceWorker(intervalMs = 20_000, independent = false): { started: boolean; executionEnabled: boolean } {
  if (running) return { started: true, executionEnabled: liveCryptoExecutionEnabled() };
  running = true;
  const tick = () => {
    if (active) return;
    active = true;
    void collectIntelligence()
      .then((snapshot) => {
        // A public read cannot opt into model usage. Only the standalone service may schedule reviews.
        if (independent) void reviewMarket(pool,snapshot).catch(()=>undefined);
        return persistEvidence(pool,'intelligence',snapshot);
      })
      .catch(() => undefined)
      .finally(() => { active = false; });
  };
  tick();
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
