import { SequencedBooks, type BookEnvelope } from "../../warren-value/v3/book";
import { normalCdf, valueSettlement, type SettlementInput } from "../../warren-value/v3/model";
import { fresh, hash, int } from "../../warren-value/v3/spec";
import { check, digest, STRIKE as S } from "./spec";

export type MarketInput = {
  settlement: SettlementInput;
  terms: {
    market: string; openMs: number; closeMs: number; targetUsd: string;
    source: "CF_BRTI"; roundDigits: 2; comparison: "greater_or_equal";
    windowMs: 60000; rulesDigest: string; tickMicros: number;
  };
  status: { market: string; readStartMs: number; observedMs: number; receivedMs: number; state: "active"; result: null };
  frames: BookEnvelope[];
  discovery: null | {
    venue: "COINBASE_BTC_USD"; priceUsd: number; observedMs: number; receivedMs: number;
  };
};

// A rollover is not permission to reuse the previous market, quote or signal.
export function classifyRead(code: string, openMs: number, startMs: number, endMs: number) {
  const close = openMs + S.durationMs;
  if (code === "direct_live_worker_lease_changed") return "CUSTODY_REFUSED";
  if (code === "direct_entry_exact_market_expired_during_read" && int(openMs, 1) &&
      openMs % S.durationMs === 0 && int(startMs, openMs, close - 1) &&
      int(endMs, close, close + S.durationMs - 1)) return "ROLLOVER_DISCARD";
  return "INVALID_EVIDENCE";
}

export function intelligence(input: MarketInput) {
  const { settlement: s, status, terms, discovery, frames } = input;
  const { nowMs: now, market, ticks } = s;
  check(terms.market === market && /^KXBTC15M-\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])(?:00|15|30|45)(?:-(?:00|15|30|45))?$/.test(market) &&
    terms.openMs === s.openMs && terms.closeMs === s.closeMs && terms.source === "CF_BRTI" &&
    terms.roundDigits === S.roundingDigits && terms.comparison === S.comparison &&
    terms.windowMs === S.windowMs && terms.targetUsd === s.targetUsd &&
    /^\d{1,9}(\.\d{1,2})?$/.test(terms.targetUsd) && hash(terms.rulesDigest) &&
    digest(terms) === s.officialTermsDigest, "terms");
  const disposition = classifyRead("direct_entry_exact_market_expired_during_read",
    s.openMs, status.readStartMs, status.receivedMs);
  check(disposition !== "ROLLOVER_DISCARD" || status.market !== market ||
    s.closeMs !== s.openMs + S.durationMs, "rollover_discard");
  check(status.market === market && status.state === "active" && status.result === null &&
    int(status.readStartMs, s.openMs, status.receivedMs) && fresh(status.readStartMs, now, S.maxAgeMs) &&
    int(status.observedMs, s.openMs, status.receivedMs) && fresh(status.receivedMs, now, S.maxAgeMs) &&
    fresh(status.observedMs, now, S.maxAgeMs), "market_invalid");

  const baseline = valueSettlement(s);
  const last = ticks.at(-1)!;
  // Preserve original millisecond source clocks. V3 already rejects gaps outside
  // 0.5–1.5 s and future receipts; do not restamp evidence onto whole seconds.
  check(ticks.every((t, i) => int(t.sourceAtMs, 1) &&
    (!i || t.sourceAtMs > ticks[i - 1]!.sourceAtMs)), "benchmark_cadence");
  const books = new SequencedBooks();
  check(Array.isArray(frames) && frames.length > 0, "no_book");
  for (const frame of frames) {
    check(int(frame.receivedAtMs, 1, now) && books.apply(frame).ok, "book_sequence");
  }
  const book = books.current(market, now, terms.tickMicros);
  check(book && terms.tickMicros % 100 === 0 &&
    [...book.yesBids, ...book.noBids].every(l => l.priceMicros % terms.tickMicros === 0), "book_invalid");
  const bid = book.yesBids[0]!, ask = book.noBids[0]!;
  const bidQ = bid.quantityHundredths, askQ = ask.quantityHundredths;
  const yesAskMicros = 1_000_000 - ask.priceMicros;
  const micropriceMicros = (bid.priceMicros * askQ + yesAskMicros * bidQ) / (bidQ + askQ);
  const imbalance = (bidQ - askQ) / (bidQ + askQ);
  const prices = ticks.slice(-S.shortVolSeconds - 1).map(t => Number(t.priceUsd));
  const spot = prices.at(-1)!;
  const changes = prices.slice(1).map((p, i) => p - prices[i]!);
  const shortSigma = Math.sqrt(changes.reduce((a, d) => a + d * d, 0) / changes.length);
  const ratio = shortSigma / baseline.sigmaUsdPerSqrtSecond;
  const regime = ratio >= S.volatileRatioPpm / 1e6 ? "VOLATILE" :
    ratio <= S.quietRatioPpm / 1e6 ? "QUIET" : "NORMAL";
  const momentum = (spot - prices[0]!) / changes.length;
  const acceleration = changes.at(-1)! - changes.at(-2)!;
  const meanReversionGap = prices.reduce((a, p) => a + p, 0) / prices.length - spot;
  if (discovery !== null) {
    check(discovery.venue === "COINBASE_BTC_USD" && Number.isFinite(discovery.priceUsd) &&
      discovery.priceUsd > 0 && fresh(discovery.observedMs, now, S.maxAgeMs) &&
      int(discovery.receivedMs, discovery.observedMs, now) &&
      Math.abs(discovery.observedMs - last.sourceAtMs) <= S.maxBasisSkewMs, "discovery_clock");
  }
  const basis = discovery === null ? null : discovery.priceUsd - spot;
  // A continuous midpoint has zero mass. Stress the entire half-cent instead
  // of assuming a particular exchange tie-break for an exact midpoint.
  const halfCent = 0.5 / 10 ** S.roundingDigits;
  const distance = baseline.forecastClosingAverageUsd - Number(s.targetUsd) + halfCent;
  const std = baseline.settlementStdDevUsd;
  const normalizedDistance = distance / std;
  const yesProbability = normalCdf(normalizedDistance);
  const scale = baseline.remainingSamples / 60;
  // Local sensitivity at the same time and volatility. Undo only the
  // latest spot move before averaging starts. Never overwrite a fixing.
  const priorSpotYes = baseline.observedSamples === 0
    ? normalCdf((distance - changes.at(-1)! * scale) / std) : yesProbability;
  const lastTickYesDelta = yesProbability - priorSpotYes;
  // Separate stress, not a forecast. If the net change over the existing
  // short volatility window repeats once, how far could fair value fall?
  // Never add trend to the nominal model, extrapolate fixed samples or use
  // a partial window as if it were a complete one.
  const adverseScenario = baseline.observedSamples === 0 && changes.length === S.shortVolSeconds
    ? normalCdf((distance + (spot - prices[0]!) * scale) / std) : yesProbability;
  const continuationYesDelta = adverseScenario - yesProbability;
  const shift = Math.abs(basis ?? 0) * scale + halfCent;
  const stress = Math.max(1 + S.volatilityStressPpm / 1e6, ratio);
  let uncertainty = 0;
  for (const width of [std * stress, std / stress]) {
    for (const d of [distance - shift, distance + shift]) {
      uncertainty = Math.max(uncertainty, Math.abs(normalCdf(d / width) - yesProbability));
    }
  }
  uncertainty = Math.min(1, uncertainty + (S.uncertaintyFloorPpm +
    (basis === null ? S.missingDiscoveryPpm : 0)) / 1e6);
  return {
    book, yesAskMicros, noAskMicros: 1_000_000 - bid.priceMicros, imbalance, micropriceMicros,
    remainingMs: s.closeMs - now, observedSamples: baseline.observedSamples,
    remainingSamples: baseline.remainingSamples, forecastUsd: baseline.forecastClosingAverageUsd,
    requiredRemainingAverageUsd: baseline.requiredRemainingAverageUsd - halfCent / scale,
    sigma: baseline.sigmaUsdPerSqrtSecond, std, shortSigma, regime, momentum, acceleration,
    meanReversionGap, threeMinuteMoveUsd: spot - Number(ticks.at(-180)?.priceUsd ?? ticks[0]!.priceUsd), basis, normalizedDistance, yesProbability, noProbability: 1 - yesProbability,
    lastTickYesDelta, continuationYesDelta, uncertainty, calibrated: false as const,
  };
}
export type Intelligence = ReturnType<typeof intelligence>;
