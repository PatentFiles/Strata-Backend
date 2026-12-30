import { digest, STRIKE } from "./spec";
import type { MarketInput } from "./market";
import { beginPublicKalshiRead, emitReadRateLimitDiagnostic } from "../../readOnlyRateLimit";
import {StrikeMarketReadError,type StrikeMarketJsonReader} from "./authenticatedMarketRead";

// Public GETs use Kalshi's dedicated production read host. Paths and the
// shared provider cooldown stay unchanged; never rotate hosts after a 429.
const KALSHI_READ = "https://external-api-read.kalshi.com/trade-api/v2";
const TICKER = /^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:00|15|30|45)(?:-(?:00|15|30|45))?$/;

export type BrtiTick = { sourceAtMs: number; receivedAtMs: number; priceUsd: string };

export type BrtiObservation = {
  source: "EXISTING_BRTI_PUBLISHER";
  indexId: "BRTI";
  channel: "cfbenchmarks_value";
  priceUsd: number;
  sourceAtMs: number;
  receivedAtMs: number;
  tradingAuthority: false;
  credentialsStored: false;
};

/** Accepts only the existing authenticated BRTI publisher. Coinbase is never BRTI. */
export function acceptWorkerBrti(value: unknown, nowMs: number, previous: BrtiTick | null):
  { ok: true; duplicate: boolean; tick: BrtiTick } | { ok: false; reason: string } {
  if (!value || typeof value !== "object") return { ok: false, reason: "BRTI_MISSING" };
  const row = value as Record<string, unknown>;
  if (row.source !== "EXISTING_BRTI_PUBLISHER" || row.indexId !== "BRTI" || row.channel !== "cfbenchmarks_value") {
    return { ok: false, reason: "NOT_BRTI" };
  }
  if (row.tradingAuthority !== false || row.credentialsStored !== false) return { ok: false, reason: "BRTI_AUTHORITY" };
  if (typeof row.priceUsd !== "number" || !Number.isFinite(row.priceUsd) || row.priceUsd <= 0) return { ok: false, reason: "BRTI_PRICE" };
  if (typeof row.sourceAtMs !== "number" || typeof row.receivedAtMs !== "number"
    || !Number.isFinite(row.sourceAtMs) || !Number.isFinite(row.receivedAtMs)) return { ok: false, reason: "BRTI_CLOCK" };
  if (row.sourceAtMs > nowMs + 2_000 || nowMs - row.sourceAtMs > 5_000) return { ok: false, reason: "BRTI_STALE" };
  if (previous && row.sourceAtMs < previous.sourceAtMs) return { ok: false, reason: "BRTI_SEQUENCE" };
  if (previous && row.sourceAtMs === previous.sourceAtMs && String(row.priceUsd) !== previous.priceUsd) {
    return { ok: false, reason: "BRTI_DUPLICATE_CONFLICT" };
  }
  const duplicate = Boolean(previous && row.sourceAtMs === previous.sourceAtMs);
  return {
    ok: true,
    duplicate,
    tick: { sourceAtMs: row.sourceAtMs, receivedAtMs: row.receivedAtMs, priceUsd: String(row.priceUsd) },
  };
}

export function appendBrtiTick(ticks: BrtiTick[], tick: BrtiTick, limit = 180) {
  const last = ticks.at(-1);
  if (last && tick.sourceAtMs === last.sourceAtMs) return ticks;
  if (last && tick.sourceAtMs < last.sourceAtMs) throw new Error("strike_brti_sequence");
  const next = [...ticks, tick];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function settlementWindowComplete(ticks: BrtiTick[], closeMs: number) {
  const start = closeMs - STRIKE.windowMs;
  const window = ticks.filter(tick => tick.sourceAtMs > start && tick.sourceAtMs <= closeMs);
  return window.length >= 60;
}

function levels(value: unknown) {
  if (!Array.isArray(value)) return null;
  const rows: [string, string][] = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length < 2) return null;
    const price = String(item[0]);
    const quantity = Number(item[1]);
    // Never round sub-centicontract dust up into visible or tradable depth.
    if (!/^0\.\d{1,4}$/.test(price) || Number(price) <= 0 ||
        !/^\d+(?:\.\d{1,2})?$/.test(String(item[1])) ||
        !Number.isFinite(quantity) || quantity <= 0) return null;
    // The frozen book parser accepts at most 1,000,000 contracts per level.
    // Genuine Kalshi dust levels can exceed that. Cap size, keep the price.
    rows.push([String(item[0]), Math.min(quantity, 1_000_000).toFixed(2)]);
  }
  return rows;
}

/** Diagnose absent liquidity separately from an invalid API shape. Neither
 * permits a synthetic quote or relaxes the unchanged two-sided book requirement. */
export function bookReadinessReason(book: unknown): "BOOK_SCHEMA_INVALID" | "BOOK_LIQUIDITY_UNAVAILABLE" | null {
  if (!book || typeof book !== "object") return "BOOK_SCHEMA_INVALID";
  const fp=(book as {orderbook_fp?:{yes_dollars?:unknown;no_dollars?:unknown}}).orderbook_fp;
  const yes=levels(fp?.yes_dollars),no=levels(fp?.no_dollars);
  if (!yes || !no) return "BOOK_SCHEMA_INVALID";
  return yes.length===0 || no.length===0 ? "BOOK_LIQUIDITY_UNAVAILABLE" : null;
}

export function bookFrame(ticker: string, book: unknown, receivedAtMs: number, seq: number) {
  if (!TICKER.test(ticker) || !book || typeof book !== "object") return null;
  const fp = (book as { orderbook_fp?: { yes_dollars?: unknown; no_dollars?: unknown } }).orderbook_fp;
  const yes = levels(fp?.yes_dollars);
  const no = levels(fp?.no_dollars);
  if (!yes || !no || yes.length === 0 || no.length === 0) return null;
  return {
    connection: "strike-worker",
    receivedAtMs,
    updateIntervalMs: 0 as const,
    frame: {
      sid: 1, seq, type: "orderbook_snapshot" as const,
      msg: { market_ticker: ticker, clock: seq, ts_ms: receivedAtMs, yes_dollars_fp: yes, no_dollars_fp: no },
    },
  };
}

export function marketTerms(input: { ticker: string; openMs: number; closeMs: number; targetUsd: string }) {
  if (!TICKER.test(input.ticker) || input.closeMs !== input.openMs + STRIKE.durationMs) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(input.targetUsd)) return null;
  const terms = {
    market: input.ticker, openMs: input.openMs, closeMs: input.closeMs, targetUsd: input.targetUsd,
    source: "CF_BRTI" as const, roundDigits: 2 as const, comparison: "greater_or_equal" as const,
    windowMs: 60000 as const, rulesDigest: digest({ series: STRIKE.series, source: "CF_BRTI" }), tickMicros: 100,
  };
  return { terms, officialTermsDigest: digest(terms) };
}

/** Build the provisional final-minute accumulator from genuine BRTI samples.
 * Missing seconds stay missing. The start-boundary sample is excluded. */
export function provisionalSettlementWindow(ticks: BrtiTick[], closeMs: number) {
  const last = ticks.at(-1);
  if (!last) return null;
  const startMs = closeMs - STRIKE.windowMs;
  if (last.sourceAtMs <= startMs) return null;
  const values = ticks.filter(tick => tick.sourceAtMs > startMs && tick.sourceAtMs <= last.sourceAtMs);
  const count = Math.ceil((last.sourceAtMs - startMs) / 1000);
  const slots = values.map(tick => Math.ceil((tick.sourceAtMs - startMs) / 1000));
  if (count < 1 || count > 59 || values.length !== count || new Set(slots).size !== count
    || slots.some((slot, index) => slot !== index + 1)) return undefined;
  const sum = values.reduce((total, tick) => total + Number(tick.priceUsd), 0);
  if (!Number.isFinite(sum) || sum <= 0) return undefined;
  return {
    startMs, closeMs, sourceAtMs: last.sourceAtMs, receivedAtMs: last.receivedAtMs,
    averageUsd: (sum / count).toFixed(8), count, status: "PROVISIONAL" as const,
  };
}

/** Diagnostic only. A missing bid removes the opposite ask. Keep the
 * surviving price for the audit but never build an incomplete trading frame. */
export function executableBookPrices(book: unknown) {
  const fp = (book as {orderbook_fp?:{yes_dollars?:unknown;no_dollars?:unknown}} | null)?.orderbook_fp;
  const yes = levels(fp?.yes_dollars), no = levels(fp?.no_dollars);
  if (!yes || !no) return null;
  const ask = (rows: [string,string][]) => rows.length === 0 ? null :
    1_000_000 - rows.reduce((best,[price]) => Math.max(best, Math.round(Number(price) * 1_000_000)), 0);
  const yesAskMicros = ask(no), noAskMicros = ask(yes);
  if (yesAskMicros !== null && noAskMicros !== null && yesAskMicros + noAskMicros <= 1_000_000) return null;
  return {yesAskMicros, noAskMicros, missingAsk: !yes.length && !no.length ? "BOTH" :
    !yes.length ? "NO" : !no.length ? "YES" : null};
}

export function recentBrtiGapsIncomplete(ticks: BrtiTick[]) {
  const last = ticks.at(-1);
  if (!last) return true;
  const recent = ticks.filter(tick => tick.sourceAtMs >= last.sourceAtMs - 120_000);
  if (recent.length < 41) return true;
  for (let i = 1; i < recent.length; i++) {
    const gap = recent[i]!.sourceAtMs - recent[i - 1]!.sourceAtMs;
    if (gap < 500 || gap > 1_500) return true;
  }
  return false;
}

export function buildMarketInput(input: {
  ticker: string; openMs: number; closeMs: number; targetUsd: string; nowMs: number;
  ticks: BrtiTick[]; book: unknown; bookReceivedMs: number; seq: number;
}): { ok: true; market: MarketInput } | { ok: false; reason: string } {
  const built = marketTerms(input);
  if (!built) return { ok: false, reason: "MARKET_TERMS" };
  if (input.ticks.length < 121) return { ok: false, reason: "BRTI_WINDOW_INCOMPLETE" };
  const frame = bookFrame(input.ticker, input.book, input.bookReceivedMs, input.seq);
  if (!frame) return { ok: false, reason: bookReadinessReason(input.book) ?? "BOOK_MISSING" };
  const ticks = input.ticks.slice(-121).map(tick => ({ sourceAtMs: tick.sourceAtMs, receivedAtMs: tick.receivedAtMs, priceUsd: tick.priceUsd }));
  const last = ticks.at(-1)!;
  // Before the final settlement minute, future closing samples do not exist and
  // must not be required. Inside the window, only already-published seconds count.
  const window = provisionalSettlementWindow(ticks, input.closeMs);
  if (window === undefined) return { ok: false, reason: "SETTLEMENT_WINDOW_INCOMPLETE" };
  return {
    ok: true,
    market: {
      terms: built.terms,
      status: { market: input.ticker, state: "active", result: null, readStartMs: input.nowMs, observedMs: last.sourceAtMs, receivedMs: input.nowMs },
      discovery: null,
      settlement: {
        market: input.ticker, openMs: input.openMs, closeMs: input.closeMs, nowMs: input.nowMs,
        targetUsd: input.targetUsd, reference: "BRTI_1HZ", officialTermsDigest: built.officialTermsDigest,
        ticks, window,
      },
      frames: [frame],
    },
  };
}

export type PublicMarketFetchDiagnostics = {
  attempts: number;
  lastMarketHttpStatus: number | null;
  lastBookHttpStatus: number | null;
  lastError: string | null;
  lastDurationMs: number | null;
  failures: number;
  successes: number;
};

let publicMarketFetchDiagnostics: PublicMarketFetchDiagnostics = {
  attempts: 0, lastMarketHttpStatus: null, lastBookHttpStatus: null, lastError: null,
  lastDurationMs: null, failures: 0, successes: 0,
};

export function strikePublicMarketFetchDiagnostics(): PublicMarketFetchDiagnostics {
  return { ...publicMarketFetchDiagnostics };
}

function retryableHttp(status: number) {
  // A 429 pauses this unsigned origin, including ARM metadata. Retrying after
  // 150ms would consume more of the same provider budget while ARM is held.
  return status >= 500;
}

async function getPublicJson(fetchImpl: typeof fetch, path: string) {
  const attempt = beginPublicKalshiRead(fetchImpl, path);
  if (attempt.blocked) {
    emitReadRateLimitDiagnostic(attempt.blocked);
    throw Error("public_market_read_cooldown");
  }
  const response = await fetchImpl(KALSHI_READ + path, {
    method: "GET", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(8_000),
    headers: { accept: "application/json" },
  });
  if (response.status === 429) {
    emitReadRateLimitDiagnostic(attempt.limited(response.headers.get("retry-after")));
  }
  const json = response.ok ? await response.json() : null;
  if (response.ok) attempt.success();
  return { response, json };
}

// Use the existing final attempt after the publication second, even if
// the previous response was a transient listing failure. Never relabel
// an outage as a normal rollover or retry a quota/authorization refusal.
export function listingRetryDelay(nowMs: number, delay: number, finalRetry: boolean, listing: boolean) {
  const phase = nowMs % STRIKE.durationMs;
  if (!listing || !finalRetry || delay <= 0 || phase >= 1_010) return delay;
  return Math.max(delay, 1_010 - phase);
}

export async function fetchPublicMarket(
  fetchImpl: typeof fetch = fetch,
  options: { attempts?: number; retryDelayMs?: number; readJson?: StrikeMarketJsonReader; clock?: () => number } = {},
) {
  const attempts = Math.max(1, options.attempts ?? 3);
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 150);
  const now = options.clock ?? Date.now;
  const started = now();
  let sawReadFailure = false;
  // An active owner uses one signed, quota-admitted transport. Idle diagnostics
  // retain the public reader. A failed signed read never falls back to unsigned.
  const getJson = options.readJson
    ? async(path:string)=>({response:{ok:true,status:200},json:await options.readJson!(path)})
    : (path:string)=>getPublicJson(fetchImpl,path);
  let stage: "MARKET" | "BOOK" = "MARKET";
  let lastReason: "MARKET_UNAVAILABLE" | "BOOK_UNAVAILABLE" | "MARKET_CLOCK" | "MARKET_ROLLOVER_PENDING" = "MARKET_UNAVAILABLE";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    publicMarketFetchDiagnostics.attempts++;
    try {
      stage = "MARKET";
      const marketRead = await getJson("/markets?series_ticker=KXBTC15M&status=open&limit=5");
      publicMarketFetchDiagnostics.lastMarketHttpStatus = marketRead.response.status;
      if (!marketRead.response.ok) {
        sawReadFailure = true;
        lastReason = "MARKET_UNAVAILABLE";
        publicMarketFetchDiagnostics.lastError = `MARKET_HTTP_${marketRead.response.status}`;
        if (!retryableHttp(marketRead.response.status) || attempt === attempts) break;
      } else {
        const body = marketRead.json as { markets?: Array<Record<string, unknown>> };
        if (!Array.isArray(body?.markets)) throw Error("market_list_invalid");
        const observed = now();
        // Listings may overlap at the boundary. Select a unique, currently
        // tradable interval and never request the previous contract's book.
        const rows = body.markets.filter(item => typeof item?.ticker === "string" &&
          TICKER.test(item.ticker) && (item.status === "active" || item.status === "open"));
        const windows = rows.map(row => ({row, openMs: Date.parse(String(row.open_time ?? "")),
          closeMs: Date.parse(String(row.close_time ?? ""))}));
        const current = windows.filter(w => w.openMs <= observed && observed < w.closeMs);
        if (windows.some(w => !Number.isFinite(w.openMs) || w.openMs % STRIKE.durationMs !== 0 ||
            w.closeMs !== w.openMs + STRIKE.durationMs) || current.length > 1) {
          publicMarketFetchDiagnostics.lastError = "MARKET_CLOCK";
          publicMarketFetchDiagnostics.lastDurationMs = now() - started;
          publicMarketFetchDiagnostics.failures++;
          return { ok: false as const, reason: "MARKET_CLOCK" };
        }
        const selected = current[0];
        if (!selected) {
          // Only a valid empty page or exactly adjacent listings can indicate
          // a normal rollover. Preserve outages, malformed pages and 429s.
          const boundary = observed - observed % STRIKE.durationMs;
          const adjacent = windows.length === body.markets.length &&
            windows.every(w => w.closeMs === boundary || w.openMs === boundary + STRIKE.durationMs);
          lastReason = !sawReadFailure && adjacent && observed - boundary < STRIKE.minRemainingMs
            ? "MARKET_ROLLOVER_PENDING" : "MARKET_UNAVAILABLE";
          publicMarketFetchDiagnostics.lastError = "MARKET_ROW_MISSING";
        } else {
          const {row, openMs, closeMs} = selected;
          const ticker = String(row.ticker);
          const targetUsd = String(row.floor_strike ?? "");
          stage = "BOOK";
          const bookRead = await getJson(`/markets/${encodeURIComponent(ticker)}/orderbook`);
          publicMarketFetchDiagnostics.lastBookHttpStatus = bookRead.response.status;
          const bookReceivedMs = now();
          if (!bookRead.response.ok) {
            sawReadFailure = true;
            lastReason = "BOOK_UNAVAILABLE";
            publicMarketFetchDiagnostics.lastError = `BOOK_HTTP_${bookRead.response.status}`;
            if (!retryableHttp(bookRead.response.status) || attempt === attempts) break;
          } else if (bookReceivedMs < observed || bookReceivedMs >= closeMs) {
            // The request crossed close. Discard both responses and start
            // again with a fresh listing within the original attempt budget.
            lastReason = !sawReadFailure && bookReceivedMs >= closeMs &&
              bookReceivedMs - closeMs < STRIKE.minRemainingMs ? "MARKET_ROLLOVER_PENDING" : "MARKET_CLOCK";
            publicMarketFetchDiagnostics.lastError = lastReason;
          } else {
            publicMarketFetchDiagnostics.lastError = null;
            publicMarketFetchDiagnostics.lastDurationMs = now() - started;
            publicMarketFetchDiagnostics.successes++;
            return {
              ok: true as const, ticker, openMs, closeMs, targetUsd,
              book: bookRead.json, bookReceivedMs,
            };
          }
        }
      }
    } catch (error) {
      sawReadFailure = true;
      lastReason = stage === "BOOK" ? "BOOK_UNAVAILABLE" : "MARKET_UNAVAILABLE";
      const cooldown = error instanceof Error && error.message === "public_market_read_cooldown";
      if (error instanceof StrikeMarketReadError) {
        if (stage === "BOOK") publicMarketFetchDiagnostics.lastBookHttpStatus = error.status;
        else publicMarketFetchDiagnostics.lastMarketHttpStatus = error.status;
        publicMarketFetchDiagnostics.lastError = error.code;
        if (error.status !== null && !retryableHttp(error.status)) break;
      } else {
        publicMarketFetchDiagnostics.lastError = cooldown ? "PUBLIC_READ_COOLDOWN"
          : error instanceof Error ? error.name : "MARKET_FETCH_ERROR";
      }
      if (cooldown) break;
    }
    if (attempt < attempts && retryDelayMs > 0) {
      const wait = listingRetryDelay(now(), retryDelayMs, attempt === attempts - 1,
        stage === "MARKET" || lastReason === "MARKET_ROLLOVER_PENDING");
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
  publicMarketFetchDiagnostics.lastDurationMs = now() - started;
  if (lastReason !== "MARKET_ROLLOVER_PENDING") publicMarketFetchDiagnostics.failures++;
  // A timeout, reconnect or temporary exchange error abstains this cycle.
  // The continuous worker stays up and evaluates the next observation.
  return { ok: false as const, reason: lastReason };
}
