import { ONE, strategies, costs, sidePrice, bid, charge, frame, decide } from './rules.mjs';

export function replay(engines, rows, closeMs, yesWon, config) {
  const { stake, cash, capacity, cadence, mode, hold } = config;
  const funds = { limit: BigInt(Math.min(stake,cash)), equity: BigInt(cash), spendable: BigInt(cash) };
  const api = engines['4.6.0'];
  const observed = cadence === 'observed';
  const maxGap = observed ? 22000 : 60000;
  const frames = rows.map(row => frame(row, closeMs, capacity));
  const results = {};
  for (const name of strategies) {
    let window = [], position, attempted = false, confirmed = false, noSend = 0;
    for (let i=0; i<frames.length; i++) {
      const current = frames[i], prev = frames[i-1];
      if (prev && (current.ms <= prev.ms || current.ms - prev.ms > maxGap)) window = [];
      window.push(current);
      if (window.length > 3) window.shift();
      if (position && (hold || position.sold || position.entryTime >= current.ms)) continue;
      if (position && !name.startsWith('4.')) continue; // V5 hypotheses hold through settlement.
      let action;
      if (position) {
        const manager = engines[name === '4.1.1' ? name : '4.6.0'];
        const exit = manager.manage(current, costs,
          { side: position.side, centicontracts: position.size*100, basisMicros: String(position.cost) });
        if (exit.reason !== 'EXIT') continue;
        action = {side:position.side, size:position.size, px:exit.priceMicros};
      } else {
        if (attempted) break;
        action = decide(name, engines, window, funds);
        if (!action) continue;
        attempted = true;
      }
      const {side, size, px} = action;
      // Never fill from the future candle high or low. Charge the original
      // limit even when the confirmation is more favorable. At most one
      // entry attempt per market. No re-entry or account compounding.
      const next = frames[i+1];
      let check = current.prices, when = current.ms;
      if (mode === 'delayed' || (observed && mode === 'confirm')) {
        check = next && next.ms-current.ms <= maxGap ? next.prices : null;
        when = next?.ms;
      } else if (mode === 'confirm') {
        check = rows[i][2];
      }
      if (!check || when >= closeMs || (position ? bid(check,side)<px : sidePrice(check,side)>px)) {
        noSend++;
        continue;
      }
      if (observed && mode !== 'touch') {
        const yesBook = (side === 'YES') === !!position;
        if ((yesBook ? next.book.yesBids : next.book.noBids)[0].quantityHundredths < size*100) {
          noSend++;
          continue;
        }
      }
      if (!position) {
        const buy = charge(api,'BUY',px,size);
        const reserve = Number(api.cashReservation(costs.fees,'IOC',px,size*100).allInMicros);
        if (BigInt(reserve) > funds.limit || Number(buy.cashMicros)>reserve) throw Error('budget overflow');
        position = {side, size, px, cost:Number(buy.cashMicros), entryTime:when,
          fees:Number(buy.netFeeMicros), reserve, sold:false};
        confirmed = true;
        if (hold || !name.startsWith('4.')) break;
      } else {
        const sale = charge(api,'SELL',px,size);
        position.proceeds = Number(sale.cashMicros);
        position.fees += Number(sale.netFeeMicros);
        position.sold = true;
        break;
      }
    }
    if (confirmed) {
      const win = (position.side === 'YES') === !!yesWon;
      const proceeds = position.sold ? position.proceeds : win ? ONE*position.size : 0;
      position.pnl = proceeds - position.cost;
      position.turnover = position.size * (position.sold ? 2 : 1);
    }
    results[name] = {attempted, noSend, position};
  }
  return results;
}
