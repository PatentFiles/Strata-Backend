import { strikeExecutionAuthorized } from "./activation";

type WorkerState = { holder: string; fence: number; running: boolean };

let state: WorkerState | null = null;

/** Starts only when execution is authorized. Production stays stopped while the flag is unset. */
export function startStrikeWorker(holder = "strike-worker", env: NodeJS.ProcessEnv = process.env) {
  if (!strikeExecutionAuthorized(env)) {
    return { started: false as const, reason: "STRIKE_LIVE_DISABLED", workerStarted: false as const };
  }
  if (state?.running) return { started: false as const, reason: "STRIKE_WORKER_ALREADY_RUNNING", workerStarted: true as const, fence: state.fence };
  const fence = (state?.fence ?? 0) + 1;
  state = { holder, fence, running: true };
  return { started: true as const, reason: "STRIKE_WORKER_STARTED", workerStarted: true as const, fence, holder };
}

export function stopStrikeWorker(holder = "strike-worker") {
  if (!state?.running || state.holder !== holder) return { stopped: true as const, workerStarted: false as const };
  state = { ...state, running: false };
  return { stopped: true as const, workerStarted: false as const, fence: state.fence };
}

export function strikeWorkerState() {
  return state;
}

export function startStrikeRuntimeIfAuthorized(env: NodeJS.ProcessEnv = process.env) {
  const started = startStrikeWorker("strike-worker", env);
  if (!started.started) return { ...started, ordersSubmitted: 0 as const, mode: "DISABLED" as const };
  // Authorization starts the worker fence only. Market ingestion and order
  // submission stay outside process startup and remain separately gated.
  return { ...started, ordersSubmitted: 0 as const, mode: "AUTHORIZED_IDLE" as const };
}
