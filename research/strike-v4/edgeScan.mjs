import { takerFee } from './complementary.mjs';

const FRICTION = 0.0045;
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function sideEconomics(row) {
  if (!Number.isFinite(row.p) || !Number.isFinite(row.yesAsk) || !Number.isFinite(row.noAsk)) return null;
  const yesGross = row.p - row.yesAsk;
  const noGross = (1 - row.p) - row.noAsk;
  const side = yesGross >= noGross
    ? { side: 'YES', gross: yesGross, ask: row.yesAsk, bid: row.yesBid, prob: row.p }
    : { side: 'NO', gross: noGross, ask: row.noAsk, bid: row.noBid, prob: 1 - row.p };
  const takerFeeValue = Number.isFinite(row.feeMicros) ? row.feeMicros / 1_000_000 : takerFee(side.ask);
  const makerFeeValue = 0;
  const takerNet = side.gross - takerFeeValue - FRICTION;
  const makerGross = Number.isFinite(side.bid) ? side.prob - side.bid : null;
  const makerNet = Number.isFinite(makerGross) ? makerGross - makerFeeValue : null;
  return { ...side, takerFee: takerFeeValue, takerNet, makerGross, makerNet, spread: row.spread ?? null, uncertainty: row.uncertainty ?? null };
}

export function bottleneck(row) {
  if (!Number.isFinite(row.p)) return 'MISSING_EVIDENCE';
  const econ = sideEconomics(row);
  if (!econ) return 'MISSING_EVIDENCE';
  if (!(econ.gross > 0)) return 'NEGATIVE_GROSS_EXPECTED_VALUE';
  if (!(econ.takerNet > 0)) return econ.spread > 0.02 ? 'SPREAD_OR_FEES' : 'FEES';
  if (Number.isFinite(econ.uncertainty) && !(econ.prob - econ.uncertainty - econ.ask - econ.takerFee - FRICTION > 0))
    return 'MODEL_UNCERTAINTY';
  if (!(Number(row.liquidityContracts) > 0)) return 'LIQUIDITY';
  if (row.entryEligible) return 'ENTRY_ELIGIBLE';
  return 'EXECUTION_LIMITATION';
}

export function bottleneckReport(rows) {
  const counts = {};
  for (const row of rows ?? []) {
    const label = bottleneck(row);
    counts[label] = (counts[label] ?? 0) + 1;
  }
  return {
    unit: 'MARKET',
    scoredMarkets: (rows ?? []).filter(row => Number.isFinite(row.p)).length,
    missingEvidenceMarkets: (rows ?? []).filter(row => !Number.isFinite(row.p)).length,
    counts,
    parametersWeakened: false,
    note: 'Bottlenecks use frozen fees, friction and uncertainty. Thresholds were not relaxed to create trades.',
  };
}

export function makerTakerReport(rows) {
  const scored = (rows ?? []).map(sideEconomics).filter(Boolean);
  const makerAvailable = scored.filter(row => Number.isFinite(row.makerNet));
  return {
    unit: 'MARKET',
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
    seriesFeeType: 'quadratic',
    takerRate: 0.07,
    makerRate: 0,
    makerFeeClass: 'KXBTC15M_MAKER_MULTIPLIER_0',
    scoredMarkets: scored.length,
    meanTakerNet: mean(scored.map(row => row.takerNet)),
    meanMakerNetIfFilled: mean(makerAvailable.map(row => row.makerNet)),
    makerPriceImprovement: mean(makerAvailable.map(row => row.ask - row.bid)),
    fillProbability: 'UNMEASURED',
    queuePosition: 'UNMEASURED',
    cancellationLatency: 'UNMEASURED',
    adverseSelection: 'UNMEASURED',
    passiveOrdersQualified: false,
    passiveOrdersEnabled: false,
    note: 'Maker economics assume a fill at the bid with zero maker fee. Fill probability and queue position are unmeasured, so passive orders stay unqualified.',
  };
}

export function settlementWindowEconomics(rows, horizonReports) {
  const late = (rows ?? []).filter(row => Number.isFinite(row.p) && Number.isFinite(row.remainingMs) && row.remainingMs <= 60_000);
  const early = (rows ?? []).filter(row => Number.isFinite(row.p) && Number.isFinite(row.remainingMs) && row.remainingMs > 60_000);
  const score = subset => {
    if (!subset.length) return { markets: 0, modelBrier: null, marketBrier: null };
    const yes = row => Number(row.outcome?.result === 'yes');
    const paired = subset.filter(row => Number.isFinite(row.marketImplied));
    return {
      markets: subset.length,
      modelBrier: mean(subset.map(row => (row.p - yes(row)) ** 2)),
      marketBrier: paired.length ? mean(paired.map(row => (row.marketImplied - yes(row)) ** 2)) : null,
      pairedMarkets: paired.length,
    };
  };
  return {
    officialSettlement: 'CF_BRTI_60S_AVERAGE_VS_OPENING_60S_AVERAGE',
    roundingDigits: 2,
    comparison: 'greater_or_equal',
    lateScore: score(late),
    earlyScore: score(early),
    horizons: Object.fromEntries(['60s', '30s', '15s'].map(id => [id, {
      scoredMarkets: horizonReports?.[id]?.scoredMarkets ?? 0,
      missingMarkets: horizonReports?.[id]?.missingMarkets ?? 0,
      modelBrier: horizonReports?.[id]?.calibration?.brier ?? null,
      marketBrier: horizonReports?.[id]?.marketImpliedBaseline?.marketBrier ?? null,
    }])),
    advantageEstablished: false,
    note: 'Late-market settlement mathematics are scored independently. A lower Brier score on a handful of markets is not an adopted advantage.',
  };
}

export function allocationReport(rows) {
  const eligible = (rows ?? []).filter(row => row.entryEligible);
  return {
    methodFrozen: 'UNCERTAINTY_ADJUSTED_QUARTER_KELLY',
    comparison: 'FIXED_ONE_CONTRACT',
    eligibleMarkets: eligible.length,
    status: eligible.length ? 'MODELED_COMPARISON_AVAILABLE' : 'UNAVAILABLE_NO_ENTRY_ELIGIBLE_MARKETS',
    martingale: false,
    lossChasing: false,
    adopted: false,
    class: 'MODELED_NOT_EXCHANGE_CONFIRMED',
  };
}
