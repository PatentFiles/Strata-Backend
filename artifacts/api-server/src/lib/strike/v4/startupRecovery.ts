import { classifyReadinessError } from "../../../../../../scripts/railway-preflight-connect.mjs";

export type StrikeStartupRecoveryEvent = {
  state: "ready" | "retrying" | "failed";
  attempt: number;
  resumed?: number;
  nextRetryInMs?: number;
  stage?: string | null;
  code?: string;
};

type Options = {
  recover: () => Promise<{ resumed: number }>;
  report: (event: StrikeStartupRecoveryEvent) => void;
  schedule?: (callback: () => void, delayMs: number) => () => void;
  random?: () => number;
};

/** A temporary pool rejection during deployment must not permanently strand
 * an already-requested STOP. Each retry reruns the existing durable-owner query;
 * this controller never changes account state, creates START authority, or
 * retries an order. Permanent authentication, TLS and SQL errors stay explicit.
 */
export function startStrikeStartupRecovery(options: Options) {
  const schedule = options.schedule ?? ((callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  });
  const random = options.random ?? Math.random;
  let stopped = false;
  let attempt = 0;
  let cancelTimer: (() => void) | null = null;
  let active: Promise<void> = Promise.resolve();

  const run = () => {
    if (stopped) return;
    cancelTimer = null;
    attempt += 1;
    active = Promise.resolve().then(options.recover).then(({ resumed }) => {
      if (!stopped) options.report({ state: "ready", attempt, resumed });
    }).catch((error: unknown) => {
      if (stopped) return;
      // The shared classifier emits fixed codes only. Raw provider messages,
      // connection URLs, credentials and SQL are never sent to the logger.
      const { retryable, stage, code } = classifyReadinessError(error);
      if (!retryable) {
        options.report({ state: "failed", attempt, stage, code });
        return;
      }
      const base = Math.min(30_000, 2_000 * 2 ** Math.min(attempt - 1, 4));
      const jitter = Math.floor(base * 0.2 * Math.max(0, Math.min(1, random())));
      const nextRetryInMs = Math.min(30_000, base + jitter);
      options.report({ state: "retrying", attempt, stage, code, nextRetryInMs });
      cancelTimer = schedule(run, nextRetryInMs);
    });
  };
  run();
  return {
    /** Cancel queued retries and finish the current read before the normal
     * worker drain. A late successful read cannot restart workers after drain. */
    async stop() {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
      await active;
    },
  };
}
