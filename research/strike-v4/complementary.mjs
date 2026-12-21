import { quoteBook } from './bookQuotes.mjs';

const TAKER = 0.07;

export function takerFee(price) {
  if (!Number.isFinite(price) || price <= 0 || price >= 1) return null;
  return Math.ceil(TAKER * price * (1 - price) * 10_000) / 10_000;
}

/** Read-only complementary YES/NO scan. Combined asks on an uncrossed Kalshi
 * book equal 1 + spread, so a locked settlement arb is structurally unavailable
 * unless the book is inconsistent. Incomplete depth is not a locked fill. */
export function scanComplementary(book) {
  const quotes = quoteBook(book);
  if (!quotes.executable) {
    return {
      status: 'MISSING_OR_INCOMPLETE_BOOK',
      locked: false,
      incompleteFillRisk: true,
      combinedAsk: null,
      combinedFee: null,
      combinedCost: null,
      lockedEdge: null,
      yesDepth: quotes.yesLiquidityContracts,
      noDepth: quotes.noLiquidityContracts,
    };
  }
  const combinedAsk = quotes.yesAsk + quotes.noAsk;
  const combinedFee = takerFee(quotes.yesAsk) + takerFee(quotes.noAsk);
  const combinedCost = combinedAsk + combinedFee;
  const lockedEdge = 1 - combinedCost;
  const locked = lockedEdge > 0 && quotes.yesLiquidityContracts > 0 && quotes.noLiquidityContracts > 0;
  return {
    status: locked ? 'LOCKED_COMPLEMENTARY_EDGE' : 'NO_LOCKED_EDGE',
    locked,
    incompleteFillRisk: !(quotes.yesLiquidityContracts > 0 && quotes.noLiquidityContracts > 0),
    combinedAsk,
    combinedFee,
    combinedCost,
    lockedEdge,
    spread: quotes.spread,
    yesDepth: quotes.yesLiquidityContracts,
    noDepth: quotes.noLiquidityContracts,
    class: 'READ_ONLY_NOT_AN_ORDER',
  };
}

export function complementaryReport(books) {
  const scans = (books ?? []).map(scanComplementary);
  const executable = scans.filter(row => row.status !== 'MISSING_OR_INCOMPLETE_BOOK');
  const locked = scans.filter(row => row.locked);
  return {
    unit: 'MARKET',
    series: 'KXBTC15M',
    ordersSubmitted: 0,
    marketsScanned: scans.length,
    executableBooks: executable.length,
    lockedComplementaryEdges: locked.length,
    incompleteFillRiskMarkets: scans.filter(row => row.incompleteFillRisk).length,
    meanCombinedAsk: executable.length ? executable.reduce((sum, row) => sum + row.combinedAsk, 0) / executable.length : null,
    meanCombinedCost: executable.length ? executable.reduce((sum, row) => sum + row.combinedCost, 0) / executable.length : null,
    crossVenueEquivalents: {
      status: 'UNVERIFIED_SETTLEMENT_SPEC',
      adopted: false,
      note: 'No other venue was shown to settle on the same CF BRTI 60-second average versus the opening 60-second average.',
    },
    note: 'YES ask + NO ask on a consistent Kalshi book equals 1 + spread. Apparent discounts require a crossed or incomplete book and are not treated as locked fills.',
  };
}
