import { pool } from '@workspace/db';
import { collectIntelligence } from './intelligence';
import { liveCryptoExecutionEnabled } from './identities';
import { persistEvidence } from './persistence';

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startCryptoIntelligenceWorker(intervalMs = 20_000): { started: boolean; executionEnabled: boolean } {
  if (running) return { started: true, executionEnabled: liveCryptoExecutionEnabled() };
  running = true;
  const tick = () => {
    void collectIntelligence().then((snapshot) => persistEvidence(pool, 'intelligence', snapshot)).catch(() => undefined);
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
