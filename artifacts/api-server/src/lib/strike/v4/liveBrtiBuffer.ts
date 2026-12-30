import { readStrikeBrtiExport } from "../../strikeBrtiExport";
import { acceptWorkerBrti, appendBrtiTick, type BrtiTick } from "./marketFeed";

/** Frozen STRIKE/V3 volatility window: 120 one-second returns plus the current tick. */
export const REQUIRED_BRTI_SAMPLES = 121;
export const BRTI_BUFFER_LIMIT = 180;
export const BRTI_SAMPLE_INTERVAL_MS = 250;
export const BRTI_MAX_SOURCE_AGE_MS = 5_000;
export const BRTI_GAP_MIN_MS = 500;
export const BRTI_GAP_MAX_MS = 1_500;

export type StrikeMarketDataState =
  | "WARMING_UP"
  | "MARKET_DATA_READY"
  | "ACTIVELY_EVALUATING"
  | "SOURCE_STALE"
  | "SOURCE_UNAVAILABLE"
  | "HISTORY_INCOMPLETE"
  | "RECOVERING"
  | "STOPPED";

export type StrikeBrtiDiagnostics = {
  state: StrikeMarketDataState;
  connection: "CONNECTED" | "STALE" | "UNAVAILABLE" | "RECOVERING";
  source: "EXISTING_BRTI_PUBLISHER";
  latestPriceUsd: number | null;
  latestSourceAtMs: number | null;
  latestReceivedAtMs: number | null;
  sourceAgeMs: number | null;
  receiveAgeMs: number | null;
  stale: boolean;
  bufferSize: number;
  requiredBufferSize: number;
  bufferCoverage: number;
  missingSampleCount: number;
  largestGapMs: number | null;
  medianIntervalMs: number | null;
  p95IntervalMs: number | null;
  maxIntervalMs: number | null;
  duplicateCount: number;
  pollFailures: number;
  reconnects: number;
  samplesAccepted: number;
  lastPollDurationMs: number | null;
  lastSuccessfulSampleAtMs: number | null;
  lastFailureReason: string | null;
  warmingRemainingMs: number | null;
  currentMarket: string | null;
  lastSuccessfulQuantitativeEvaluationAtMs: number | null;
  lastSuccessfulWorkerCycleAtMs: number | null;
  lastRejectionReason: string | null;
  successfulProbabilityEvaluations: number;
  readOnlyEvaluations: number;
  ordersSubmitted: 0;
};

type Sampler = {
  stop: () => void;
};

let ticks: BrtiTick[] = [];
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight = false;
let recovering = false;
let duplicateCount = 0;
let pollFailures = 0;
let reconnects = 0;
let samplesAccepted = 0;
let lastPollDurationMs: number | null = null;
let lastSuccessfulSampleAtMs: number | null = null;
let lastFailureReason: string | null = null;
let lastReadOk = false;
let currentMarket: string | null = null;
let lastSuccessfulQuantitativeEvaluationAtMs: number | null = null;
let lastSuccessfulWorkerCycleAtMs: number | null = null;
let lastRejectionReason: string | null = null;
let successfulProbabilityEvaluations = 0;
let readOnlyEvaluations = 0;
let evaluating = false;
let readOverride: ((nowMs: number) => Promise<
  { ok: true; observation: Record<string, unknown> } | { ok: false; reason: string }
> | { ok: true; observation: Record<string, unknown> } | { ok: false; reason: string }) | null = null;

function intervals(rows: BrtiTick[]) {
  const gaps: number[] = [];
  for (let i = 1; i < rows.length; i++) gaps.push(rows[i]!.sourceAtMs - rows[i - 1]!.sourceAtMs);
  return gaps;
}

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? null;
}

export function strikeLiveBrtiTicks(): BrtiTick[] {
  return ticks.slice();
}

export function resetStrikeLiveBrtiBuffer() {
  ticks = [];
  duplicateCount = 0;
  pollFailures = 0;
  reconnects = 0;
  samplesAccepted = 0;
  lastPollDurationMs = null;
  lastSuccessfulSampleAtMs = null;
  lastFailureReason = null;
  lastReadOk = false;
  recovering = false;
  currentMarket = null;
  lastSuccessfulQuantitativeEvaluationAtMs = null;
  lastSuccessfulWorkerCycleAtMs = null;
  lastRejectionReason = null;
  successfulProbabilityEvaluations = 0;
  readOnlyEvaluations = 0;
  evaluating = false;
}

export function setStrikeLiveBrtiReader(reader: typeof readOverride) {
  readOverride = reader;
}

export function noteStrikeMarketContext(input: {
  market?: string | null;
  evaluating?: boolean;
  rejection?: string | null;
  workerCycleAtMs?: number | null;
  quantitativeSuccessAtMs?: number | null;
  probability?: boolean;
  readOnly?: boolean;
}) {
  if (input.market !== undefined) currentMarket = input.market;
  if (input.evaluating !== undefined) evaluating = input.evaluating;
  if (input.rejection !== undefined) lastRejectionReason = input.rejection;
  if (input.workerCycleAtMs != null) lastSuccessfulWorkerCycleAtMs = input.workerCycleAtMs;
  if (input.quantitativeSuccessAtMs != null) lastSuccessfulQuantitativeEvaluationAtMs = input.quantitativeSuccessAtMs;
  if (input.probability) successfulProbabilityEvaluations++;
  if (input.readOnly) readOnlyEvaluations++;
}

export function ingestStrikeLiveBrti(observation: unknown, nowMs: number) {
  const previous = ticks.at(-1) ?? null;
  const accepted = acceptWorkerBrti(observation, nowMs, previous);
  if (!accepted.ok) {
    lastFailureReason = accepted.reason;
    lastReadOk = false;
    recovering = ticks.length > 0;
    return accepted;
  }
  if (accepted.duplicate) {
    duplicateCount++;
    lastReadOk = true;
    lastSuccessfulSampleAtMs = nowMs;
    recovering = false;
    return accepted;
  }
  ticks = appendBrtiTick(ticks, accepted.tick, BRTI_BUFFER_LIMIT);
  samplesAccepted++;
  lastReadOk = true;
  lastFailureReason = null;
  lastSuccessfulSampleAtMs = nowMs;
  recovering = false;
  return accepted;
}

export function strikeBrtiBufferQuality(nowMs = Date.now()) {
  const last = ticks.at(-1) ?? null;
  const gaps = intervals(ticks);
  const sorted = [...gaps].sort((a, b) => a - b);
  const recent = last ? ticks.filter(tick => tick.sourceAtMs >= last.sourceAtMs - 120_000) : [];
  const recentGaps = intervals(recent);
  const largestGapMs = recentGaps.length ? Math.max(...recentGaps) : (gaps.length ? Math.max(...gaps) : null);
  const missingRecent = recentGaps.filter(gap => gap < BRTI_GAP_MIN_MS || gap > BRTI_GAP_MAX_MS).length;
  const sourceAgeMs = last ? nowMs - last.sourceAtMs : null;
  const receiveAgeMs = last ? nowMs - last.receivedAtMs : null;
  const stale = last == null || sourceAgeMs == null || sourceAgeMs > BRTI_MAX_SOURCE_AGE_MS || sourceAgeMs < -2_000;
  const historyComplete = ticks.length >= REQUIRED_BRTI_SAMPLES && missingRecent === 0 && recent.length >= 41;
  return {
    last, gaps, sorted, largestGapMs, missingRecent, sourceAgeMs, receiveAgeMs, stale, historyComplete,
    missingSampleCount: Math.max(0, REQUIRED_BRTI_SAMPLES - ticks.length) + missingRecent,
  };
}

export function strikeMarketDataState(nowMs = Date.now(), scheduled = false): StrikeMarketDataState {
  const quality = strikeBrtiBufferQuality(nowMs);
  if (!lastReadOk && ticks.length === 0) return "SOURCE_UNAVAILABLE";
  if (recovering) return "RECOVERING";
  if (quality.stale) return quality.last ? "SOURCE_STALE" : "SOURCE_UNAVAILABLE";
  if (ticks.length < REQUIRED_BRTI_SAMPLES) return "WARMING_UP";
  if (!quality.historyComplete) return "HISTORY_INCOMPLETE";
  if (scheduled && evaluating && lastSuccessfulQuantitativeEvaluationAtMs != null) return "ACTIVELY_EVALUATING";
  return "MARKET_DATA_READY";
}

export function strikeBrtiDiagnostics(nowMs = Date.now(), scheduled = false): StrikeBrtiDiagnostics {
  const quality = strikeBrtiBufferQuality(nowMs);
  const last = quality.last;
  const state = strikeMarketDataState(nowMs, scheduled);
  const coverage = Math.min(1, ticks.length / REQUIRED_BRTI_SAMPLES);
  const remaining = ticks.length >= REQUIRED_BRTI_SAMPLES ? 0 : (REQUIRED_BRTI_SAMPLES - ticks.length) * 1_000;
  return {
    state,
    connection: state === "SOURCE_UNAVAILABLE" ? "UNAVAILABLE"
      : state === "SOURCE_STALE" ? "STALE"
      : state === "RECOVERING" ? "RECOVERING"
      : lastReadOk ? "CONNECTED" : "UNAVAILABLE",
    source: "EXISTING_BRTI_PUBLISHER",
    latestPriceUsd: last ? Number(last.priceUsd) : null,
    latestSourceAtMs: last?.sourceAtMs ?? null,
    latestReceivedAtMs: last?.receivedAtMs ?? null,
    sourceAgeMs: quality.sourceAgeMs,
    receiveAgeMs: quality.receiveAgeMs,
    stale: quality.stale,
    bufferSize: ticks.length,
    requiredBufferSize: REQUIRED_BRTI_SAMPLES,
    bufferCoverage: Number(coverage.toFixed(4)),
    missingSampleCount: quality.missingSampleCount,
    largestGapMs: quality.largestGapMs,
    medianIntervalMs: percentile(quality.sorted, 0.5),
    p95IntervalMs: percentile(quality.sorted, 0.95),
    maxIntervalMs: quality.sorted.at(-1) ?? null,
    duplicateCount,
    pollFailures,
    reconnects,
    samplesAccepted,
    lastPollDurationMs,
    lastSuccessfulSampleAtMs,
    lastFailureReason,
    warmingRemainingMs: state === "WARMING_UP" ? remaining : 0,
    currentMarket,
    lastSuccessfulQuantitativeEvaluationAtMs,
    lastSuccessfulWorkerCycleAtMs,
    lastRejectionReason,
    successfulProbabilityEvaluations,
    readOnlyEvaluations,
    ordersSubmitted: 0,
  };
}

export function strikeObservationFactsFromBuffer(input: {
  nowMs: number;
  market?: string | null;
  targetUsd?: string | null;
  remainingMs?: number | null;
  executableYesPriceMicros?: number | null;
  executableNoPriceMicros?: number | null;
  refusalStage: string;
  refusalReason: string;
}) {
  const quality = strikeBrtiBufferQuality(input.nowMs);
  const last = quality.last;
  const target = input.targetUsd != null && input.targetUsd !== "" ? Number(input.targetUsd) : null;
  const btc = last && !quality.stale ? Number(last.priceUsd) : last ? Number(last.priceUsd) : null;
  return {
    // Explicitly unknown after a failed lookup. Do not borrow a ticker
    // from a previous observation or another owner.
    marketTicker: input.market ?? null,
    btcPrice: Number.isFinite(btc) ? btc : null,
    btcPriceStale: quality.stale,
    target: Number.isFinite(target) ? target : null,
    distance: Number.isFinite(btc) && Number.isFinite(target) ? (btc as number) - (target as number) : null,
    brtiSourceAtMs: last?.sourceAtMs ?? null,
    brtiReceivedAtMs: last?.receivedAtMs ?? null,
    brtiAgeMs: quality.sourceAgeMs,
    brtiReceiveAgeMs: quality.receiveAgeMs,
    requiredHistoricalSamples: REQUIRED_BRTI_SAMPLES,
    availableHistoricalSamples: ticks.length,
    missingSampleCount: quality.missingSampleCount,
    largestSampleGapMs: quality.largestGapMs,
    executableYesPriceMicros: input.executableYesPriceMicros ?? null,
    executableNoPriceMicros: input.executableNoPriceMicros ?? null,
    remainingMs: input.remainingMs ?? null,
    refusalStage: input.refusalStage,
    refusalReason: input.refusalReason,
    marketDataState: strikeMarketDataState(input.nowMs),
  };
}

async function readCurrentBrti(env: NodeJS.ProcessEnv, nowMs: number) {
  if (readOverride) return await readOverride(nowMs);
  const origin = env.STRIKE_BRTI_ORIGIN;
  const token = env.STRIKE_BRTI_EXPORT_TOKEN;
  if (!origin || !token || token.length < 32) {
    const local = readStrikeBrtiExport(nowMs);
    if (!local.ok) return { ok: false as const, reason: local.reason };
    return { ok: true as const, observation: local.observation as unknown as Record<string, unknown> };
  }
  try {
    const response = await fetch(new URL("/internal/strike-brti", origin), {
      method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(2_500),
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
    });
    if (!response.ok) return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
    return { ok: true as const, observation: await response.json() as Record<string, unknown> };
  } catch {
    return { ok: false as const, reason: "BRTI_UNAVAILABLE" };
  }
}

export async function pollStrikeLiveBrti(env: NodeJS.ProcessEnv = process.env, nowMs = Date.now()) {
  const startedAt = Date.now();
  const read = await readCurrentBrti(env, nowMs);
  lastPollDurationMs = Date.now() - startedAt;
  if (!read.ok) {
    pollFailures++;
    lastFailureReason = read.reason;
    lastReadOk = false;
    recovering = ticks.length > 0;
    if (recovering) reconnects++;
    return read;
  }
  return ingestStrikeLiveBrti(read.observation, Date.now());
}

export function startStrikeLiveBrtiSampler(env: NodeJS.ProcessEnv = process.env): Sampler {
  if (started) return { stop: stopStrikeLiveBrtiSampler };
  started = true;
  const loop = async () => {
    if (!started) return;
    if (!inflight) {
      inflight = true;
      try {
        await pollStrikeLiveBrti(env, Date.now());
      } catch {
        pollFailures++;
        lastFailureReason = "BRTI_UNAVAILABLE";
        lastReadOk = false;
        recovering = ticks.length > 0;
      } finally {
        inflight = false;
      }
    }
    if (started) timer = setTimeout(() => { void loop(); }, BRTI_SAMPLE_INTERVAL_MS);
  };
  void loop();
  return { stop: stopStrikeLiveBrtiSampler };
}

export function stopStrikeLiveBrtiSampler() {
  started = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

export function strikeLiveBrtiSamplerRunning() {
  return started;
}
