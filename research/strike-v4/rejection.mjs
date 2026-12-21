const MISSING_MARKET = new Set(['NO_OPEN_MARKET', 'MARKET_TERMS', 'MARKET_UNAVAILABLE', 'MARKET_CLOCK']);
const MISSING_BRTI = new Set(['BRTI_WINDOW_INCOMPLETE', 'WARMING_UP', 'HISTORY_INCOMPLETE', 'BRTI_MISSING', 'BRTI_STALE', 'BRTI_CLOCK', 'BRTI_PRICE', 'NOT_BRTI', 'BRTI_UNAVAILABLE']);
const VOLATILITY = /volatility_history_gap/;
const BOOK = new Set(['BOOK_MISSING', 'BOOK_UNAVAILABLE', 'book_provider_clock_invalid', 'strike_book_stale']);
const INVALID = new Set(['strike_market_invalid', 'rollover_discard', 'SETTLEMENT_WINDOW_INCOMPLETE', 'strike_rollover_discard']);

const FRICTION = 0.0045;

export function classifyReason(reason) {
  const value = String(reason ?? 'UNKNOWN');
  if (MISSING_MARKET.has(value)) return 'MISSING_MARKET_DATA';
  if (MISSING_BRTI.has(value)) return 'MISSING_BRTI';
  if (VOLATILITY.test(value)) return 'VOLATILITY_HISTORY_GAP';
  if (BOOK.has(value) || /book/i.test(value) && /stale|missing|clock/i.test(value)) return 'STALE_OR_MISSING_BOOK';
  if (INVALID.has(value) || /market_invalid|MARKET_CLOCK|rollover/i.test(value)) return 'INVALID_MARKET_STATE';
  if (value === 'CLOSE_GUARD') return 'EXECUTION_ELIGIBILITY';
  if (value === 'NO_BUDGET') return 'POSITION_SIZING';
  if (value === 'CORE_UNAVAILABLE') return 'INVALID_MARKET_STATE';
  return null;
}

function feeAt(price) {
  if (!Number.isFinite(price)) return 0;
  return 0.07 * price * (1 - price);
}

/** Classify a completed core evaluation. Thresholds are not changed. */
export function classifyEvaluation(decision) {
  if (!decision) return 'MISSING_MARKET_DATA';
  if (decision.missing) return classifyReason(decision.reason) ?? 'INVALID_MARKET_STATE';
  if (decision.entryEligible) return 'ENTRY_ELIGIBLE';
  if (decision.reason === 'CLOSE_GUARD' || (Number.isFinite(decision.remainingMs) && decision.remainingMs <= 5_000))
    return 'EXECUTION_ELIGIBILITY';
  const yesAsk = Number.isFinite(decision.yesAsk) ? decision.yesAsk
    : Number.isFinite(decision.yesAskMicros) ? decision.yesAskMicros / 1_000_000 : null;
  const noAsk = Number.isFinite(decision.noAsk) ? decision.noAsk
    : Number.isFinite(decision.noAskMicros) ? decision.noAskMicros / 1_000_000 : null;
  const p = decision.yesProbability;
  if (!Number.isFinite(p) || yesAsk == null || noAsk == null) return 'STALE_OR_MISSING_BOOK';
  const liquidity = Number(decision.liquidityContracts ?? decision.yesLiquidityContracts ?? 0)
    + Number(decision.noLiquidityContracts ?? 0);
  if (!(liquidity > 0) && decision.liquidityContracts != null) return 'INSUFFICIENT_LIQUIDITY';
  const yesGross = p - yesAsk;
  const noGross = (1 - p) - noAsk;
  const side = yesGross >= noGross ? { gross: yesGross, ask: yesAsk, prob: p } : { gross: noGross, ask: noAsk, prob: 1 - p };
  if (!(side.gross > 0)) return 'NEGATIVE_GROSS_EXPECTED_VALUE';
  const fee = Number.isFinite(decision.feeMicros) ? decision.feeMicros / 1_000_000 : feeAt(side.ask);
  const net = side.gross - fee - FRICTION;
  if (!(net > 0)) return 'NEGATIVE_FEE_ADJUSTED_EXPECTED_VALUE';
  const uncertainty = Number(decision.uncertainty);
  if (Number.isFinite(uncertainty) && !(side.prob - uncertainty - side.ask - fee - FRICTION > 0))
    return 'EXCESSIVE_MODEL_UNCERTAINTY';
  if (Number.isFinite(decision.adverseMicros) && side.gross - fee - 0.0025 - decision.adverseMicros / 1_000_000 <= 0)
    return 'ADVERSE_SELECTION';
  if (decision.reason === 'NO_BUDGET') return 'POSITION_SIZING';
  return 'EXECUTION_ELIGIBILITY';
}

export function countBy(rows, key) {
  const counts = {};
  for (const row of rows) {
    const label = typeof key === 'function' ? key(row) : row[key];
    if (!label) continue;
    counts[label] = (counts[label] ?? 0) + 1;
  }
  return counts;
}

const MISSING_EVIDENCE = new Set([
  'MISSING_CORE_EVALUATION', 'MISSING_MARKET_DATA', 'MISSING_BRTI', 'VOLATILITY_HISTORY_GAP',
  'STALE_OR_MISSING_BOOK', 'INVALID_MARKET_STATE',
]);

/** Market eligibility follows the scored close-30s decision, not an earlier observation. */
export function primaryConstraint(decisions, scoreDecision = null) {
  if (scoreDecision && scoreDecision.missing !== true
    && Number.isFinite(scoreDecision.yesProbability ?? scoreDecision.p)) {
    return classifyEvaluation({
      ...scoreDecision,
      missing: false,
      yesProbability: scoreDecision.yesProbability ?? scoreDecision.p,
    });
  }
  if (!decisions?.length) return 'MISSING_CORE_EVALUATION';
  const classes = decisions.map(classifyEvaluation).filter(label => label !== 'ENTRY_ELIGIBLE');
  const missing = classes.filter(label => MISSING_EVIDENCE.has(label));
  const economic = classes.filter(label => !MISSING_EVIDENCE.has(label));
  const pool = economic.length ? economic : missing.length ? missing : classes;
  if (!pool.length) return 'EXECUTION_ELIGIBILITY';
  const counts = countBy(pool, label => label);
  return Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'INVALID_MARKET_STATE';
}
