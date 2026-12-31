import type { FeeEvidence } from "../../warren-value/v3/fees";
import type { Exchange, Identity } from "../../v13-production/types";
import { strikeExecutionAuthorized, strikeOwnerAllowed } from "./activation";
import { evaluate, type Snapshot } from "./engine";
import { PostgresStrikeCustody, type StrikeEconomicEvidence } from "./postgresCustody";
import { recoverStrikePostgresDispatch, runStrikePostgresCycle } from "./postgresRuntime";
import { intelligence } from "./market";
import { StrikeHistoryReadError, strikeHistoryFailureFacts } from "./historyReadError";
import { strikeRiskClockRefusalFacts } from "./riskClock";
import {stakeFloorReached} from "./stakeBudget";
import {
  heartbeatStrikeLease, noteStrikeAccountMonitor, persistStrikeLiveDecision, strikeDecisionOutcome, strikeReasonCode,
} from "./strikeLiveDecision";
import { PARAMETER_HASH, STRIKE } from "./spec";
import { recoveryObservationRecorder } from "./recoveryObservationRecorder";
const recoveryRecords = recoveryObservationRecorder();

type WorkerState = { holder: string; fence: number; running: boolean; cycles: number; lastReason: string };

let state: WorkerState | null = null;
let loop: Promise<void> | null = null;

export type StrikeWorkerAccount = { accountId: string; ownerId: string; policyHash: string };

export type StrikeWorkerObservation =
  | { ok: true; snapshot: Snapshot | null; implementationHash: string; fees: FeeEvidence; exchange: Exchange; identity: Identity; marketFinal: boolean; settlementTarget?: { market: string; intentId: string }; economicEvidence?: StrikeEconomicEvidence }
  | { ok: false; reason: string; market: string | null; facts?: Record<string, number | string | boolean | null> };

export type StrikeWorkerHost = {
  now(): number;
  // Only used when market evidence is unavailable and a dispatched order
  // already exists. No quote or strategy may be evaluated through this hook.
  recoverySource?(account: StrikeWorkerAccount): Promise<{ exchange: Exchange; identity: Identity } | null>;
  accounts(): Promise<StrikeWorkerAccount[]>;
  custody(account: StrikeWorkerAccount): PostgresStrikeCustody;
  recoverAccount?(account: StrikeWorkerAccount, custody: PostgresStrikeCustody): Promise<{
    reason: string; facts?: Record<string, number | string | boolean | null>;
  } | null>;
  completeStop?(account: StrikeWorkerAccount, custody: PostgresStrikeCustody): Promise<boolean>;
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

async function prepareSnapshot(custody: PostgresStrikeCustody, snapshot: Snapshot, clock: () => number) {
  // These are the actual projection-read bounds, not the signed reconciliation
  // timestamp. Include all awaited reads so slow evidence cannot look fresh.
  const observedMs = clock();
  const account = await custody.ledger.readAccount();
  const held = await custody.held();
  const unresolved = await custody.unresolved();
  const receivedMs = clock();
  const next = structuredClone(snapshot);
  next.risk.observedMs = observedMs;
  next.risk.receivedMs = receivedMs;
  next.risk.cash = String(account.cash_micros);
  next.risk.equity = String(account.cash_micros);
  next.risk.reserved = String(account.reserved_micros);
  next.risk.stop = account.execution_enabled !== true || snapshot.risk.stop === true;
  next.risk.kill = account.kill_switch === true;
  next.risk.unresolved = unresolved ? 1 : 0;
  next.risk.reconciled = next.risk.unresolved === 0;
  next.risk.held = held ? {
    ...next.scope, strategyId: STRIKE.id, parameterHash: PARAMETER_HASH, market: held.market,
    side: held.side, centicontracts: Number(held.quantity_hundredths),
    ...(held.basis_micros != null ? { basisMicros: held.basis_micros } : {}),
  } : null;
  next.risk.marketRisk = held ? next.risk.marketRisk === "0" ? "1000000" : next.risk.marketRisk : "0";
  return { snapshot: next, parentId: held?.id ?? null, kill: next.risk.kill, stop: next.risk.stop };
}

function directionOf(side: string | null | undefined): "UP" | "DOWN" | "NONE" {
  return side === "YES" ? "UP" : side === "NO" ? "DOWN" : "NONE";
}

async function record(account: StrikeWorkerAccount, input: {
  nowMs: number; reason: string; market?: string | null; snapshot?: Snapshot | null;
  evaluation?: ReturnType<typeof evaluate> | null; stage?: "OBSERVATION" | "ENTRY_GATE" | "PREPARE" | "DISPATCH";
  orderId?: string | null; intentId?: string | null; fillStatus?: string | null; settlementStatus?: string | null;
  facts?: Record<string, number | string | boolean | null>;
  phase: "SCHEDULED" | "EVALUATING" | "AWAITING_MARKET_DATA" | "RECOVERING" | "STALE" | "STOPPED" | "ERROR";
  evaluated: boolean; env: NodeJS.ProcessEnv;
}) {
  const outcome = strikeDecisionOutcome(input.reason, Boolean(input.evaluation?.intent) && input.stage !== "DISPATCH");
  const qualified = Boolean(input.evaluation?.intent) || ["RECONCILED", "RECOVERED", "SETTLED", "ACK_UNKNOWN"].includes(input.reason);
  const recoveryDispatch = input.stage === "DISPATCH" && input.phase === "RECOVERING";
  const recordedOutcome = input.stage === "DISPATCH" && input.reason === "BOOK_EXPIRED_BEFORE_SEND"
    ? "BLOCKED" : input.reason === "RECONCILIATION_PENDING" ? "PASS" : recoveryDispatch
    ? (["RECOVERED", "RECONCILED"].includes(input.reason) ? "QUALIFIED" : "ERROR")
    : input.stage === "DISPATCH" ? (input.reason === "ACK_UNKNOWN" ? "ERROR" : "QUALIFIED")
    : qualified && input.evaluated ? "QUALIFIED" : outcome;
  noteStrikeAccountMonitor({
    ownerId: account.ownerId, accountId: account.accountId, phase: input.phase, reason: input.reason,
    outcome: recordedOutcome, evaluated: input.evaluated, nowMs: input.nowMs,
  });
  const recoveryRecord = recoveryRecords({
    key: account.ownerId + ":" + account.accountId, nowMs: input.nowMs,
    reason: input.reason, phase: input.phase, market: input.market ?? null,
    coalesce: !input.evaluated && (!input.stage || input.stage === "OBSERVATION") &&
      ["ACCOUNT_RECONCILIATION_PENDING", "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE",
        "ACCOUNT_HOLD", "HISTORY_INCOMPLETE", "RECONCILIATION_PENDING"].includes(input.reason),
    facts: input.facts,
  });
  try { if (recoveryRecord.persist) await persistStrikeLiveDecision({
    accountId: account.accountId, ownerId: account.ownerId, policyHash: account.policyHash,
    observedAtMs: input.nowMs, stage: input.stage ?? "OBSERVATION", outcome: recordedOutcome,
    reason: input.reason, market: input.market ?? input.evaluation?.estimate.market ?? null,
    direction: directionOf(input.evaluation?.intent?.side ?? (input.evaluation?.observation.action === "ABSTAIN" ? null : input.evaluation?.observation.action)),
    signal: recordedOutcome === "QUALIFIED" ? (input.evaluation?.intent?.action === "SELL" ? "EXIT" : "CONFIRM") : "PASS",
    snapshot: input.snapshot ?? null, evaluation: input.evaluation ?? null,
    orderId: input.orderId ?? null, intentId: input.intentId ?? null,
    fillStatus: input.fillStatus ?? null, settlementStatus: input.settlementStatus ?? null,
    facts: recoveryRecord.facts,
  }, input.env); } finally {
  try {
    const { pool } = await import("@workspace/db");
    await heartbeatStrikeLease(pool, account.ownerId, account.accountId);
  } catch {
    // Isolated unit tests may evaluate without a database. Production still heartbeats.
  }
  }
}

async function recordRecovery(account: StrikeWorkerAccount, custody: PostgresStrikeCustody,
  host: StrikeWorkerHost, observation: {exchange: Exchange; identity: Identity}, env: NodeJS.ProcessEnv,
  open: NonNullable<Awaited<ReturnType<PostgresStrikeCustody["unresolved"]>>>,
  currentMarket: string | null, snapshot: Snapshot | null, valuation: Record<string, number | string>) {
  const recovered = await recoverStrikePostgresDispatch({
    custody, exchange: observation.exchange, identity: observation.identity, nowMs: host.now(), now: () => host.now(), env,
    currentMarket: currentMarket,
  });
  const reason = recovered.reason;
  const recoveryFacts = {
    currentEvaluatedMarket: currentMarket,
    recoveryMarket: recovered.recoveryMarket,
    recoveryIntentId: recovered.intentId,
    originalClientOrderId: recovered.clientOrderId,
    originalIntentCreatedAtMs: recovered.createdAtMs,
    originalStrategyId: open.decision?.strategyId ?? "legacy-unresolved-intent",
    recoveryStatus: recovered.reason,
    recoveryClassification: recovered.classification,
    lastExchangeLookupAtMs: recovered.lastLookupAtMs,
    exchangeLookupResult: recovered.lookupResult,
    reservationAmountMicros: recovered.reservedMicros,
    recoveryAttemptCount: recovered.attempts,
    nextRetryAtMs: recovered.nextRetryAtMs,
    executionRestriction: recovered.reason,
    submittedOrdersAreRecovery: false,
  };
  await record(account, {
    nowMs: host.now(), reason: "RECONCILIATION_PENDING", snapshot,
    market: currentMarket ?? recovered.recoveryMarket, phase: "RECOVERING", evaluated: false, env, facts: { ...recoveryFacts, ...valuation },
  });
  if (!recovered.lookupSkipped) {
    await record(account, {
      nowMs: host.now(), reason, market: currentMarket ?? recovered.recoveryMarket, snapshot,
      stage: "DISPATCH", intentId: recovered.intentId, phase: "RECOVERING", evaluated: true, env,
      fillStatus: recovered.reconciled ? "RECONCILED" : "UNKNOWN", facts: recoveryFacts,
    });
  }
  return reason;
}

/** One continuous cycle: recover, ingest, evaluate, reserve, dispatch, reconcile or settle.
 * Missing BRTI or books abstain. The same client order id is never resubmitted. */
export async function runStrikeWorkerCycle(host: StrikeWorkerHost, env: NodeJS.ProcessEnv = process.env): Promise<{
  reason: string; ordersSubmitted: number; accounts: number; nearEdge?: true;
}> {
  if (!strikeExecutionAuthorized(env)) return { reason: "STRIKE_LIVE_DISABLED", ordersSubmitted: 0, accounts: 0 };
  const accounts = await host.accounts();
  let nearEdge = false;
  let ordersSubmitted = 0;
  let reason = accounts.length ? "NO_ACTION" : "NO_SELECTED_ACCOUNT";
  for (const account of accounts) {
    try {
    if (!strikeOwnerAllowed(account.ownerId, env)) {
      reason = "OWNER_NOT_ALLOWED";
      await record(account, { nowMs: host.now(), reason, phase: "ERROR", evaluated: false, env });
      continue;
    }
    const custody = host.custody(account);
    // Account recovery and the final STOP read precede signal/market handling.
    // A temporary fill-history hold must not wait for another qualified entry.
    const recovery = await host.recoverAccount?.(account, custody);
    if (recovery) {
      reason = recovery.reason;
      await record(account, { nowMs: host.now(), reason, facts: recovery.facts,
        phase: "RECOVERING", evaluated: false, env });
      continue;
    }
    // A completed protective STOP must release even when market data is missing.
    // This checks durable exposure under the same locks as order dispatch.
    if (await host.completeStop?.(account, custody)) {
      reason = "STOP_COMPLETED";
      await record(account, { nowMs: host.now(), reason, phase: "STOPPED", evaluated: false, env });
      continue;
    }
    try {
      if (!custody.holder || !custody.fence) await custody.claimFence("strike-worker");
    } catch {
      reason = "STRIKE_FENCE_UNAVAILABLE";
      await record(account, { nowMs: host.now(), reason, phase: "ERROR", evaluated: false, env });
      continue;
    }
    let observation: StrikeWorkerObservation;
    try {
      observation = await host.observe(account, host.now());
    } catch {
      reason = "MARKET_UNAVAILABLE";
      await record(account, { nowMs: host.now(), reason, phase: "AWAITING_MARKET_DATA", evaluated: false, env });
      continue;
    }
    if (!observation.ok) {
      reason = observation.reason;
      await record(account, {
        nowMs: host.now(), reason, market: observation.market, facts: observation.facts,
        phase: reason === "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE" ? "RECOVERING" : "AWAITING_MARKET_DATA", evaluated: false, env,
      });
      // A missing quote cannot authorize a new entry or exit. It must not
      // strand a submitted order either. Preserve the refusal above and use
      // the same account fence, attempt budget and signed lookups as usual.
      if (host.recoverySource && ["BOOK_LIQUIDITY_UNAVAILABLE", "BOOK_UNAVAILABLE",
        "MARKET_UNAVAILABLE", "MARKET_ROLLOVER_PENDING", "BRTI_STALE", "BRTI_UNAVAILABLE",
        "WARMING_UP", "HISTORY_INCOMPLETE"].includes(reason)) {
        const pending = await custody.unresolved();
        if (pending && (pending.state === "DISPATCHED" || pending.state === "UNKNOWN") &&
          !(await custody.ledger.readAccount()).kill_switch) {
          const source = await host.recoverySource(account);
          if (source) reason = await recordRecovery(account, custody, host, source, env, pending,
            observation.market, null, { marketDataState: "UNAVAILABLE_DURING_RECOVERY", refusalReason: observation.reason });
        }
      }
      continue;
    }
    if (observation.marketFinal) {
      let facts: Record<string, number|string|boolean|null> | undefined;
      try {
        reason = await host.settle(account, custody, observation);
      } catch (error) {
        // Route a refused signed snapshot through the same bounded recovery
        // path as the next account read. Keep real ledger errors visible.
        if (!(error instanceof StrikeHistoryReadError)) throw error;
        reason = "SIGNED_ACCOUNT_EVIDENCE_UNAVAILABLE";
        facts = {...strikeHistoryFailureFacts(error), refusalStage:"SETTLEMENT"};
      }
      await record(account, {
        nowMs: host.now(), reason, market: observation.settlementTarget?.market ?? observation.snapshot?.market.settlement.market ?? null,
        intentId: observation.settlementTarget?.intentId,
        snapshot: observation.snapshot, phase: reason === "SETTLED" ? "EVALUATING" : "RECOVERING",
        evaluated: reason === "SETTLED", env, settlementStatus: reason, facts,
      });
      continue;
    }
    if (!observation.snapshot) {
      reason = "INVALID_EVIDENCE";
      await record(account, { nowMs: host.now(), reason, phase: "ERROR", evaluated: false, env });
      continue;
    }
    const prepared = await prepareSnapshot(custody, observation.snapshot, () => host.now());
    if (prepared.kill) {
      reason = "KILL";
      await record(account, {
        nowMs: host.now(), reason, snapshot: prepared.snapshot, market: prepared.snapshot.market.settlement.market,
        phase: "ERROR", evaluated: true, env,
      });
      continue;
    }
    const open = await custody.unresolved();
    // Owner chooses a fee-inclusive MAXIMUM stake. When a flat reconciled
    // account cannot fund that maximum, automatically STOP/DISARM rather than
    // silently betting a smaller amount or generating an endless no-budget loop.
    if (BigInt(prepared.snapshot.risk.stakeLimit) > 0n &&
        stakeFloorReached({cashMicros:prepared.snapshot.risk.cash,
          reservedMicros:prepared.snapshot.risk.reserved,
          approvedStakeMicros:prepared.snapshot.risk.stakeLimit,
          heldPosition:Boolean(prepared.parentId),unresolvedIntent:Boolean(open)})) {
      const {stopStrikeWhenStakeExhausted}=await import("./ownerSession");
      const stopped=await stopStrikeWhenStakeExhausted(custody.pool,account.ownerId,account.accountId);
      reason=stopped?"STAKE_EXHAUSTED_AUTO_DISARMED":"STAKE_EXHAUSTION_STOP_UNVERIFIED";
      await record(account,{nowMs:host.now(),reason,snapshot:prepared.snapshot,
        market:prepared.snapshot.market.settlement.market,
        phase:stopped?"STOPPED":"ERROR",evaluated:false,env});
      continue;
    }
    // settlement.nowMs is the decision clock, not a provider timestamp. Move it
    // after the risk reads while preserving every market, book, fee and other
    // evidence timestamp, so the existing age checks still see real latency.
    // The same coherent snapshot is also used by the dispatch reevaluation.
    prepared.snapshot.market.settlement.nowMs = host.now();
    if (open) {
      // Reconcile before attempting any new evaluation. Quote expiry may
      // invalidate the forecast but must not postpone signed order recovery.
      const currentMarket = prepared.snapshot.market.settlement.market;
      const valuation: Record<string, number | string> = {};
      try {
        const m = intelligence(prepared.snapshot.market);
        Object.assign(valuation, {
          yesProbability:m.yesProbability, noProbability:m.noProbability, modelUncertainty:m.uncertainty,
          executableYesPriceMicros:m.yesAskMicros, executableNoPriceMicros:m.noAskMicros,
          evaluationAtMs:prepared.snapshot.market.settlement.nowMs,
        });
      } catch { valuation.marketDataState = "UNAVAILABLE_DURING_RECOVERY"; }
      reason = await recordRecovery(account, custody, host, observation, env, open, currentMarket,
        prepared.snapshot, valuation);
      continue;
    }
    const evaluationSnapshot = structuredClone(prepared.snapshot);
    let decision;
    try {
      decision = evaluate(evaluationSnapshot, observation.implementationHash);
      const { noteStrikeMarketContext } = await import("./liveBrtiBuffer");
      noteStrikeMarketContext({
        market: decision.estimate.market, evaluating: true, rejection: decision.intent ? null : decision.observation.reason,
        quantitativeSuccessAtMs: host.now(), probability: true, workerCycleAtMs: host.now(),
      });
    } catch (error) {
      reason = error instanceof Error && error.message.startsWith("strike_") ? error.message.slice(7).toUpperCase() : "INVALID_EVIDENCE";
      await record(account, {
        nowMs: host.now(), reason, snapshot: prepared.snapshot, market: prepared.snapshot.market.settlement.market,
        phase: "ERROR", evaluated: false, env,
        facts: reason === "RISK_UNVERIFIED" ? strikeRiskClockRefusalFacts(evaluationSnapshot) : undefined,
      });
      continue;
    }
    if (!decision.intent) {
      reason = decision.observation.reason;
      await record(account, {
        nowMs: host.now(), reason, snapshot: prepared.snapshot, evaluation: decision,
        market: decision.estimate.market, phase: "EVALUATING", evaluated: true, env,
      });
      nearEdge = accounts.length === 1 && decision.nearEdge;
      continue;
    }
    if (prepared.stop && decision.intent.action === "BUY") {
      reason = "STOP";
      await record(account, {
        nowMs: host.now(), reason, snapshot: prepared.snapshot, evaluation: decision,
        market: decision.estimate.market, phase: "EVALUATING", evaluated: true, env,
      });
      continue;
    }
    const result = await runStrikePostgresCycle({
      snapshot: prepared.snapshot, implementationHash: observation.implementationHash, custody,
      exchange: observation.exchange, identity: observation.identity, fees: observation.fees,
      parentId: prepared.parentId, nowMs: host.now(), now: () => host.now(), economicEvidence: observation.economicEvidence, env,
    });
    ordersSubmitted += result.ordersSubmitted;
    reason = result.reason;
    const expiredUnsent = reason === "BOOK_EXPIRED_BEFORE_SEND" && !result.submitted &&
      !result.reserved && !result.dispatched && result.ordersSubmitted === 0;
    if (expiredUnsent && accounts.length === 1) nearEdge = true;
    let orderId: string | null = null;
    let fillStatus = result.reconciled ? "RECONCILED" : result.submitted ? "SUBMITTED" : "NOT_SUBMITTED";
    if (result.intentId) {
      try {
        const intent = await custody.intent(result.intentId);
        orderId = intent?.exchange_order_id ?? null;
        const filled = intent ? Number(intent.filled_hundredths) : 0;
        const requested = decision.intent.centicontracts;
        if (intent && Number.isFinite(filled) && filled > 0 && filled < requested) fillStatus = "PARTIAL";
        else if (intent && Number.isFinite(filled) && filled >= requested && requested > 0) fillStatus = "FILLED";
        else if (result.reconciled) fillStatus = "ACKNOWLEDGED";
      } catch {
        // Fill evidence is observational. A missing intent row must not stop evaluation.
      }
    }
    await record(account, {
      nowMs: host.now(), reason: decision.observation.reason, snapshot: prepared.snapshot, evaluation: decision,
      market: decision.estimate.market, phase: "EVALUATING", evaluated: true, env, intentId: result.intentId, orderId,
    });
    await record(account, {
      nowMs: host.now(), reason, snapshot: prepared.snapshot, evaluation: decision, market: decision.estimate.market,
      stage: "DISPATCH", phase: result.reconciled || expiredUnsent ? "EVALUATING" : "RECOVERING", evaluated: true, env, intentId: result.intentId, orderId, fillStatus,
      facts: expiredUnsent ? { refusalStage: "PRE_SUBMIT", refusalReason: reason } :
        result.reconciliationReason ? { refusalStage: "POST_SUBMIT_RECONCILIATION", refusalReason: result.reconciliationReason } : undefined,
    });
    } catch (error) {
      // Isolate failures to this account; another owner must still be served.
      const code = error && typeof error === "object" && "code" in error ? error.code : null;
      const sqlState = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
      const failure = error instanceof Error && /^[a-z][a-z0-9_]{0,127}$/.test(error.message)
        ? error.message : "account_cycle_failed";
      reason = "STRIKE_CYCLE_FAILED";
      console.error(JSON.stringify({ event: "strike_account_cycle_failed", accountId: account.accountId, sqlState, reason: failure }));
      try {
        await record(account, { nowMs: host.now(), reason, phase: "ERROR", evaluated: false, env,
          facts: { refusalStage: "ACCOUNT_CYCLE", refusalReason: sqlState ? "DATABASE_" + sqlState : failure } });
      } catch {
        // A telemetry outage does not prevent the next owner from being served.
      }
    }
  }
  if (state) state = { ...state, cycles: state.cycles + 1, lastReason: reason };
  return { reason, ordersSubmitted, accounts: accounts.length, ...(nearEdge ? { nearEdge: true as const } : {}) };
}

/** Shorten one idle wait only. No queued orders or cached decisions.
 * The next iteration rediscovers authorized accounts and does all recovery,
 * book, BRTI, fee, risk and custody checks through the normal path. */
export function strikeNextWait(interval: number, started: number, finished: number, lastFast: number | null,
  cycle: Awaited<ReturnType<typeof runStrikeWorkerCycle>>) {
  if (interval !== 1_000 || cycle.accounts !== 1 || cycle.ordersSubmitted !== 0 ||
    (cycle.reason !== "NO_NET_EDGE_OR_SIZE" && cycle.reason !== "WIN_PROBABILITY_BELOW_TARGET" &&
      cycle.reason !== "BOOK_EXPIRED_BEFORE_SEND") ||
    !cycle.nearEdge ||
    !Number.isFinite(started) || !Number.isFinite(finished) || finished < started ||
    (lastFast !== null && finished - lastFast < STRIKE.nearEdgeCooldownMs)) return interval;
  // Preserve a one-second floor between cycle starts even on a fast host.
  return Math.max(STRIKE.nearEdgeWaitMs, interval - (finished - started));
}

export async function runStrikeWorkerLoop(host: StrikeWorkerHost, options: {
  env?: NodeJS.ProcessEnv; intervalMs?: number; maxCycles?: number;
} = {}) {
  const env = options.env ?? process.env;
  const intervalMs = options.intervalMs ?? 1_000;
  const maxCycles = options.maxCycles ?? Number.POSITIVE_INFINITY;
  let cycles = 0;
  let lastFast: number | null = null;
  while (state?.running && cycles < maxCycles && strikeExecutionAuthorized(env)) {
    let waitMs = intervalMs;
    try {
      const started = performance.now();
      const cycle = await runStrikeWorkerCycle(host, env);
      const finished = performance.now();
      waitMs = strikeNextWait(intervalMs, started, finished, lastFast, cycle);
      if (waitMs < intervalMs) lastFast = finished;
    } catch (error) {
      // Retain a non-sensitive database category before collapsing the display
      // reason. Never log SQL, parameters, credentials, response bodies or stacks.
      const code=error && typeof error==="object" && "code" in error ? error.code : null;
      const sqlState=typeof code==="string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
      console.error(JSON.stringify({event:"strike_worker_cycle_failed",stage:"cycle",sqlState}));
      // One failed cycle must not stop continuous evaluation of later markets.
      if (state) state = { ...state, lastReason: "STRIKE_CYCLE_FAILED" };
      try {
        const accounts = await host.accounts();
        for (const account of accounts) {
          await record(account, { nowMs: host.now(), reason: "STRIKE_CYCLE_FAILED", phase: "ERROR", evaluated: false, env,
            facts:{refusalStage:"WORKER_CYCLE",refusalReason:sqlState ? "DATABASE_"+sqlState : "WORKER_CYCLE_FAILED"} });
        }
      } catch {
        // Recording the failure is advisory; the loop continues either way.
      }
    }
    cycles++;
    if (cycles < maxCycles && state?.running) await new Promise(resolve => setTimeout(resolve, waitMs));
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

export { strikeReasonCode };
