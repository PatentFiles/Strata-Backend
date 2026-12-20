const mean = (rows, fn) => rows.length ? rows.reduce((sum, row) => sum + fn(row), 0) / rows.length : null;

/** Attribution never promotes parameters. Missing legs stay missing. */
export function attribute(rows) {
  const settled = rows.filter(row => row.outcome && Number.isFinite(row.pYes));
  const traded = settled.filter(row => row.filled > 0 && Number.isFinite(row.netMicros));
  const driftWindow = settled.slice(-20);
  const prior = settled.slice(0, Math.max(0, settled.length - 20));
  const brier = list => mean(list, row => (row.pYes - Number(row.outcome.result === 'yes')) ** 2);
  const recent = brier(driftWindow);
  const baseline = brier(prior);
  return {
    markets: settled.length,
    fills: traded.length,
    probabilityError: mean(settled, row => Math.abs(row.pYes - Number(row.outcome.result === 'yes'))),
    entryPriceErrorMicros: mean(traded.filter(row => row.entryMicros != null && row.fairMicros != null),
      row => row.entryMicros - row.fairMicros),
    latencyMs: mean(traded.filter(row => row.latencyMs != null), row => row.latencyMs),
    fillQuality: mean(traded.filter(row => row.requested > 0), row => row.filled / row.requested),
    adverseSelectionMicros: mean(traded.filter(row => row.adverseMicros != null), row => row.adverseMicros),
    exitTimingMicros: mean(traded.filter(row => row.exitMicros != null && row.holdMicros != null),
      row => row.exitMicros - row.holdMicros),
    settlementMicros: mean(traded.filter(row => row.settlementMicros != null), row => row.settlementMicros),
    feesMicros: mean(traded.filter(row => row.feeMicros != null), row => row.feeMicros),
    sizeContracts: mean(traded.filter(row => row.filled != null), row => row.filled),
    netExpectancyMicros: mean(traded, row => row.netMicros),
    drift: {
      recentMarkets: driftWindow.length,
      priorMarkets: prior.length,
      recentBrier: recent,
      priorBrier: baseline,
      flagged: prior.length >= 20 && driftWindow.length >= 20 && recent > baseline + 0.05,
      promoted: false,
    },
    profitabilityEstablished: false,
  };
}

export function candidateParameters() {
  return { promoted: false, reason: 'UNVALIDATED_PARAMETERS_STAY_OFFLINE' };
}
