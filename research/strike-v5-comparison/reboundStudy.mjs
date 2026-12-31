import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { REBOUND, confirmedRebound, validPrice } from '../../artifacts/api-server/src/lib/strike/v5/confirmedRebound.ts';
import { budget, charge, ONE } from './rules.mjs';
import { loadVersions } from './versions.mjs';

// Taker activity in the same direction is only an execution sensitivity.
// A cheap later print is not evidence of the ask when the order arrived.
export function capacity(prints, lagMs, limit, mode) {
  const from = lagMs * 1000, to = from + 1000000;
  let previous = -1, volume = 0, first = null, worstFirstPrice = 0;
  for (const [us, price, qty, side] of prints) {
    if (!Number.isSafeInteger(us) || us < previous || us >= 5000000 || us < 0 ||
        !Number.isSafeInteger(qty) || qty <= 0 || !validPrice(price) ||
        !['yes','no'].includes(side)) throw Error('Malformed or unordered tape');
    previous = us;
    if (us < from || us >= to || side !== 'yes') continue;
    first ??= us;
    if (us === first) worstFirstPrice = Math.max(price, worstFirstPrice);
    if (price <= limit) volume += qty;
  }
  // The strict variant discards the entire interval if any part of the
  // earliest group was over the limit. Never select a favorable ordering.
  return mode === 'initial' && worstFirstPrice > limit ? 0 : volume;
}

export function study(api, tape, { cash, stake, allocationBps, lagMs, quantity, mode, buffer = 5000 }) {
  if (![cash,stake,quantity,allocationBps,lagMs,buffer].every(Number.isSafeInteger) ||
      cash <= 0 || stake <= 0 || allocationBps <= 0 || allocationBps > 10000 ||
      quantity <= 0 || quantity > 1000000 || lagMs < 0 || lagMs > 4000 ||
      !['volume','initial'].includes(mode) || ![0,5000].includes(buffer) ||
      !Number.isSafeInteger(tape.first) || !Number.isSafeInteger(tape.last) ||
      tape.last <= tape.first || tape.counts.signals !== tape.rows.length) throw Error('Invalid study inputs');
  const allocated = Number(BigInt(stake) * BigInt(allocationBps) / 10000n);
  let balance = cash, peak = cash, drawdown = 0, streak = 0, worstRun = 0;
  let last = 0, skippedCash = 0, missed = 0, won = 0, lost = 0, fees = 0;
  const months = {}, seen = new Set();
  const entries = [];
  for (const {input,result,prints} of tape.rows) {
    const signal = confirmedRebound(input);
    if (!signal || input.closeMs <= last || seen.has(signal.ticker) ||
        input.closeMs-900000 < tape.first*1000 || input.closeMs > tape.last*1000 ||
        !['yes','no'].includes(result)) throw Error('Invalid or repeated signal');
    last = input.closeMs;
    seen.add(signal.ticker);
    const month = new Date(last-900000).toISOString().slice(0,7);
    const period = months[month] ??= {trades:0,wins:0,net:0};
    const price = Math.min(signal.limitMicros, signal.signalAskMicros+buffer);
    const volume = capacity(prints,lagMs,price,mode);
    // Independent fixed-size paths, no reloads, no assumed partial orders.
    // Use the full buy and exit reserve for eligibility, only the purchase
    // debit for settlement. The released reserve is never income or a fee.
    if (budget(api,price,Math.min(balance,allocated),quantity*100) < quantity) {
      skippedCash++;
      continue;
    }
    if (volume < quantity*100) {
      missed++;
      continue;
    }
    const debit = Number(charge(api,'BUY',price,quantity).cashMicros);
    if (debit > Math.min(balance,allocated)) throw Error('Budget exceeded');
    const win = result === 'yes';
    const net = (win ? quantity*ONE : 0) - debit;
    fees += debit - price*quantity;
    win ? won+=net : lost-=net;
    balance += net;
    if (!Number.isSafeInteger(balance) || balance<0) throw Error('Invalid balance');
    peak = Math.max(balance,peak);
    drawdown = Math.max(drawdown,(peak-balance)/peak);
    streak = win ? 0 : streak+1;
    worstRun = Math.max(worstRun,streak);
    period.trades++;
    period.wins += Number(win);
    period.net += net;
    entries.push({ticker:signal.ticker,month,price,debit,win,net,balance});
  }
  const wins = entries.filter(e=>e.win).length;
  const best = Math.max(0,...entries.map(e=>e.net));
  if (balance-cash !== won-lost) throw Error('Balance mismatch');
  return {
    quantity,lagMs,buffer,mode,trades:entries.length,wins,skippedCash,missed,
    net:balance-cash,balance,fees,won,lost,worstRun,drawdown,excludingBest:balance-cash-best,
    dailyNet:(balance-cash)*86400/(tape.last-tape.first), months, entries,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 7) throw Error('Usage: node reboundStudy.mjs tape.json cashMicros stakeMicros allocationBps maxContracts');
  const [cash,stake,allocationBps,maxContracts] = process.argv.slice(3).map(Number);
  const api = (await loadVersions())['4.6.0'];
  const tape = JSON.parse(readFileSync(process.argv[2],'utf8'));
  const cases = [];
  for (const lagMs of [500,1000,2000,REBOUND.entryDelayMs,4000]) {
    for (const mode of ['volume','initial']) {
      for (const quantity of new Set([10,25,maxContracts].filter(n=>n<=maxContracts))) {
        for (const buffer of [0,5000]) {
          cases.push(study(api,tape,{cash,stake,allocationBps,lagMs,mode,quantity,buffer}));
        }
      }
    }
  }
  if (!cases.length || !Number.isSafeInteger(maxContracts) || maxContracts < 1) throw Error('Invalid contract limit');
  console.log(JSON.stringify({
    rule: REBOUND.id, executionAuthority: REBOUND.executionAuthority,
    cash,stake,allocationBps,first:tape.first,last:tape.last,counts:tape.counts,
    upSettlements:tape.rows.filter(r=>r.result==='yes').length,cases,
  }));
}
