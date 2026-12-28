import { intelligence } from "./market";
import { buildMarketInput, fetchPublicMarket } from "./marketFeed";
import { strikeScheduledAccounts } from "./ownerSession";
import {
  noteStrikeMarketContext, strikeBrtiBufferQuality, strikeLiveBrtiTicks, REQUIRED_BRTI_SAMPLES,
} from "./liveBrtiBuffer";

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let inflight = false;
let sequence = 0;
let lastProbability: number | null = null;
let lastMarket: string | null = null;
let lastReason: string | null = null;

export function strikeReadOnlyProbeState() {
  return {
    lastProbability, lastMarket, lastReason, ordersSubmitted: 0 as const, executionAuthority: "NONE" as const,
  };
}

/** Continuous read-only valuation from genuine BRTI and public books.
 * Never opens owner custody, never submits orders, never writes financial rows. */
export async function runStrikeReadOnlyEvaluation(nowMs = Date.now()) {
  if (strikeScheduledAccounts().length) {
    lastReason = "OWNER_SESSION_EVALUATING";
    return { ok: false as const, reason: lastReason, ordersSubmitted: 0 as const };
  }
  const ticks = strikeLiveBrtiTicks();
  const quality = strikeBrtiBufferQuality(nowMs);
  if (ticks.length < REQUIRED_BRTI_SAMPLES || quality.stale || !quality.historyComplete) {
    lastReason = ticks.length < REQUIRED_BRTI_SAMPLES ? "WARMING_UP" : quality.stale ? "BRTI_STALE" : "HISTORY_INCOMPLETE";
    noteStrikeMarketContext({ rejection: lastReason, evaluating: false });
    return { ok: false as const, reason: lastReason, ordersSubmitted: 0 as const };
  }
  const market = await fetchPublicMarket();
  if (!market.ok) {
    lastReason = market.reason;
    noteStrikeMarketContext({ rejection: lastReason, evaluating: false });
    return { ok: false as const, reason: lastReason, ordersSubmitted: 0 as const };
  }
  lastMarket = market.ticker;
  const built = buildMarketInput({
    ticker: market.ticker, openMs: market.openMs, closeMs: market.closeMs, targetUsd: market.targetUsd,
    nowMs: Date.now(), ticks, book: market.book, bookReceivedMs: market.bookReceivedMs, seq: ++sequence,
  });
  if (!built.ok) {
    lastReason = built.reason;
    noteStrikeMarketContext({ market: market.ticker, rejection: lastReason, evaluating: false });
    return { ok: false as const, reason: lastReason, ordersSubmitted: 0 as const };
  }
  try {
    const valued = intelligence(built.market);
    lastProbability = valued.yesProbability;
    lastReason = "READ_ONLY_PROBABILITY";
    noteStrikeMarketContext({
      market: market.ticker, rejection: null, evaluating: false,
      quantitativeSuccessAtMs: Date.now(), probability: true, readOnly: true,
    });
    return {
      ok: true as const, market: market.ticker, yesProbability: valued.yesProbability,
      noProbability: valued.noProbability, remainingMs: valued.remainingMs, ordersSubmitted: 0 as const,
    };
  } catch (error) {
    lastReason = error instanceof Error ? error.message : "INVALID_EVIDENCE";
    noteStrikeMarketContext({ market: market.ticker, rejection: lastReason, evaluating: false });
    return { ok: false as const, reason: lastReason, ordersSubmitted: 0 as const };
  }
}

// Idle diagnostics need occasional fresh valuations, not the live worker's
// one-second cadence. Each evaluation reads a listing and a book, so keep this
// background load low while retaining the shared provider cooldown. Active
// owner sessions already suppress this probe and retain their own cadence.
export function startStrikeReadOnlyProbe(intervalMs = 15_000) {
  if (started) return;
  started = true;
  const loop = async () => {
    if (!started) return;
    if (!inflight) {
      inflight = true;
      try { await runStrikeReadOnlyEvaluation(); }
      catch { lastReason = "READ_ONLY_PROBE_FAILED"; }
      finally { inflight = false; }
    }
    if (started) timer = setTimeout(() => { void loop(); }, intervalMs);
  };
  void loop();
}

export function stopStrikeReadOnlyProbe() {
  started = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
