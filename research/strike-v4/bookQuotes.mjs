const round4 = value => value == null ? null : Math.round(value * 10_000) / 10_000;

/** Kalshi REST orderbook_fp ladders list YES bids and NO bids only, ascending.
 * The executable bid is the highest price. A YES ask is the complement of the
 * best NO bid. Midpoint probability is a comparison statistic, not a fill price. */
export const MARKET_IMPLIED_METHOD = 'YES_BID_ASK_MIDPOINT';
export const EXECUTABLE_PRICE_METHOD = 'SIDE_ASK_FROM_OPPOSITE_BID';

export function bestBid(levels) {
  if (!Array.isArray(levels) || !levels.length) return null;
  let top = null;
  for (const level of levels) {
    const price = Number(level?.[0]);
    if (Number.isFinite(price) && (top == null || price > top)) top = price;
  }
  return top;
}

export function depth(levels) {
  return Array.isArray(levels) ? levels.reduce((sum, level) => sum + Number(level[1] || 0), 0) : null;
}

function finitePrice(value) {
  const price = Number(value);
  return Number.isFinite(price) && price > 0 && price < 1 ? price : null;
}

/** Reconstruct contemporaneous quotes from stored scalars or raw Kalshi ladders. */
export function quoteBook(book) {
  if (!book || book.missing) {
    return {
      yesBid: null, noBid: null, yesAsk: null, noAsk: null, spread: null,
      yesLiquidityContracts: null, noLiquidityContracts: null, liquidityContracts: null,
      marketImplied: null, executable: false, method: MARKET_IMPLIED_METHOD,
    };
  }
  const yesBids = book.yesBids ?? book.orderbook_fp?.yes_dollars ?? null;
  const noBids = book.noBids ?? book.orderbook_fp?.no_dollars ?? null;
  const yesBid = finitePrice(book.yesBid) ?? finitePrice(bestBid(yesBids));
  const noBid = finitePrice(book.noBid) ?? finitePrice(bestBid(noBids));
  const yesAsk = finitePrice(book.yesAsk) ?? (noBid == null ? null : round4(1 - noBid));
  const noAsk = finitePrice(book.noAsk) ?? (yesBid == null ? null : round4(1 - yesBid));
  const yesLiquidity = Number(book.yesLiquidityContracts ?? depth(yesBids));
  const noLiquidity = Number(book.noLiquidityContracts ?? depth(noBids));
  const liquidity = (Number.isFinite(yesLiquidity) ? yesLiquidity : 0) + (Number.isFinite(noLiquidity) ? noLiquidity : 0);
  const spread = yesAsk != null && yesBid != null ? round4(yesAsk - yesBid) : null;
  const uncrossed = yesBid != null && yesAsk != null && noBid != null && noAsk != null
    && yesAsk >= yesBid && noAsk >= noBid && spread != null && spread >= 0;
  const marketImplied = uncrossed ? round4((yesBid + yesAsk) / 2) : null;
  return {
    yesBid, noBid, yesAsk, noAsk, spread,
    yesLiquidityContracts: Number.isFinite(yesLiquidity) ? yesLiquidity : null,
    noLiquidityContracts: Number.isFinite(noLiquidity) ? noLiquidity : null,
    liquidityContracts: liquidity > 0 ? liquidity : (Number.isFinite(Number(book.liquidityContracts)) ? Number(book.liquidityContracts) : null),
    marketImplied,
    executable: Boolean(uncrossed && liquidity > 0 && yesAsk > 0 && noAsk > 0),
    method: MARKET_IMPLIED_METHOD,
    executableMethod: EXECUTABLE_PRICE_METHOD,
  };
}

export function bookTime(book) {
  const value = book?.observedMs ?? book?.receivedMs;
  return Number.isFinite(value) ? value : null;
}
