import type { FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { strikeExecutionAuthorized, strikeOwnerAllowed } from "./activation";
import { evaluate, type Snapshot } from "./engine";
import { PostgresStrikeCustody } from "./postgresCustody";
import { recoverStrikePostgresDispatch, runStrikePostgresCycle } from "./postgresRuntime";
import { PARAMETER_HASH, STRIKE } from "./spec";

type WorkerState = { holder: string; fence: number; running: boolean; cycles: number; lastReason: string };

let state: WorkerState | null = null;
let loop: Promise<void> | null = null;

export type StrikeWorkerAccount = { accountId: string; ownerId: string; policyHash: string };

export type StrikeWorkerObservation =
  | { ok: true; snapshot: Snapshot | null; implementationHash: string; fees: FeeEvidence; exchange: Exchange; identity: Identity; marketFinal: boolean }
  | { ok: false; reason: string; market: string | null };

export type StrikeWorkerHost = {
  now(): number;
  accounts(): Promise<StrikeWorkerAccount[]>;
  custody(account: StrikeWorkerAccount): PostgresStrikeCustody;
  observe(account: StrikeWorkerAccount, nowMs: number): Promise<StrikeWorkerObservation>;
  settle(account: StrikeWorkerAccount, custody: PostgresStrikeCustody, observation: Extract<StrikeWorkerObservation, { ok: true }>): Promise<string>;
};

/** Starts only when execution is authorized. Production stays stopped while the flag is unset. */
export function startStrikeWorker(holder = "strike-worker", env: NodeJS.ProcessEnv = process.env) {
  if (!strikeExecutionAuthorized(env)) {
    return { started: false as const, reason: "STRIKE_LIVE_DISABLED", workerStarted: false as const };
  }
  if (state?.running) return { started: false as const, reason: "STRIKE_WORKER_ALREADY_RUNNING", workerStarted: true as const, fence: state.fence };
  const fence = (state?.fence ?? 0) + 1;
  state = { holder, fence, running: true, cycles: 0, lastReason: "STRIKE_WORKER_STARTED" };
  return { started: true as const, reason: "STRIKE_WORKER_STARTED", workerStarted: true as const, fence, holder };
}

export function stopStrikeWorker(holder = "strike-worker") {
  if (!state?.running || state.holder !== holder) return { stopped: true as const, workerStarted: false as const };
  state = { ...state, running: false, lastReason: "STRIKE_WORKER_STOPPED" };
  return { stopped: true as const, workerStarted: false as const, fence: state.fence };
}

export function strikeWorkerState() {
  return state;
}

async function prepareSnapshot(custody: PostgresStrikeCustody, snapshot: Snapshot, nowMs: number) {
  const account = await custody.ledger.readAccount();
  const held = await custody.held();
  const next = structuredClone(snapshot);
  next.risk.observedMs = nowMs;
  next.risk.receivedMs = nowMs;
  next.risk.cash = String(account.cash_micros);
  next.risk.equity = String(account.cash_micros);
  next.risk.reserved = String(account.reserved_micros);
  next.risk.stop = account.execution_enabled !== true || snapshot.risk.stop === true;
  next.risk.kill = account.kill_switch === true;
  next.risk.unresolved = (await custody.unresolved()) ? 1 : 0;
  next.risk.reconciled = next.risk.unresolved === 0;
  next.risk.held = held ? {
    ...next.scope, strategyId: STRIKE.id, parameterHash: PARAMETER_HASH, market: held.market,
    side: held.side, centicontracts: Number(held.quantity_hundredths),
  } : null;
  next.risk.marketRisk = held ? next.risk.marketRisk === "0" ? "1000000" : next.risk.marketRisk : "0";
  return { snapshot: next, parentId: held?.id ?? null, kill: next.risk.kill, stop: next.risk.stop };
}

/** One continuous cycle: recover, ingest, evaluate, reserve, dispatch, reconcile or settle.
 * Missing BRTI or books abstain. The same client order id is never resubmitted. */
export async function runStrikeWorkerCycle(host: StrikeWorkerHost, env: NodeJS.ProcessEnv = process.env): Promise<{
  reason: string; ordersSubmitted: number; accounts: number;
}> {
  if (!strikeExecutionAuthorized(env)) return { reason: "STRIKE_LIVE_DISABLED", ordersSubmitted: 0, accounts: 0 };
  const accounts = await host.accounts();
  let ordersSubmitted = 0;
  let reason = accounts.length ? "NO_ACTION" : "NO_SELECTED_ACCOUNT";
  for (const account of accounts) {
    if (!strikeOwnerAllowed(account.ownerId, env)) {
      reason = "OWNER_NOT_ALLOWED";
      continue;
    }
    const custody = host.custody(account);
    try {
      if (!custody.holder || !custody.fence) await custody.claimFence("strike-worker");
    } catch {
      reason = "STRIKE_FENCE_UNAVAILABLE";
      continue;
    }
    let observation: StrikeWorkerObservation;
    try {
      observation = await host.observe(account, host.now());
    } catch {
      reason = "MARKET_UNAVAILABLE";
      continue;
    }
    if (!observation.ok) {
      reason = observation.reason;
      continue;
    }
    const open = await custody.unresolved();
    if (open) {
      const recovered = await recoverStrikePostgresDispatch({
        custody, exchange: observation.exchange, identity: observation.identity, nowMs: host.now(), env,
      });
      reason = recovered.reason;
      continue;
    }
    if (observation.marketFinal) {
      reason = await host.settle(account, custody, observation);
      continue;
    }
    if (!observation.snapshot) {
      reason = "INVALID_EVIDENCE";
      continue;
    }
    const prepared = await prepareSnapshot(custody, observation.snapshot, host.now());
    if (prepared.kill) {
      reason = "KILL";
      continue;
    }
    let decision;
    try {
      decision = evaluate(prepared.snapshot, observation.implementationHash);
    } catch {
      reason = "INVALID_EVIDENCE";
      continue;
    }
    if (!decision.intent) {
      reason = "NO_INTENT";
      continue;
    }
    if (prepared.stop && decision.intent.action === "BUY") {
      reason = "STOP";
      continue;
    }
    const result = await runStrikePostgresCycle({
      snapshot: prepared.snapshot, implementationHash: observation.implementationHash, custody,
      exchange: observation.exchange, identity: observation.identity, fees: observation.fees,
      parentId: prepared.parentId, nowMs: host.now(), env,
    });
    ordersSubmitted += result.ordersSubmitted;
    reason = result.reason;
  }
  if (state) state = { ...state, cycles: state.cycles + 1, lastReason: reason };
  return { reason, ordersSubmitted, accounts: accounts.length };
}

export async function runStrikeWorkerLoop(host: StrikeWorkerHost, options: {
  env?: NodeJS.ProcessEnv; intervalMs?: number; maxCycles?: number;
} = {}) {
  const env = options.env ?? process.env;
  const intervalMs = options.intervalMs ?? 1_000;
  const maxCycles = options.maxCycles ?? Number.POSITIVE_INFINITY;
  let cycles = 0;
  while (state?.running && cycles < maxCycles && strikeExecutionAuthorized(env)) {
    try {
      await runStrikeWorkerCycle(host, env);
    } catch {
      // One failed cycle must not stop continuous evaluation of later markets.
    }
    cycles++;
    if (cycles < maxCycles && state?.running) await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  return { cycles, ordersSubmitted: 0 as const };
}

export function startStrikeRuntimeIfAuthorized(env: NodeJS.ProcessEnv = process.env, host?: StrikeWorkerHost) {
  const started = startStrikeWorker("strike-worker", env);
  if (!started.started) return { ...started, ordersSubmitted: 0 as const, mode: "DISABLED" as const };
  if (!loop) {
    loop = (host
      ? runStrikeWorkerLoop(host, { env })
      : import("./productionHost").then(({ createProductionStrikeHost }) => runStrikeWorkerLoop(createProductionStrikeHost(env), { env }))
    ).then(() => undefined).finally(() => { loop = null; });
  }
  // Authorization starts continuous evaluation. Production live execution stays
  // separately gated and does not reach this path while the flag is unset.
  return { ...started, ordersSubmitted: 0 as const, mode: "AUTHORIZED_RUNNING" as const };
}
