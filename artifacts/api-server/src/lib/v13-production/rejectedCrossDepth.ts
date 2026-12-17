import type { ReadonlyResearchBook, ResearchBookLevel } from "../forwardTestOrderbookDepth";
import type { SequencedKalshiBook } from "../strataResearchMarketStreams";

// No access to the observer's transport, signer, timers or subscriptions.
// Installed only by the existing opt-in research observer. The order worker
// never imports the observer or starts it by requesting telemetry.
let current: (() => SequencedKalshiBook | null) | undefined;
export function setResearchDepthView(view?: () => SequencedKalshiBook | null) {
  current = view;
}

const MAX_LEVELS = 32;
const validTime = (n:number) => Number.isSafeInteger(n) && n > 0;
function bids(levels:ResearchBookLevel[]) {
  if (!Array.isArray(levels) || !levels.length || levels.length > 1000) return null;
  const seen = new Set<number>();
  for (const {priceTicks:p, contractsHundredths:q} of levels) {
    if (!Number.isSafeInteger(p) || p < 1 || p >= 10000 || seen.has(p) ||
        !Number.isSafeInteger(q) || q < 1 || q > 1_000_000_000) return null;
    seen.add(p);
  }
  return Math.max(...seen);
}

/** A bounded, advisory snapshot of visible asks, never executable evidence.
 * Pairs are [price in 1/10000 dollars, quantity in hundredths of a contract].
 * No cached market, polling or subsequent observation may fill in missing data. */
export function rejectedCrossDepth(market:string|null|undefined,direction:string|null|undefined,
  at:number,observedBook?:ReadonlyResearchBook) {
  const side = direction === "UP" ? "YES" : direction === "DOWN" ? "NO" : null;
  const origin = observedBook ? "OBSERVED_PUBLIC_REST" : "SHADOW_SEQUENCED_WS";
  const base = {side,origin,executionVerified:false};
  const missing = (reason:string) => ({...base,status:"UNAVAILABLE",reason});
  try {
    if (!side || !market || !/^KXBTC15M-[A-Z0-9-]{5,90}$/.test(market) || !validTime(at)) return missing("scope");
    let book = observedBook;
    let sequence:number|null = null, subscription:number|null = null;
    if (!book) {
      if (!current) return missing("observer_disabled");
      const stream = current();
      if (!stream) return missing("observer_unavailable");
      if (stream.ticker !== market) return missing("ticker_mismatch");
      const state = stream.get(at);
      if (!state.ready || state.seq === null || state.sid === null)
        return missing(state.reason === "STALE_SEQUENCED_BOOK" ? "stale_or_future" : "snapshot_unproven");
      sequence = state.seq;
      subscription = state.sid;
      book = stream.asResearchBook(at) ?? undefined;
      if (!book || book.source !== "KALSHI_SEQUENCED_WEBSOCKET" ||
          book.timestampAuthority !== "KALSHI_EXCHANGE_SENDING_TIMESTAMP") return missing("snapshot_unproven");
    } else if (book.source !== "KALSHI_PUBLIC_REST" || book.timestampAuthority !== "LOCAL_RECEIPT_ONLY" ||
        typeof book.rawResponseDigest !== "string" || !/^[a-f0-9]{64}$/.test(book.rawResponseDigest)) return missing("provenance");
    if (book.ticker !== market) return missing("ticker_mismatch");
    const start = book.requestStartedAtMs, received = book.receivedAtMs;
    const completed = observedBook ? book.bodyCompletedAtMs : received;
    if (!validTime(start) || !validTime(received) || !completed || !validTime(completed) ||
        start > received || received > completed || completed > at || at-start > 5000 ||
        (!observedBook && at-received > 2500)) return missing("stale_or_future");
    const yes = bids(book.yesBids), no = bids(book.noBids);
    if (!yes || !no || yes + no > 10000) return missing("invalid_or_incomplete_book");
    const levels = side === "YES" ? book.noBids : book.yesBids;
    // Never mutate the actual book. Full quantity is retained at each of
    // the best 32 prices. Missing deeper levels cannot establish thinness.
    const asks = [...levels].sort((a,b)=>b.priceTicks-a.priceTicks).slice(0,MAX_LEVELS)
      .map(({priceTicks,contractsHundredths})=>[10000-priceTicks,contractsHundredths]);
    return {...base,status:levels.length > MAX_LEVELS ? "TRUNCATED" : "COMPLETE",
      sequence,subscription,sourceAtMs:start,receivedAtMs:received,completedAtMs:completed,
      ageMs:at-start,availableLevels:levels.length,askTicksAndHundredths:asks};
  } catch { return missing("capture_failed"); }
}
