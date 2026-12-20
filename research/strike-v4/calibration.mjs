const yes = row => Number(row.outcome.result === 'yes');
const clip = p => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = p => Math.log(clip(p) / (1 - clip(p)));
const sigmoid = z => 1 / (1 + Math.exp(-z));
const mean = (rows, fn) => rows.length ? rows.reduce((sum, row) => sum + fn(row), 0) / rows.length : null;

function scores(rows, predict) {
  return {
    markets: rows.length,
    brier: mean(rows, row => (predict(row) - yes(row)) ** 2),
    logLoss: mean(rows, row => {
      const p = clip(predict(row));
      return -(yes(row) ? Math.log(p) : Math.log(1 - p));
    }),
    ece: reliability(rows, predict).ece,
  };
}

function reliability(rows, predict) {
  const bins = Array.from({ length: 10 }, (_, i) => ({ lower: i / 10, upper: (i + 1) / 10, n: 0, sumP: 0, yes: 0 }));
  for (const row of rows) {
    const p = predict(row);
    const bin = bins[Math.min(9, Math.floor(p * 10))];
    bin.n++; bin.sumP += p; bin.yes += yes(row);
  }
  const curve = bins.map(bin => ({
    lower: bin.lower, upper: bin.upper, n: bin.n,
    meanPYes: bin.n ? bin.sumP / bin.n : null,
    observedYesRate: bin.n ? bin.yes / bin.n : null,
  }));
  const ece = rows.length ? curve.reduce((sum, bin) =>
    sum + (bin.n ? bin.n / rows.length * Math.abs((bin.meanPYes ?? 0) - (bin.observedYesRate ?? 0)) : 0), 0) : null;
  return { curve, ece };
}

function fitLogistic(rows) {
  let a = 0, b = 1;
  for (let step = 0; step < 40; step++) {
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0;
    for (const row of rows) {
      const x = logit(row.p);
      const p = sigmoid(a + b * x);
      const w = p * (1 - p);
      const err = p - yes(row);
      g0 += err; g1 += err * x;
      h00 += w; h01 += w * x; h11 += w * x * x;
    }
    const det = h00 * h11 - h01 * h01;
    if (!(det > 1e-9)) break;
    a -= (h11 * g0 - h01 * g1) / det;
    b -= (h00 * g1 - h01 * g0) / det;
  }
  return p => sigmoid(a + b * logit(p));
}

function fitIsotonic(rows) {
  const ordered = [...rows].sort((a, b) => a.p - b.p);
  const blocks = ordered.map(row => ({ sum: yes(row), n: 1, p: row.p }));
  for (let i = 0; i < blocks.length - 1;) {
    if (blocks[i].sum / blocks[i].n <= blocks[i + 1].sum / blocks[i + 1].n) { i++; continue; }
    blocks[i].sum += blocks[i + 1].sum;
    blocks[i].n += blocks[i + 1].n;
    blocks[i].p = blocks[i + 1].p;
    blocks.splice(i + 1, 1);
    if (i) i--;
  }
  return p => {
    let chosen = blocks[0];
    for (const block of blocks) {
      if (block.p <= p) chosen = block;
      else break;
    }
    return chosen ? chosen.sum / chosen.n : p;
  };
}

function slice(rows, key, predict) {
  const groups = new Map();
  for (const row of rows) {
    const label = key(row);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return Object.fromEntries([...groups].map(([label, subset]) => [label, scores(subset, predict)]));
}

/** One settled market is one outcome. Adjacent ticks are not independent trials. */
export function calibrateMarkets(rows) {
  const markets = rows.filter(row => row?.outcome && Number.isFinite(row.p) && row.closeMs)
    .sort((a, b) => a.closeMs - b.closeMs);
  const seen = new Set();
  for (const row of markets) {
    if (seen.has(row.market)) throw new Error('duplicate_market');
    seen.add(row.market);
  }
  if (markets.length < 30) {
    return { markets: markets.length, adopted: false, reason: 'INSUFFICIENT_MARKETS', raw: null };
  }
  const trainEnd = Math.floor(markets.length * 0.6);
  const validEnd = Math.floor(markets.length * 0.8);
  const train = markets.slice(0, trainEnd);
  const valid = markets.slice(trainEnd, validEnd);
  const test = markets.slice(validEnd);
  const logistic = train.length >= 20 ? fitLogistic(train) : null;
  const isotonic = train.length >= 50 ? fitIsotonic(train) : null;
  const raw = row => row.p;
  const candidates = { raw: scores(valid, raw) };
  if (logistic) candidates.logistic = scores(valid, row => logistic(row.p));
  if (isotonic) candidates.isotonic = scores(valid, row => isotonic(row.p));
  const chosen = Object.entries(candidates).sort((a, b) => a[1].brier - b[1].brier)[0][0];
  const predict = chosen === 'logistic' ? row => logistic(row.p)
    : chosen === 'isotonic' ? row => isotonic(row.p) : raw;
  return {
    markets: markets.length,
    unit: 'MARKET',
    adopted: false,
    reason: 'CALIBRATION_REQUIRES_SEPARATE_REVIEW',
    split: { train: train.length, validation: valid.length, test: test.length },
    validation: candidates,
    chosenOnValidation: chosen,
    test: {
      raw: scores(test, raw),
      selected: scores(test, predict),
      reliability: reliability(test, predict).curve,
    },
    slices: {
      timeRemaining: slice(test, row => row.remainingMs <= 60_000 ? '<=60s' : '>60s', predict),
      regime: slice(test, row => row.regime ?? 'UNKNOWN', predict),
      price: slice(test, row => row.priceMicros == null ? 'UNKNOWN' : row.priceMicros < 500_000 ? '<50c' : '>=50c', predict),
      side: slice(test, row => row.side ?? 'ABSTAIN', predict),
      liquidity: slice(test, row => row.spreadMicros == null ? 'UNKNOWN' : row.spreadMicros <= 20_000 ? 'TIGHT' : 'WIDE', predict),
    },
  };
}
