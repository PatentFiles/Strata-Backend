import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "@workspace/db";
import { dedicatedTelemetryPool } from "../../v13-production/telemetryWriterPool";
import { writeLiveDecisionBatch } from "../../v13-production/liveDecisionAnalytics";
import { deployedGitSha } from "../../strata/deployedGitSha";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";
import { collectV5LiveMarketEvidence } from "../v5/liveMarketEvidence";
import { strikeExecutionAuthorized } from "./activation";
import type { Snapshot } from "./engine";
import { PARAMETER_HASH, STRIKE } from "./spec";
import {
  noteStrikeAccountMonitor, strikeAccountMonitor, strikeDecisionOutcome, strikeReasonCode, strikeWorkerPhase,
  type StrikeAccountMonitor, type StrikeMonitorOutcome,
} from "./strikeWorkerMonitor";

export {
  noteStrikeAccountMonitor, strikeAccountMonitor, strikeDecisionOutcome, strikeReasonCode, strikeWorkerPhase,
};
export type { StrikeAccountMonitor };

type Query = Pick<Pool | PoolClient, "query">;
type Outcome = StrikeMonitorOutcome;
type Stage = "OBSERVATION" | "ENTRY_GATE" | "PREPARE" | "DISPATCH";
type Fact = number | string | boolean | null;

type Economics = ReturnType<typeof import("./engine").evaluate>["decisionEconomics"];
export type StrikeDecisionEvaluation = {
  exit?: Economics["exit"];
  decisionEconomics?: Economics;
  reserveMicros?: string;
  nearEdge?: boolean;
  sides?: Array<{lastTickPenaltyMicros?: number; topShortfallMicros?: number | null; rejection?: string | null; modeledWinProbability?: number; confidenceFairMicros?: number}>;
  intent: { side: "YES" | "NO"; action: "BUY" | "SELL"; centicontracts: number; priceMicros: number } | null;
  observation: { reason: string; action: string; ticker: string; pYes: number };
  estimate: {
    market: string; remainingMs: number; yesProbability: number; noProbability: number;
    uncertainty: number; yesAskMicros: number; noAskMicros: number;
    grossEdgeMicros: number | null; netEdgeMicros: number | null; feeMicros: number | null;
  };
  diagnostics: {
    exit?: {netSaleMicros:string|null;holdMicros:string;holdLowMicros:string;holdHighMicros:string;exitFeesMicros:string|null};
    forecastUsd?: number; remainingMs?: number; yesProbability?: number; noProbability?: number;
    uncertainty?: number; yesAskMicros?: number; noAskMicros?: number; sigma?: number;
    book?: { yesBids?: { quantityHundredths: number }[]; noBids?: { quantityHundredths: number }[] };
  };
};

export type StrikeLiveDecisionInput = {
  accountId: string;
  ownerId: string;
  policyHash?: string | null;
  observedAtMs: number;
  stage: Stage;
  outcome: Outcome;
  reason: string;
  reasonDetail?: string | null;
  market?: string | null;
  direction?: "UP" | "DOWN" | "NONE" | null;
  signal?: "PASS" | "WATCH" | "SCOUT" | "CONFIRM" | "EXIT" | null;
  snapshot?: Snapshot | null;
  evaluation?: StrikeDecisionEvaluation | null;
  orderId?: string | null;
  intentId?: string | null;
  fillStatus?: string | null;
  settlementStatus?: string | null;
  facts?: Record<string, Fact>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
let injectedWriter: Query | null = null;
let persistFailures = 0;

export function setStrikeLiveDecisionWriter(db: Query | null) {
  injectedWriter = db;
}

export function strikeLiveDecisionPersistFailures() {
  return persistFailures;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function releaseSha(env: NodeJS.ProcessEnv): string | null {
  const sha = deployedGitSha(env);
  if (SHA.test(sha)) return sha.toLowerCase();
  if (env.STRATA_STRIKE_V4_ISOLATED_EXECUTION === "true") return "a".repeat(40);
  return null;
}

function ladderHundredths(raw: unknown): number | null {
  if (!Array.isArray(raw)) return null;
  let qty = 0;
  for (const level of raw) {
    if (level && typeof level === "object" && "quantityHundredths" in level) {
      const value = Number((level as { quantityHundredths: unknown }).quantityHundredths);
      if (Number.isFinite(value) && value > 0) qty += value;
      continue;
    }
    if (Array.isArray(level) && level.length >= 2) {
      const contracts = Number(level[1]);
      if (Number.isFinite(contracts) && contracts > 0) qty += Math.round(contracts * 100);
    }
  }
  return qty;
}

function liquidity(input: StrikeLiveDecisionInput): number | null {
  const book = input.evaluation?.diagnostics?.book;
  if (book) {
    const yes = ladderHundredths(book.yesBids);
    const no = ladderHundredths(book.noBids);
    if (yes === null && no === null) return null;
    return (yes ?? 0) + (no ?? 0);
  }
  const frame = input.snapshot?.market.frames.at(-1)?.frame.msg;
  if (!frame) return null;
  const yes = ladderHundredths(frame.yes_dollars_fp);
  const no = ladderHundredths(frame.no_dollars_fp);
  if (yes === null && no === null) return null;
  return (yes ?? 0) + (no ?? 0);
}

function velocityUsdPerMin(snapshot: Snapshot | null): number | null {
  const ticks = snapshot?.market.settlement.ticks;
  if (!ticks || ticks.length < 2) return null;
  const last = ticks.at(-1)!;
  const prev = ticks.at(-2)!;
  const elapsedMs = last.sourceAtMs - prev.sourceAtMs;
  const lastPrice = Number(last.priceUsd);
  const prevPrice = Number(prev.priceUsd);
  if (!(elapsedMs > 0) || !Number.isFinite(lastPrice) || !Number.isFinite(prevPrice)) return null;
  return (lastPrice - prevPrice) * (60_000 / elapsedMs);
}

function reportedMicros(value: unknown): bigint | null {
  return typeof value === "string" && value.length <= 64 && /^(?:0|[1-9][0-9]*)$/.test(value)
    ? BigInt(value) : null;
}

/** Read-only headroom from the same cash, reservation and exposure limits used
 * by capital(). This is the available entry budget before a proposed order,
 * not its proposed reservation, and never grants execution authority. */
function reportedEntryBudget(snapshot: Snapshot | null): string | null {
  if (!snapshot) return null;
  const r = snapshot.risk;
  const cash = reportedMicros(r.cash), reserved = reportedMicros(r.reserved);
  const stake = reportedMicros(r.stakeLimit), allocation = reportedMicros(r.allocationRemaining);
  const marketRisk = reportedMicros(r.marketRisk), correlatedRisk = reportedMicros(r.correlatedRisk);
  if (cash === null || reserved === null || stake === null || allocation === null ||
      marketRisk === null || correlatedRisk === null) return null;
  const limits = [cash - reserved, stake, allocation, stake - marketRisk, stake - correlatedRisk];
  const available = limits.reduce((a, b) => a < b ? a : b);
  return (available > 0n ? available : 0n).toString();
}

function reportedStakeCents(snapshot: Snapshot | null | undefined): number | null {
  const stake = reportedMicros(snapshot?.risk.stakeLimit);
  // The journal column is a positive PostgreSQL integer. A rejected zero,
  // fractional-cent or oversized risk limit remains visible in facts, but must
  // not invalidate the entire observation insert.
  if (stake === null || stake === 0n || stake % 10_000n !== 0n || stake / 10_000n > 2_147_483_647n) return null;
  return Number(stake / 10_000n);
}

export function strikeObservationFacts(input: StrikeLiveDecisionInput): Record<string, Fact> {
  const snapshot = input.snapshot ?? null;
  const evaluation = input.evaluation ?? null;
  const economics = evaluation?.decisionEconomics;
  // evaluate() exposes exit at top level. Retain the legacy diagnostics
  // shape for older callers. Never derive a historical sale estimate from fills.
  const exit = evaluation?.exit ?? evaluation?.diagnostics?.exit;
  const entry = economics?.entry;
  const tick = snapshot?.market.settlement.ticks.at(-1);
  const btc = tick ? Number(tick.priceUsd) : null;
  const target = snapshot ? Number(snapshot.market.settlement.targetUsd) : null;
  const distance = btc !== null && target !== null && Number.isFinite(btc) && Number.isFinite(target) ? btc - target : null;
  const remaining = evaluation?.estimate.remainingMs ?? (snapshot
    ? snapshot.market.settlement.closeMs - snapshot.market.settlement.nowMs : null);
  const facts: Record<string, Fact> = {
    botId: STRIKE_WARREN_BOT,
    botParameterHash: PARAMETER_HASH,
    strategyId: STRIKE.id,
    strategyVersion: STRIKE.version,
    evaluationAtMs: economics?.evaluatedAtMs ?? snapshot?.market.settlement.nowMs ?? input.observedAtMs,
    decisionRecordedAtMs: input.observedAtMs,
    exitAdvantageMicros: economics?.exit?.advantageMicros ?? null,
    exitThresholdMicros: economics?.exit?.thresholdMicros ?? null,
    exitEarlyLossGuard: economics?.exit?.earlyLossGuard ?? null,
    yesLastTickPenaltyMicros: numberOrNull(evaluation?.sides?.[0]?.lastTickPenaltyMicros),
    noLastTickPenaltyMicros: numberOrNull(evaluation?.sides?.[1]?.lastTickPenaltyMicros),
    exitUncertaintyBufferMicros: economics?.exit?.uncertaintyBufferMicros ?? null,
    entryRiskBudgetMicros: entry?.riskBudgetMicros ?? null,
    entryAllInMicros: entry?.allInEntryMicros ?? null,
    entryStressedNetMicros: entry?.stressedNetMicros ?? null,
    nearEdgeRecheckEligible: evaluation?.nearEdge ?? null,
    yesTopShortfallMicros: evaluation?.sides?.[0]?.topShortfallMicros ?? null,
    noTopShortfallMicros: evaluation?.sides?.[1]?.topShortfallMicros ?? null,
    entryLimitCostMicros: entry?.limitLossMicros ?? null,
    entryMaximumLossMicros: entry?.maximumLossMicros ?? null,
    entryProfitIfWinMicros: entry?.winProfitMicros ?? null,
    entryBreakEvenPpm: entry?.breakEvenPpm ?? null,
    entryRewardRiskPpm: entry?.rewardRiskPpm ?? null,
    entryReturnOnRiskPpm: entry?.returnOnRiskPpm ?? null,
    entryDepthHundredths: entry?.depthHundredths ?? null,
    entryReentryHurdleMicros: entry?.reentryHurdleMicros ?? null,
    previousSaleAtMs: economics?.previousSaleAtMs ?? null,
    btcPrice: Number.isFinite(btc) ? btc : null,
    target: Number.isFinite(target) ? target : null,
    distance: Number.isFinite(distance) ? distance : null,
    previousBuffer: null,
    velocity: velocityUsdPerMin(snapshot),
    remainingMs: numberOrNull(remaining),
    yesProbability: numberOrNull(evaluation?.estimate.yesProbability),
    noProbability: numberOrNull(evaluation?.estimate.noProbability),
    modelUncertainty: numberOrNull(evaluation?.estimate.uncertainty),
    // Keep the economic comparison that actually triggered a sale. These are
    // model estimates, not realized profit or a calibrated confidence interval.
    exitNetSaleMicros: exit?.netSaleMicros ?? null,
    exitHoldFairMicros: exit?.holdMicros ?? null,
    exitHoldLowMicros: exit?.holdLowMicros ?? null,
    exitHoldHighMicros: exit?.holdHighMicros ?? null,
    exitEstimatedFeesMicros: exit?.exitFeesMicros ?? null,
    executableYesPriceMicros: numberOrNull(evaluation?.estimate.yesAskMicros),
    executableNoPriceMicros: numberOrNull(evaluation?.estimate.noAskMicros),
    availableLiquidityHundredths: liquidity(input),
    grossExpectedEdgeMicros: numberOrNull(evaluation?.estimate.grossEdgeMicros),
    estimatedFeesMicros: numberOrNull(evaluation?.estimate.feeMicros),
    feeAdjustedExpectedEdgeMicros: numberOrNull(evaluation?.estimate.netEdgeMicros),
    calculatedPositionSize: evaluation?.intent ? evaluation.intent.centicontracts / 100 : null,
    savedStakeLimitMicros: snapshot?.risk.stakeLimit ?? null,
    remainingStakeBudgetMicros: reportedEntryBudget(snapshot),
    proposedOrderReserveMicros: evaluation?.reserveMicros ?? null,
    strikeEntryRange: snapshot ? snapshot.risk.entryRange ?? "STANDARD" : null,
    strikeSizing: snapshot ? snapshot.risk.sizing ?? "FRACTIONAL_KELLY" : null,
    strikePriceBand: entry?.priceBand ?? null,
    targetWinProbability: snapshot?.risk.entryRange ? null : STRIKE.targetWinProbabilityPpm / 1_000_000,
    yesEntryRejection: evaluation?.sides?.[0]?.rejection ?? null,
    noEntryRejection: evaluation?.sides?.[1]?.rejection ?? null,
    modeledYesWinProbability: numberOrNull(evaluation?.sides?.[0]?.modeledWinProbability),
    modeledNoWinProbability: numberOrNull(evaluation?.sides?.[1]?.modeledWinProbability),
    yesConfidenceFairMicros: numberOrNull(evaluation?.sides?.[0]?.confidenceFairMicros),
    noConfidenceFairMicros: numberOrNull(evaluation?.sides?.[1]?.confidenceFairMicros),
    decisionStatus: input.outcome,
    decisionReason: strikeReasonCode(input.reason),
    orderId: input.orderId ?? null,
    intentId: input.intentId ?? null,
    fillStatus: input.fillStatus ?? null,
    settlementStatus: input.settlementStatus ?? null,
    marketTicker: input.market ?? evaluation?.estimate.market ?? snapshot?.market.settlement.market ?? null,
  };
  // Enrich the EXISTING original LIVE decision. This does not generate an
  // independent trade, change V4 order economics, or authorize V5 execution.
  // Invalid/stale venue or BRTI evidence cannot become calibrated training data.
  if (snapshot && input.stage === "OBSERVATION") {
    const v5Evidence = collectV5LiveMarketEvidence(snapshot, input.observedAtMs);
    if (v5Evidence) Object.assign(facts, v5Evidence);
  }
  for (const [name, value] of Object.entries(input.facts ?? {})) {
    if (!(value === null || typeof value === "boolean" || typeof value === "string" ||
      (typeof value === "number" && Number.isFinite(value)))) continue;
    // Keep independently observed facts when the full snapshot is unavailable.
    // Never replace a constructed probability or economic estimate with null.
    if (facts[name] == null || [
      "btcPriceStale", "brtiSourceAtMs", "brtiReceivedAtMs", "brtiAgeMs", "brtiReceiveAgeMs",
      "requiredHistoricalSamples", "availableHistoricalSamples", "missingSampleCount", "largestSampleGapMs",
      "refusalStage", "refusalReason", "marketDataState",
      "currentEvaluatedMarket", "recoveryMarket", "recoveryIntentId", "originalClientOrderId",
      "originalIntentCreatedAtMs", "originalStrategyId", "recoveryStatus", "recoveryClassification",
      "lastExchangeLookupAtMs", "exchangeLookupResult", "reservationAmountMicros", "recoveryAttemptCount",
      "nextRetryAtMs", "executionRestriction", "submittedOrdersAreRecovery",
    ].includes(name)) facts[name] = value;
    else if (facts[name] == null) facts[name] = value;
  }
  if (facts.yesProbability == null) {
    facts.yesProbability = null;
    facts.noProbability = facts.noProbability ?? null;
  }
  return facts;
}

export function normalizeStrikeLiveDecision(input: StrikeLiveDecisionInput, env: NodeJS.ProcessEnv = process.env) {
  const sha = releaseSha(env);
  const reason = strikeReasonCode(input.reason);
  if (!UUID.test(input.ownerId) || !sha || !input.accountId || input.accountId.length > 200 ||
    !Number.isSafeInteger(input.observedAtMs) || input.observedAtMs <= 0) return null;
  const facts = strikeObservationFacts(input);
  if (Buffer.byteLength(JSON.stringify(facts), "utf8") > 16384) return null;
  return {
    id: randomUUID(),
    execution_account_id: input.accountId,
    owner_user_id: input.ownerId,
    observed_at: new Date(input.observedAtMs).toISOString(),
    release_commit_sha: sha,
    stage: input.stage,
    outcome: input.outcome,
    reason_code: reason,
    reason_detail: typeof input.reasonDetail === "string" ? input.reasonDetail.slice(0, 512)
      : reason === "outside_entry_range" ? "Waiting for a YES or NO offer between 1¢ and 15¢."
      : input.stage === "OBSERVATION" && input.outcome === "PASS" && reason === "win_probability_below_target"
        ? `Waiting for a signal: modeled win probability is below the ${STRIKE.targetWinProbabilityPpm / 10_000}% entry target.`
        : input.stage === "OBSERVATION" && input.outcome === "PASS" && reason === "close_guard"
          ? "Waiting for the next market: the current market is inside the entry closing guard."
          : input.reason.slice(0, 512),
    market_ticker: input.market && input.market.length <= 128 ? input.market : null,
    direction: input.direction && ["UP", "DOWN", "NONE"].includes(input.direction) ? input.direction : "NONE",
    signal: input.signal && ["PASS", "WATCH", "SCOUT", "CONFIRM", "EXIT"].includes(input.signal) ? input.signal : "PASS",
    direct_source_id: null,
    policy_hash: input.policyHash && HASH.test(input.policyHash) ? input.policyHash : null,
    policy_revision: null,
    configured_stake_cents: reportedStakeCents(input.snapshot),
    allocation_preset: null,
    strategy_version: STRIKE.version,
    strategy_parameter_hash: PARAMETER_HASH,
    facts,
  };
}

async function writer(): Promise<Query> {
  if (injectedWriter) return injectedWriter;
  return dedicatedTelemetryPool();
}

export async function persistStrikeLiveDecision(input: StrikeLiveDecisionInput, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!strikeExecutionAuthorized(env)) return false;
  const row = normalizeStrikeLiveDecision(input, env);
  if (!row) {
    persistFailures++;
    return false;
  }
  try {
    const written = await writeLiveDecisionBatch(await writer(), [row]);
    if (written !== 1) persistFailures++;
    return written === 1;
  } catch {
    persistFailures++;
    return false;
  }
}

export async function heartbeatStrikeLease(db: Query, ownerId: string, accountId: string): Promise<void> {
  try {
    await db.query(`UPDATE private.kalshi_account_worker_lease
      SET heartbeat_at=clock_timestamp()
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND state='owned' AND account_kill=false`,
    [accountId, ownerId]);
  } catch {
    // Heartbeat is monitoring evidence. A missing lease table must not stop evaluation.
  }
}
