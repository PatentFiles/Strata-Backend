import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateRecordedMarket } from './decisionCapture.mjs';

const KALSHI = 'https://external-api.kalshi.com/trade-api/v2';
const COINBASE = 'https://api.exchange.coinbase.com/products/BTC-USD/ticker';
const sha = value => createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const secret = /(?:api[_-]?key|private[_-]?key|authorization|password|secret|credential)/i;
const financialEnv = /^(DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SERVICE_KEY|KALSHI_.*|.*PRIVATE_KEY.*)$/i;

function rejectSecrets(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key !== 'credentialsStored' && secret.test(key)) throw new Error('credential_material_rejected');
    rejectSecrets(child);
  }
}

export function assertRecorderIsolation(env = process.env) {
  for (const key of Object.keys(env)) {
    if (financialEnv.test(key) && env[key]) throw new Error('recorder_financial_credential_refused');
  }
  return { ordersSubmitted: 0, financialWrites: 0, credentialsStored: false };
}

function clock(observedMs, receivedMs) {
  if (!Number.isFinite(observedMs) || !Number.isFinite(receivedMs) || observedMs > receivedMs + 5_000)
    throw new Error('timestamp_invalid');
  return { observedMs, receivedMs, missing: false };
}

async function get(url, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'GET', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000),
    headers: { accept: 'application/json' },
  });
  if (response.status === 429 || response.status >= 500) throw Object.assign(new Error(`http_${response.status}`), { retry: true });
  if (!response.ok) throw new Error(`http_${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 2_000_000) throw new Error('oversized_response');
  const json = JSON.parse(bytes.toString('utf8'));
  rejectSecrets(json);
  return { bytes, json, receivedMs: Date.now(), sha256: sha(bytes), url };
}

function partition(root, receivedMs) {
  const day = new Date(receivedMs).toISOString().slice(0, 10);
  const dir = join(root, day);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function depth(levels) {
  return Array.isArray(levels) ? levels.reduce((sum, level) => sum + Number(level[1] || 0), 0) : null;
}

const round4 = value => value == null ? null : Math.round(value * 10_000) / 10_000;

function best(levels) {
  // Kalshi REST orderbook_fp ladders are ascending. The executable bid is the
  // highest price, not the first level.
  if (!Array.isArray(levels) || !levels.length) return null;
  let top = null;
  for (const level of levels) {
    const price = Number(level?.[0]);
    if (Number.isFinite(price) && (top == null || price > top)) top = price;
  }
  return top;
}

export function retain(root, keepDays = 14, now = Date.now()) {
  if (!Number.isInteger(keepDays) || keepDays < 1) throw new Error('retention_invalid');
  let removed = 0;
  for (const name of readdirSync(root, { withFileTypes: true })) {
    if (!name.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(name.name)) continue;
    if (now - Date.parse(`${name.name}T00:00:00Z`) > keepDays * 86_400_000) {
      rmSync(join(root, name.name), { recursive: true, force: true });
      removed++;
    }
  }
  const brti = join(root, 'brti');
  if (existsSync(brti)) {
    for (const name of readdirSync(brti, { withFileTypes: true })) {
      if (!name.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(name.name)) continue;
      if (now - Date.parse(`${name.name}T00:00:00Z`) > keepDays * 86_400_000) {
        rmSync(join(brti, name.name), { recursive: true, force: true });
        removed++;
      }
    }
  }
  return removed;
}

function latestStoredBrti(root, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const path = join(root, 'brti', day, 'samples.jsonl');
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  if (!lines.length) return null;
  const row = JSON.parse(lines[lines.length - 1]);
  if (row?.source !== 'EXISTING_BRTI_PUBLISHER' || row.indexId !== 'BRTI' || !Number.isFinite(row.priceUsd)
    || !Number.isFinite(row.observedMs) || now - row.observedMs > 3_000) return null;
  return {
    kind: 'BRTI', missing: false, reconstructed: false, source: 'EXISTING_BRTI_PUBLISHER',
    indexId: 'BRTI', priceUsd: row.priceUsd, observedMs: row.observedMs, receivedMs: row.receivedMs ?? now,
    sequence: row.sequence ?? row.observedMs, finalMinuteAverageUsd: row.finalMinuteAverageUsd ?? null,
    finalMinuteWindowSize: row.finalMinuteWindowSize ?? null,
  };
}

function readBrti(now, root) {
  const latest = root ? latestStoredBrti(root, now) : null;
  if (latest) return latest;
  const brtiPath = process.env.STRIKE_BRTI_SNAPSHOT;
  if (!brtiPath) {
    return {
      kind: 'BRTI', missing: true, reconstructed: false,
      reason: 'Public recorder does not open a second authenticated BRTI subscription. Consume only a redacted snapshot from the existing publisher.',
    };
  }
  try {
    const snap = JSON.parse(readFileSync(brtiPath, 'utf8'));
    rejectSecrets(snap);
    if (snap?.source !== 'EXISTING_BRTI_PUBLISHER' || !Number.isFinite(snap.priceUsd) || !Number.isFinite(snap.sourceAtMs))
      throw new Error('brti_snapshot_invalid');
    if (now - snap.sourceAtMs > 3_000) throw new Error('brti_snapshot_stale');
    return {
      kind: 'BRTI', missing: false, reconstructed: false, source: 'EXISTING_BRTI_PUBLISHER',
      priceUsd: snap.priceUsd, observedMs: snap.sourceAtMs, receivedMs: now,
    };
  } catch {
    return { kind: 'BRTI', missing: true, reconstructed: false, reason: 'BRTI snapshot was absent, stale or rejected.' };
  }
}

export async function captureOnce({ root, fetchImpl = fetch, now = Date.now } = {}) {
  if (!root) throw new Error('recorder_root_required');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const started = now();
  const open = await get(`${KALSHI}/markets?series_ticker=KXBTC15M&status=open&limit=5`, fetchImpl);
  const markets = Array.isArray(open.json.markets) ? open.json.markets : [];
  const selected = markets.filter(row => row?.ticker && (row.status === 'active' || row.status === 'open')).slice(0, 4);
  const market = selected[0] ?? markets[0] ?? null;
  const records = [{
    kind: 'MARKET_PAGE', observedMs: started, receivedMs: open.receivedMs, sha256: open.sha256,
    source: open.url, reconstructed: false, ticker: market?.ticker ?? null, openMarkets: selected.length,
  }];
  let seq = 0;
  for (const row of selected) {
    records.push({
      kind: 'MARKET', ticker: row.ticker, observedMs: open.receivedMs, receivedMs: open.receivedMs,
      sha256: open.sha256, source: open.url, reconstructed: false,
      openTime: row.open_time ?? null, closeTime: row.close_time ?? null,
      floorStrike: row.floor_strike ?? null, status: row.status ?? null, result: row.result ?? null,
      yesBid: row.yes_bid ?? null, yesAsk: row.yes_ask ?? null, noBid: row.no_bid ?? null, noAsk: row.no_ask ?? null,
    });
    const book = await get(`${KALSHI}/markets/${encodeURIComponent(row.ticker)}/orderbook`, fetchImpl);
    const trades = await get(`${KALSHI}/markets/trades?ticker=${encodeURIComponent(row.ticker)}&limit=100`, fetchImpl);
    const yesBids = book.json?.orderbook_fp?.yes_dollars ?? null;
    const noBids = book.json?.orderbook_fp?.no_dollars ?? null;
    const yesBid = best(yesBids);
    const noBid = best(noBids);
    const yesAsk = noBid == null ? null : round4(1 - noBid);
    const noAsk = yesBid == null ? null : round4(1 - yesBid);
    records.push(
      { kind: 'ORDERBOOK', ticker: row.ticker, observedMs: book.receivedMs, receivedMs: book.receivedMs,
        sha256: book.sha256, source: book.url, reconstructed: false, yesBids, noBids,
        yesBid, noBid, yesAsk, noAsk, spread: yesAsk != null && yesBid != null ? round4(yesAsk - yesBid) : null,
        yesLiquidityContracts: depth(yesBids), noLiquidityContracts: depth(noBids),
        liquidityContracts: depth(yesBids) },
      evaluateRecordedMarket({
        root, market: { ticker: row.ticker, openTime: row.open_time, closeTime: row.close_time, floorStrike: row.floor_strike },
        book: book.json, bookReceivedMs: book.receivedMs, nowMs: now(), seq: ++seq,
      }),
      { kind: 'TRADES', ticker: row.ticker, observedMs: trades.receivedMs, receivedMs: trades.receivedMs,
        sha256: trades.sha256, source: trades.url, reconstructed: false,
        count: Array.isArray(trades.json.trades) ? trades.json.trades.length : 0,
        trades: Array.isArray(trades.json.trades) ? trades.json.trades.slice(0, 20).map(trade => ({
          id: trade.trade_id ?? null, yesPrice: trade.yes_price ?? trade.yes_price_dollars ?? null,
          count: trade.count ?? trade.count_fp ?? null, createdTime: trade.created_time ?? null,
        })) : [] },
    );
  }
  try {
    const spot = await get(COINBASE, fetchImpl);
    records.push({
      kind: 'COINBASE_BTC_USD', observedMs: Date.parse(spot.json.time) || spot.receivedMs, receivedMs: spot.receivedMs,
      sha256: spot.sha256, source: COINBASE, reconstructed: false, priceUsd: spot.json.price ?? null,
    });
  } catch {
    records.push({ kind: 'COINBASE_BTC_USD', missing: true, receivedMs: now(), reconstructed: false });
  }
  try {
    const settled = await get(`${KALSHI}/markets?series_ticker=KXBTC15M&status=settled&limit=8`, fetchImpl);
    const rows = Array.isArray(settled.json.markets) ? settled.json.markets : [];
    records.push({
      kind: 'SETTLEMENT', observedMs: settled.receivedMs, receivedMs: settled.receivedMs, sha256: settled.sha256,
      source: settled.url, reconstructed: false,
      markets: rows.map(row => ({
        ticker: row.ticker ?? null, result: row.result ?? null, closeTime: row.close_time ?? null,
        floorStrike: row.floor_strike ?? null, expirationValue: row.expiration_value ?? null,
      })),
    });
  } catch {
    records.push({ kind: 'SETTLEMENT', missing: true, reconstructed: false });
  }
  records.push(readBrti(now(), root));
  if (!selected.length) {
    records.push({
      kind: 'DECISION', missing: true, reconstructed: false,
      reason: 'NO_OPEN_MARKET', ordersSubmitted: 0, financialWrites: 0,
    });
  }
  const receivedMs = now();
  for (const row of records) {
    if (row.observedMs != null) clock(row.observedMs, row.receivedMs ?? receivedMs);
  }
  const missing = {
    markets: selected.length === 0,
    books: records.filter(row => row.kind === 'ORDERBOOK').length !== selected.length,
    trades: records.some(row => row.kind === 'TRADES' && row.count == null),
    coinbase: records.some(row => row.kind === 'COINBASE_BTC_USD' && row.missing),
    settlement: records.some(row => row.kind === 'SETTLEMENT' && row.missing),
    brti: records.some(row => row.kind === 'BRTI' && row.missing),
    model: !records.some(row => row.kind === 'DECISION' && row.missing === false && Number.isFinite(row.yesProbability)),
  };
  const body = {
    schema: 'STRIKE_MARKET_INTELLIGENCE_V1', strategyId: 'strike-quantitative-v4',
    recordedMs: receivedMs, credentialsStored: false, ordersSubmitted: 0, financialWrites: 0,
    missing,
    market: market && {
      ticker: market.ticker, openTime: market.open_time ?? null, closeTime: market.close_time ?? null,
      floorStrike: market.floor_strike ?? null, status: market.status ?? null, result: market.result ?? null,
    },
    markets: selected.map(row => ({
      ticker: row.ticker, openTime: row.open_time ?? null, closeTime: row.close_time ?? null,
      floorStrike: row.floor_strike ?? null, status: row.status ?? null,
    })),
    records,
  };
  rejectSecrets(body);
  const digest = sha(records.map(row => row.sha256 ?? `${row.kind}:${row.missing ? 'missing' : 'present'}:${row.ticker ?? ''}:${row.observedMs ?? ''}:${row.decisionDigest ?? row.reason ?? ''}`).join('|'));
  const dir = partition(root, receivedMs);
  const existing = readdirSync(dir).find(name => name.endsWith(`-${digest.slice(0, 12)}.json`));
  if (existing) {
    const state = health(root);
    writeFileSync(join(root, 'health.json'), JSON.stringify(state), { mode: 0o600 });
    return { path: join(dir, existing), digest, duplicate: true, health: state };
  }
  const path = join(dir, `${receivedMs}-${digest.slice(0, 12)}.json`);
  const tmp = `${path}.partial`;
  writeFileSync(tmp, JSON.stringify(body), { mode: 0o600 });
  renameSync(tmp, path);
  retain(root);
  const state = { ...health(root), missing, brti: missing.brti ? 'MISSING' : 'PRESENT' };
  writeFileSync(join(root, 'health.json'), JSON.stringify(state), { mode: 0o600 });
  return { path, digest, health: state };
}

export function health(root) {
  let files = 0, newest = 0, bytes = 0;
  const walk = dir => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) walk(path);
      else if (name.name.endsWith('.json') && name.name !== 'health.json' && name.name !== 'qualification.json') {
        const st = statSync(path);
        files++; bytes += st.size; newest = Math.max(newest, st.mtimeMs);
      }
    }
  };
  try { walk(root); } catch { /* empty store */ }
  return {
    files, bytes, newestMs: newest || null, stale: !newest || Date.now() - newest > 120_000,
    credentialsStored: false, ordersSubmitted: 0, financialWrites: 0,
  };
}

export async function loop({ root, intervalMs = 5_000, cycles = 1, fetchImpl = fetch } = {}) {
  if (intervalMs < 2_000) throw new Error('interval_below_public_budget');
  const out = [];
  for (let i = 0; cycles === 0 || i < cycles; i++) {
    try { out.push(await captureOnce({ root, fetchImpl })); }
    catch (error) {
      if (!error?.retry && error?.name !== 'TimeoutError' && error?.cause?.code !== 'ECONNRESET') throw error;
      await sleep(Math.min(30_000, intervalMs * 2 ** Math.min(i, 4)));
    }
    if (cycles === 0 || i + 1 < cycles) await sleep(intervalMs);
    if (out.length > 8) out.shift();
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith('recorder.mjs')) {
  const root = process.argv[2] || new URL('./tmp/recorder', import.meta.url).pathname;
  const cycles = process.argv[3] === 'continuous' ? 0 : Number(process.argv[3] || 1);
  const result = cycles === 1 ? await captureOnce({ root }) : await loop({ root, cycles });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
