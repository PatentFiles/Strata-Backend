const clip = p => Math.min(1 - 1e-6, Math.max(1e-6, p));

function normalCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp(-z * z / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? 1 - p : p;
}

function sigmaUsd(samples) {
  if (samples.length < 6) return null;
  const diffs = [];
  for (let i = 1; i < samples.length; i++) {
    const dt = (samples[i].observedMs - samples[i - 1].observedMs) / 1000;
    if (dt > 0 && dt <= 2 && Number.isFinite(samples[i].priceUsd) && Number.isFinite(samples[i - 1].priceUsd)) {
      diffs.push((samples[i].priceUsd - samples[i - 1].priceUsd) / Math.sqrt(dt));
    }
  }
  if (diffs.length < 5) return null;
  const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
  const variance = diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (diffs.length - 1);
  return variance > 0 ? Math.sqrt(variance) : null;
}

/** Score one settled market from recorded evidence only. Missing inputs stay null. */
export function evaluateMarket({ closeMs, floorStrike, books, brti }) {
  const decisionMs = closeMs - 30_000;
  const priorBooks = books.filter(book => Number.isFinite(book.observedMs) && book.observedMs <= decisionMs)
    .sort((a, b) => b.observedMs - a.observedMs);
  const book = priorBooks[0];
  const priorBrti = brti.filter(sample => sample.source === 'EXISTING_BRTI_PUBLISHER' && sample.indexId === 'BRTI'
    && Number.isFinite(sample.observedMs) && sample.observedMs <= decisionMs && decisionMs - sample.observedMs <= 3_000)
    .sort((a, b) => b.observedMs - a.observedMs);
  const latest = priorBrti[0];
  const history = brti.filter(sample => sample.observedMs <= decisionMs && sample.observedMs >= decisionMs - 120_000)
    .sort((a, b) => a.observedMs - b.observedMs);
  const sigma = sigmaUsd(history);
  const executable = book && Number.isFinite(book.yesBid) && Number.isFinite(book.noBid)
    && Number.isFinite(book.yesAsk) && Number.isFinite(book.noAsk);
  if (!latest || !Number.isFinite(floorStrike) || sigma == null || !executable) {
    return { p: null, marketImplied: executable ? clip((book.yesBid + book.yesAsk) / 2) : null, remainingMs: 30_000, reason: 'INCOMPLETE_EVIDENCE' };
  }
  const remaining = Math.max(1, (closeMs - latest.observedMs) / 1000);
  const z = (latest.priceUsd - floorStrike) / (sigma * Math.sqrt(remaining));
  return {
    p: clip(normalCdf(z)),
    marketImplied: clip((book.yesBid + book.yesAsk) / 2),
    remainingMs: closeMs - latest.observedMs,
    priceMicros: Math.round(book.yesAsk * 1_000_000),
    noAskMicros: Math.round(book.noAsk * 1_000_000),
    regime: sigma > 8 ? 'VOLATILE' : sigma < 3 ? 'QUIET' : 'NORMAL',
    reason: 'RECORDED_BRTI_AND_BOOK',
  };
}
