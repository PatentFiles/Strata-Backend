import { DatabaseSync } from 'node:sqlite';
import { inflateSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFileSync } from 'node:fs';
import { confirmedRebound, validPrice } from '../../artifacts/api-server/src/lib/strike/v5/confirmedRebound.ts';
import { frame, publicGet, supported, units } from './reboundMarket.mjs';

const unpack = blob => JSON.parse(inflateSync(blob).toString('utf8'));

// Rebuild signals independently of the old screenshot study. Never select
// markets on final-minute volume, the eventual winner or a future quote.
export function signals(db) {
  const counts = { settled:0, supported:0, usable:0, signals:0 };
  const markets = db.prepare(
    "select t, opened, closed, result, raw from markets where result in ('yes','no') order by opened,t");
  const bars = db.prepare('select ending,raw from candles where t=? and ending in (?,?) order by ending');
  const rows = [];
  const seen = new Set();
  let first = null, last = null;
  for (const row of markets.iterate()) {
    counts.settled++;
    const m = unpack(row.raw);
    if (!supported(m) || m.status !== 'finalized' || m.result !== row.result ||
        m.ticker !== row.t || Date.parse(m.open_time) !== row.opened*1000 ||
        Date.parse(m.close_time) !== row.closed*1000) continue;
    if (seen.has(row.opened)) throw Error('Repeated market interval');
    seen.add(row.opened);
    if (m.floor_strike != null && m.expiration_value != null) {
      const target = units(String(m.floor_strike), 6), final = units(String(m.expiration_value), 6);
      if (![target,final].every(n => n > 0) || (final>=target) !== (m.result==='yes')) continue;
    }
    counts.supported++;
    const values = bars.all(row.t,row.closed-120,row.closed-60).map(v => {
      const data = unpack(v.raw);
      if (data.end_period_ts !== v.ending) throw Error('Misaligned archive candle');
      return data;
    });
    const input = frame(m, values);
    if (!input) continue;
    first ??= row.opened;
    last = row.closed;
    counts.usable++;
    if (confirmedRebound(input)) rows.push({input, result:row.result});
  }
  counts.signals = rows.length;
  if (!first || !last) throw Error('No usable history');
  return { counts, first, last, rows };
}

// Keep exact subsecond boundaries. Include the first five seconds, so
// a delayed analysis never reuses a trade that preceded the chosen delay.
export async function prints(get, input, cutoff) {
  const { ticker, recovery } = input, start = recovery.endMs/1000;
  if (!Number.isSafeInteger(start) || !Number.isFinite(cutoff)) throw Error('Bad clock');
  const pages = new Set(), trades = new Map();
  const paths = start+5 <= cutoff ? ['/historical/trades'] :
    start >= cutoff ? ['/markets/trades'] : ['/historical/trades','/markets/trades'];
  for (const path of paths) {
    let cursor = '';
    do {
      const key = JSON.stringify([path,cursor]);
      if (pages.has(key) || pages.size >= 100) throw Error('Pagination invalid');
      pages.add(key);
      const data = await get(path,{ticker,min_ts:start-1,max_ts:start+6,limit:1000,
        ...(cursor ? {cursor} : {})});
      cursor = data.cursor ?? '';
      if (!Array.isArray(data.trades) || typeof cursor !== 'string' ||
          (cursor && data.trades.length === 0)) throw Error('Incomplete history');
      for (const t of data.trades) {
        if (t.ticker !== ticker || !t.trade_id || typeof t.trade_id !== 'string') throw Error('Wrong trade identity');
        if (t.is_block_trade === true) continue;
        const time = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/.exec(t.created_time);
        if (!time || !Number.isFinite(Date.parse(time[1]+'Z'))) throw Error('Invalid trade time');
        const us = (Date.parse(time[1]+'Z')-recovery.endMs)*1000 + Number((time[2] ?? '').padEnd(6,'0'));
        if (us < 0 || us >= 5000000) continue;
        const price = units(t.yes_price_dollars,6), quantity = units(t.count_fp,2);
        const side = t.taker_outcome_side ?? t.taker_side;
        if (!validPrice(price) || !(quantity>0) || !['yes','no'].includes(side)) throw Error('Invalid trade terms');
        const record = [us,price,quantity,side];
        if (trades.has(t.trade_id) && trades.get(t.trade_id).some((v,i) => v!==record[i])) {
          throw Error('Conflicting duplicate trade');
        }
        trades.set(t.trade_id,record);
      }
    } while (cursor);
  }
  return [...trades.values()].sort((a,b) => a[0]-b[0]);
}

export function readArchive(dbPath) {
  const db = new DatabaseSync(dbPath,{readOnly:true});
  try { db.exec('BEGIN'); return signals(db); } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4) throw Error('Usage: node reboundTape.mjs archive.sqlite new-output.json');
  const tape = readArchive(process.argv[2]);
  console.log(tape.counts);
  const cutoff = Date.parse((await publicGet('/historical/cutoff',{})).trades_created_ts)/1000;
  let count = 0;
  const get = async (path, params) => {
    await sleep(300);
    return publicGet(path,params,15000);
  };
  for (const row of tape.rows) {
    row.prints = await prints(get,row.input,cutoff);
    if (++count % 10 === 0) console.log('Collected',count);
  }
  writeFileSync(process.argv[3],JSON.stringify(tape),{flag:'wx',mode:0o600});
  console.log('Completed', count, 'markets');
}
