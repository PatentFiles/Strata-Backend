import type { Snapshot } from "../v4/engine";

/**
 * Captures ORIGINAL point-in-time public market and BRTI data to augment the
 * already-operational Warren V4 live decision log. No orders, artificial
 * predictions, fee assumptions, DB writes or client credentials.
 *
 * The venue's orderbook is BID-only. Opposite-side highest BID determines
 * executable ASK. A best-level queue size is context, NOT proof of maker fills.
 */
export const V5_LIVE_EVIDENCE_VERSION = "WARREN_V5_GENUINE_MARKET_V1" as const;
type PriceLevel = readonly [string, string];
type BookSide = {
  priceMicros: number;
  quantityHundredths: number;
} | null;
export type V5LiveMarketEvidence = {
  v5EvidenceVersion: typeof V5_LIVE_EVIDENCE_VERSION;
  v5MarketOpenMs: number;
  v5MarketCloseMs: number;
  v5BookReceivedMs: number;
  v5BookSequence: number;
  v5YesBidMicros: number;
  v5NoBidMicros: number;
  v5YesAskMicros: number;
  v5NoAskMicros: number;
  v5YesBidDepthHundredths: number;
  v5NoBidDepthHundredths: number;
  v5BRTISourceAtMs: number;
  v5BRTIReceivedAtMs: number;
  v5MarketDataAgeMs: number;
  v5BookAgeMs: number;
  v5BRTIAgeMs: number;
  v5GenuineSource: true;
  v5ActualFillObserved: false;
};

/** Financial quantities use exact integer microdollars / hundredths. */
function bestBid(input: unknown): BookSide {
  if (!Array.isArray(input) || !input.length || input.length > 100_000) return null;
  let max: BookSide = null;
  for (const item of input) {
    if (!Array.isArray(item) || item.length < 2 ||
        typeof item[0] !== "string" || typeof item[1] !== "string" ||
        !/^(?:0|1)\.\d{4}$/.test(item[0]) ||
        !/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(item[1])) return null;
    const micros = Number(item[0].replace(".", "")) * 100;
    const [whole, fraction = ""] = item[1].split(".");
    const quantity = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isSafeInteger(micros) || micros <= 0 || micros >= 1_000_000 ||
        !Number.isSafeInteger(quantity) || quantity <= 0) return null;
    if (max === null || micros > max.priceMicros) {
      max = { priceMicros: micros, quantityHundredths: quantity };
    } else if (micros === max.priceMicros) {
      const previousQuantity: number = max.quantityHundredths;
      const total: number = previousQuantity + quantity;
      if (!Number.isSafeInteger(total)) return null;
      max = { priceMicros: micros, quantityHundredths: total };
    }
  }
  return max;
}

export function collectV5LiveMarketEvidence(
  x: Pick<Snapshot, "market">,
  observedAtMs: number,
): V5LiveMarketEvidence | null {
  if (!Number.isSafeInteger(observedAtMs)) return null;
  const s = x.market.settlement;
  const frame = x.market.frames.at(-1);
  const last = s.ticks.at(-1);
  if (!frame || !last || s.closeMs - s.openMs !== 900_000 ||
      observedAtMs < s.openMs || observedAtMs >= s.closeMs ||
      !Number.isSafeInteger(frame.receivedAtMs) ||
      !Number.isSafeInteger(frame.frame.seq) ||
      !Number.isSafeInteger(last.sourceAtMs) ||
      !Number.isSafeInteger(last.receivedAtMs) ||
      frame.frame.msg.market_ticker !== s.market ||
      x.market.terms.market !== s.market ||
      x.market.status.market !== s.market ||
      ![s.closeMs,s.openMs,s.nowMs].every(Number.isSafeInteger)) return null;
  const book = frame.frame.msg;
  const yes = bestBid(book.yes_dollars_fp);
  const no = bestBid(book.no_dollars_fp);
  if (!yes || !no) return null;
  const bookAge = observedAtMs - frame.receivedAtMs;
  const brtiAge = observedAtMs - last.sourceAtMs;
  const marketAge = observedAtMs - x.market.status.receivedMs;
  if (bookAge < 0 || bookAge > 5_000 ||
      brtiAge < 0 || brtiAge > 5_000 ||
      marketAge < 0 || marketAge > 5_000 ||
      last.receivedAtMs < last.sourceAtMs ||
      last.receivedAtMs > observedAtMs ||
      frame.receivedAtMs !== book.ts_ms) return null;
  const yesAsk = 1_000_000 - no.priceMicros;
  const noAsk = 1_000_000 - yes.priceMicros;
  if (yes.priceMicros >= yesAsk || no.priceMicros >= noAsk) return null;
  return {
    v5EvidenceVersion: V5_LIVE_EVIDENCE_VERSION,
    v5MarketOpenMs: s.openMs,
    v5MarketCloseMs: s.closeMs,
    v5BookReceivedMs: frame.receivedAtMs,
    v5BookSequence: frame.frame.seq,
    v5YesBidMicros: yes.priceMicros,
    v5NoBidMicros: no.priceMicros,
    v5YesAskMicros: yesAsk,
    v5NoAskMicros: noAsk,
    v5YesBidDepthHundredths: yes.quantityHundredths,
    v5NoBidDepthHundredths: no.quantityHundredths,
    v5BRTISourceAtMs: last.sourceAtMs,
    v5BRTIReceivedAtMs: last.receivedAtMs,
    v5MarketDataAgeMs: marketAge,
    v5BookAgeMs: bookAge,
    v5BRTIAgeMs: brtiAge,
    v5GenuineSource: true,
    v5ActualFillObserved: false,
  };
}
