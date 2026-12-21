const MODEL_IDS = [
  'A_SETTLEMENT', 'B_VOLATILITY', 'C_MOMENTUM', 'D_MEAN_REVERSION',
  'E_BOOK', 'F_DISCOVERY', 'G_SETTLEMENT_WINDOW',
];

const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

export function candidateModels(diagnostics) {
  const models = diagnostics?.candidates?.models;
  if (!models || typeof models !== 'object') return null;
  const out = {};
  for (const id of MODEL_IDS) {
    const p = Number(models[id]);
    if (Number.isFinite(p) && p > 0 && p < 1) out[id] = p;
  }
  return Object.keys(out).length === MODEL_IDS.length ? out : null;
}

function brier(rows, pick) {
  const scored = rows.filter(row => Number.isFinite(pick(row)) && (row.outcome?.result === 'yes' || row.outcome?.result === 'no'));
  if (!scored.length) return { markets: 0, brier: null };
  return {
    markets: scored.length,
    brier: mean(scored.map(row => {
      const yes = Number(row.outcome.result === 'yes');
      return (pick(row) - yes) ** 2;
    })),
  };
}

function scoreSet(rows) {
  const market = brier(rows, row => row.marketImplied);
  return {
    markets: rows.length,
    models: Object.fromEntries(MODEL_IDS.map(id => [id, brier(rows, row => row.candidateModels?.[id])])),
    marketImplied: market,
  };
}

function slice(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const label = key(row);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return Object.fromEntries([...groups].map(([label, subset]) => [label, scoreSet(subset)]));
}

/** Independent A–G scores on one decision per settled market. Chronological
 * holdout is reported separately. Favorable subsets are not promoted. */
export function candidateReport(rows) {
  const ordered = (rows ?? []).filter(row => Number.isFinite(row.p) && row.outcome)
    .sort((a, b) => (a.closeMs ?? 0) - (b.closeMs ?? 0));
  const withCandidates = ordered.filter(row => row.candidateModels);
  const cut = Math.floor(withCandidates.length * 0.7);
  const development = withCandidates.slice(0, cut);
  const holdout = withCandidates.slice(cut);
  return {
    unit: 'MARKET',
    adopted: 'A_SETTLEMENT',
    promoted: false,
    baseline: 'A_SETTLEMENT',
    scoredMarkets: ordered.length,
    candidateMarkets: withCandidates.length,
    missingCandidateMarkets: ordered.length - withCandidates.length,
    all: scoreSet(withCandidates),
    development: scoreSet(development),
    holdout: scoreSet(holdout),
    regimes: {
      volatility: slice(withCandidates, row => row.regime ?? 'UNKNOWN'),
      momentum: slice(withCandidates, row => !Number.isFinite(row.momentum) ? 'UNKNOWN' : Math.abs(row.momentum) >= 1 ? 'STRONG' : 'WEAK'),
      meanReversion: slice(withCandidates, row => !Number.isFinite(row.meanReversionGap) ? 'UNKNOWN' : row.meanReversionGap > 0 ? 'ABOVE_MEAN' : 'BELOW_MEAN'),
      liquidity: slice(withCandidates, row => row.liquidityContracts == null ? 'UNKNOWN' : row.liquidityContracts >= 50 ? 'HIGH' : 'LOW'),
      settlementWindow: slice(withCandidates, row => row.remainingMs == null ? 'UNKNOWN' : row.remainingMs <= 60_000 ? 'LATE' : 'EARLY'),
    },
    note: 'Candidate Brier scores are descriptive. A favorable historical subset is not an adopted model.',
  };
}
