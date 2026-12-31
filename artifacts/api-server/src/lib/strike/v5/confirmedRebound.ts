/**
 * Separate from Extreme Reversal: this looks for a recovery at the end of
 * minute 14. No final-minute high, settlement, owner state or order authority.
 * One evaluation per ticker. Prices in integer microdollars.
 */
export const REBOUND = Object.freeze({
  id: "strike-v5-confirmed-up-rebound-2",
  executionAuthority: "NONE",
  entryDelayMs: 1_000,
  maxContracts: 50,
  maxBookAgeMs: 1_000,
  maxSlippageMicros: 5_000,
  maxAskMicros: 100_000,
});

export type ReboundBar = Readonly<{
  endMs: number;
  closeAsk: number;
  lowAsk: number;
  lowTrade: number;
  volumeHundredths: number;
}>;

export type ReboundMarket = Readonly<{
  ticker: string;
  closeMs: number;
  previous: ReboundBar;
  recovery: ReboundBar;
}>;

export function validPrice(p: number) {
  // KXBTC15M tapered_deci_cent. Orders cannot cross the 10-cent
  // boundary by rounding the maximum acceptable buy price upward.
  return Number.isSafeInteger(p) && p > 0 && p < 1_000_000 &&
    p % (p <= 100_000 || p >= 900_000 ? 1_000 : 10_000) === 0;
}

export function confirmedRebound(m: ReboundMarket) {
  const { previous, recovery, ticker, closeMs } = m;
  if (typeof ticker !== "string" || !/^KXBTC15M-[A-Z0-9-]{8,64}$/.test(ticker) ||
      !Number.isSafeInteger(closeMs) || closeMs <= 900_000 || closeMs % 900_000 ||
      previous.endMs !== closeMs - 120_000 || recovery.endMs !== closeMs - 60_000 ||
      ![previous.closeAsk, recovery.closeAsk, recovery.lowAsk, recovery.lowTrade].every(validPrice) ||
      !Number.isSafeInteger(recovery.volumeHundredths) || recovery.volumeHundredths < 1 ||
      previous.closeAsk <= 17_000 || recovery.lowAsk > 16_000 || recovery.lowTrade >= 16_000 ||
      recovery.closeAsk <= 50_000 || recovery.closeAsk > REBOUND.maxAskMicros) return null;
  return {
    rule: REBOUND.id, executionAuthority: REBOUND.executionAuthority,
    ticker, signalMs: recovery.endMs, signalAskMicros: recovery.closeAsk,
    limitMicros: Math.min(REBOUND.maxAskMicros, recovery.closeAsk + REBOUND.maxSlippageMicros),
  } as const;
}

export type ReboundQuote = Readonly<{
  ticker: string;
  requestedMs: number;
  receivedMs: number;
  yesBidMicros: number;
  yesAskMicros: number;
  yesAskDepthHundredths: number;
}>;

/** A single public snapshot can measure displayed quantity only.
 * The REST round trip is not a signed exchange source timestamp. */
export function inspectRebound(m: ReboundMarket, book: ReboundQuote, nowMs: number) {
  const signal = confirmedRebound(m);
  if (!signal) return { status: "NO_PATTERN" } as const;
  const start = signal.signalMs + REBOUND.entryDelayMs;
  if (book.ticker !== signal.ticker ||
      ![nowMs, book.requestedMs, book.receivedMs].every(Number.isSafeInteger) ||
      book.requestedMs < start || book.receivedMs < book.requestedMs ||
      nowMs < book.receivedMs || nowMs >= start + REBOUND.maxBookAgeMs ||
      !validPrice(book.yesAskMicros) || !validPrice(book.yesBidMicros) ||
      book.yesBidMicros >= book.yesAskMicros ||
      !Number.isSafeInteger(book.yesAskDepthHundredths) || book.yesAskDepthHundredths < 1) {
    return { status: "UNVERIFIED_QUOTE" } as const;
  }
  return {
    ...signal,
    status: book.yesAskMicros <= signal.limitMicros ? "ASK_OBSERVED" : "ABOVE_LIMIT",
    askMicros: book.yesAskMicros,
    displayedHundredths: book.yesAskDepthHundredths,
    delayMs: book.receivedMs - signal.signalMs,
  } as const;
}
