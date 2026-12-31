import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { REBOUND, inspectRebound, validPrice } from '../../artifacts/api-server/src/lib/strike/v5/confirmedRebound.ts';

// Only public market reads. Neither CLI accesses user credentials or the ledger.
export async function publicGet(path, params, timeout = 5000) {
  const url = new URL('https://external-api-read.kalshi.com/trade-api/v2' + path);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw Error('Public market read failed: HTTP ' + response.status);
  return response.json();
}

export function units(s, decimals) {
  if (typeof s !== 'string' || !/^(0|[1-9]\d*)(\.\d+)?$/.test(s)) return NaN;
  const [whole, fraction = ''] = s.split('.');
  if (fraction.length > decimals) return NaN;
  const n = Number(whole + fraction.padEnd(decimals, '0'));
  return Number.isSafeInteger(n) ? n : NaN;
}

export function supported(m) {
  const end = Date.parse(m.close_time);
  return /^KXBTC15M-[A-Z0-9-]{8,64}$/.test(m.ticker) &&
    end - Date.parse(m.open_time) === 900000 && end % 900000 === 0 &&
    m.strike_type === 'greater_or_equal' && m.rules_primary?.includes('BRTI') &&
    m.price_level_structure === 'tapered_deci_cent' &&
    Array.isArray(m.price_ranges) && m.price_ranges.length === 3 &&
    [[0,100000,1000],[100000,900000,10000],[900000,1000000,1000]].every((range, i) =>
      ['start','end','step'].every((field, j) => units(m.price_ranges[i]?.[field], 6) === range[j]));
}

// Historical and current Kalshi responses name the same decimal fields differently.
function bar(row) {
  return {
    endMs: Number.isSafeInteger(row.end_period_ts) ? row.end_period_ts * 1000 : NaN,
    closeAsk: units(row.yes_ask?.close_dollars ?? row.yes_ask?.close, 6),
    lowAsk: units(row.yes_ask?.low_dollars ?? row.yes_ask?.low, 6),
    lowTrade: units(row.price?.low_dollars ?? row.price?.low, 6),
    volumeHundredths: units(row.volume_fp ?? row.volume, 2),
  };
}

export function frame(m, rows) {
  if (!supported(m)) return null;
  const closeMs = Date.parse(m.close_time);
  const previous = rows.filter(r => r.end_period_ts === closeMs / 1000 - 120);
  const recovery = rows.filter(r => r.end_period_ts === closeMs / 1000 - 60);
  if (previous.length !== 1 || recovery.length !== 1) return null;
  const a = bar(previous[0]), b = bar(recovery[0]);
  if (![a.closeAsk,b.closeAsk,b.lowAsk,b.lowTrade].every(validPrice) ||
      !Number.isSafeInteger(b.volumeHundredths) || b.volumeHundredths <= 0 ||
      b.lowAsk > b.closeAsk) return null;
  return { ticker: m.ticker, closeMs, previous: a, recovery: b };
}

function best(levels) {
  if (!Array.isArray(levels) || !levels.length) return null;
  const bids = new Map();
  for (const level of levels) {
    if (!Array.isArray(level) || level.length !== 2) return null;
    const price = units(level[0],6), quantity = units(level[1],2);
    if (!validPrice(price) || !(quantity > 0) || bids.has(price)) return null;
    bids.set(price,quantity);
  }
  const price = Math.max(...bids.keys());
  return [price,bids.get(price)];
}

export function quote(ticker, data, requestedMs, receivedMs) {
  // Kalshi publishes bids. The highest NO bid is the cheapest YES offer.
  const yes = best(data?.orderbook_fp?.yes_dollars);
  const no = best(data?.orderbook_fp?.no_dollars);
  if (!yes || !no || yes[0]+no[0] >= 1000000) return null;
  return { ticker, requestedMs, receivedMs, yesBidMicros: yes[0],
    yesAskMicros: 1000000-no[0], yesAskDepthHundredths: no[1] };
}

export async function observe({ get = publicGet, now = Date.now, wait = sleep, waitForWindow = false } = {}) {
  const markets = (await get('/markets',{series_ticker:'KXBTC15M',status:'open',limit:10})).markets;
  const active = markets.filter(m => m.status === 'active' && supported(m) &&
    Date.parse(m.open_time) <= now() && now() < Date.parse(m.close_time));
  if (active.length !== 1) return {status:'MARKET_UNAVAILABLE'};
  const m = active[0], ticker = m.ticker;
  const boundary = Date.parse(m.close_time) - 60000;
  const target = boundary + REBOUND.entryDelayMs;
  const summary = { ticker, boundary };
  if (now() < boundary && !waitForWindow) return {...summary,status:'BEFORE_WINDOW'};
  if (now() < boundary) await wait(boundary-now());
  if (now() < boundary || now() >= target) return {...summary,status:'OUTSIDE_WINDOW'};

  let input;
  // Wait briefly for the completed minute to be published. A bar published
  // after the decision deadline must not retroactively turn into a signal.
  for (let i=0; i<6 && now()<target; i++) {
    const data = await get('/series/KXBTC15M/markets/'+ticker+'/candlesticks',{
      start_ts: boundary/1000-119, end_ts: boundary/1000, period_interval:1,
    }, Math.max(1, target-now()));
    input = frame(m,data.candlesticks);
    if (input) break;
    await wait(350);
  }
  const published = now();
  if (!input || published >= target) return {...summary,status:'BAR_UNAVAILABLE'};
  if (published < target) await wait(target-published);
  const start = now();
  if (start < target || start >= target+REBOUND.maxBookAgeMs) return {...summary,status:'MISSED_BOOK_WINDOW'};
  const raw = await get('/markets/'+ticker+'/orderbook',{depth:3},target+REBOUND.maxBookAgeMs-start);
  const book = quote(ticker, raw, start, now());
  const out = {...summary, barReceivedDelayMs: published-boundary,
    recoveryAskMicros: input.recovery.closeAsk, bookReceivedDelayMs: now()-boundary};
  if (!book || now() >= target+REBOUND.maxBookAgeMs) return {...out,status:'UNVERIFIED_QUOTE'};
  return {...out, ...inspectRebound(input, book, now())};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--wait')) {
    throw Error('Usage: node reboundMarket.mjs [--wait]');
  }
  const result = await observe({waitForWindow:process.argv[2] === '--wait'});
  console.log(JSON.stringify({rule:REBOUND.id,executionAuthority:REBOUND.executionAuthority,...result}));
}
