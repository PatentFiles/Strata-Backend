// Retrospective research only. This module has no transport, order builder or authority.
// Prices are 1/10000 USD. Sizes are hundredths except quantity (whole contracts).
import { evaluateV13Strategy, V13_CHAMPION_PARAMETER_SET } from '../../lib/v13-strategy/src/index';

export const columns = ["ticker","evaluatedMs","btc","target","previousBuffer","velocity","yesAsk","noAsk","signal","direction","side","entryAsk","preparedMs","ask","askQty100","bid","bidQty100","limit","quantity","stakeCents","cashBudgetCents","model","classBound","formula","marketAge","btcAge","receiveAge","closeMs","feeMs","maxFeeAge","maxQuoteAge"] as const;
const models = ['DIRECT_CENTICENT_FRAGMENTS_V1','NON_DIRECT_CENT_FRAGMENTS_V1'] as const;
type Category = 'SCOUT' | 'CONFIRM';
type Side = 'YES' | 'NO';
type Row = Record<Exclude<typeof columns[number], 'ticker'|'signal'|'direction'|'side'|'model'|'classBound'|'formula'>,number> & {
  ticker:string;signal:Category;direction:'UP'|'DOWN';side:Side;
  model:typeof models[number];classBound:boolean;formula:string;
};
function requireEvidence(valid:unknown, label:string):asserts valid {
  if (!valid) throw new Error(label);
}
const integer=(x:unknown):x is number=>Number.isSafeInteger(x);
const natural=(x:unknown):x is number=>integer(x)&&x>0;
const ticks=(x:unknown):x is number=>natural(x)&&x<10_000;
function read(input:unknown):Row {
  requireEvidence(Array.isArray(input)&&input.length===columns.length,'schema');
  const r=Object.fromEntries(columns.map((k,j)=>[k,input[j]])) as Row;
  requireEvidence(typeof r.ticker==='string'&&/^KXBTC15M-[0-9]{2}[A-Z]{3}[0-9]{6}-[0-9]{2}$/.test(r.ticker),'market');
  requireEvidence([r.evaluatedMs,r.preparedMs,r.closeMs,r.feeMs].every(natural)&&
    r.preparedMs>=r.evaluatedMs&&Math.max(r.preparedMs,r.feeMs)<r.closeMs,'chronology');
  requireEvidence([r.marketAge,r.btcAge,r.receiveAge].every(x=>integer(x)&&x>=0)&&
    r.maxQuoteAge===5000&&natural(r.maxFeeAge)&&r.maxFeeAge<=15000&&r.marketAge<=r.maxQuoteAge&&
    Math.max(r.btcAge,r.receiveAge)<=3000,'stale_signal');
  requireEvidence([r.btc,r.target,r.previousBuffer,r.velocity].every(Number.isFinite)&&r.btc>0&&r.target>0,'source');
  requireEvidence([r.yesAsk,r.noAsk,r.entryAsk,r.ask,r.bid,r.limit].every(ticks)&&
    r.yesAsk+r.noAsk>10000&&r.ask>r.bid,'invalid_book');
  requireEvidence([r.askQty100,r.bidQty100,r.quantity,r.stakeCents,r.cashBudgetCents].every(natural)&&
    r.quantity<=999999999&&typeof r.classBound==='boolean','missing_size_or_budget');
  requireEvidence(models.includes(r.model)&&r.formula==='standard-quadratic-0.07-v1','unverified_fee');
  return r;
}
export function upperCost(price:number, contracts:number, direct:boolean) {
  // One aggregate synthetic fill. Round the combined debit up on the recorded
  // lattice, with no rebate credit. No claims about fragmented fills.
  const n=BigInt(contracts),p=BigInt(price),quantum=direct?100n:10000n;
  const gross=n*p*100n;
  const fee=(7n*n*p*(10000n-p)+9999n)/10000n;
  const debit=((gross+fee+quantum-1n)/quantum)*quantum;
  requireEvidence(debit<=BigInt(Number.MAX_SAFE_INTEGER),'range');
  return {grossMicros:Number(gross),feeMicros:Number(debit-gross),debitMicros:Number(debit)};
}
export function replay(input:unknown) {
  const r=read(input);
  const control=evaluateV13Strategy({marketTicker:r.ticker,btcPrice:r.btc,target:r.target,
    previousBuffer:r.previousBuffer,velocity:r.velocity,upOffer:r.yesAsk/10000,downOffer:r.noAsk/10000,
    freshness:'current',position:null});
  requireEvidence(control.qualifyingTrigger&&control.freshCross&&control.direction===r.direction&&
    control.signal===r.signal&&control.entrySideOffer===r.entryAsk/10000&&
    (r.direction==='UP'?'YES':'NO')===r.side,'classifier_or_side_mismatch');
  const terms=V13_CHAMPION_PARAMETER_SET.parameters;
  const cap=Math.round(10000*(r.signal==='SCOUT'?terms.scoutMaxOffer:terms.confirmMaxOffer));
  requireEvidence(r.limit<=cap&&r.ask<=r.limit&&r.askQty100>=100*r.quantity&&
    (r.classBound?r.limit===cap:r.limit<=r.entryAsk),'sealed_terms_mismatch');
  const contra:Side=r.side==='YES'?'NO':'YES';
  const screen=(side:Side)=>{
    const offer=side==='YES'?r.yesAsk:r.noAsk;
    // A NO ask consumes a YES bid and vice versa. Never complement an ask.
    const price=side===r.side?r.ask:10000-r.bid;
    const size=side===r.side?r.askQty100:r.bidQty100;
    const ceiling=r.classBound?r.limit:Math.min(r.limit,offer);
    const cost=upperCost(price,r.quantity,r.model===models[0]);
    const at=Math.max(r.preparedMs,r.feeMs);
    const screenStatus=offer>cap?'signal_above_class':
      price>r.limit?'above_sealed_limit':price>ceiling?'above_reference':
      size<r.quantity*100?'top_depth_incomplete':
      at-r.evaluatedMs+Math.max(r.btcAge,r.receiveAge)>3000||
      at-r.evaluatedMs+r.marketAge>r.maxQuoteAge||
      at-r.preparedMs>r.maxQuoteAge||at-r.feeMs>r.maxFeeAge?'stale_preparation':
      cost.grossMicros>r.stakeCents*10000||cost.debitMicros>r.cashBudgetCents*10000?'over_budget':
      'snapshot_only';
    return {side,offer,price,size,ceiling,...cost,screenStatus};
  };
  return {ticker:r.ticker,evaluatedMs:r.evaluatedMs,observedDirection:r.direction,quantity:r.quantity,
    original:screen(r.side),reversed:screen(contra),executionAuthority:'NONE',oppositeFill:'UNKNOWN'} as const;
}
export function batch(rows:unknown) {
  requireEvidence(Array.isArray(rows)&&rows.length>0&&rows.length<=1000,'row_count');
  const seen=new Set<string>();
  return rows.map(row=>{
    const out=replay(row);
    const k=out.ticker+'@'+out.evaluatedMs;
    requireEvidence(!seen.has(k),'duplicate');
    seen.add(k);
    return out;
  });
}

// Join results only after scoring every row. Neither original fill status nor
// market resolution is visible when selecting sides or screening the books.
export function resolveScenarios(rows:ReturnType<typeof batch>,results:unknown) {
  requireEvidence(Array.isArray(results)&&results.length===rows.length,'outcomes');
  const map=new Map<string,Side>();
  for(const pair of results) {
    requireEvidence(Array.isArray(pair)&&pair.length===2&&typeof pair[0]==='string'&&
      !map.has(pair[0])&&(pair[1]==='YES'||pair[1]==='NO'),'outcome_identity');
    map.set(pair[0],pair[1]);
  }
  return rows.map(row=>{
    const side=map.get(row.ticker);
    requireEvidence(side,'unmatched_result');
    map.delete(row.ticker);
    const mark=(x:typeof row.original)=>({...x,correct:x.side===side,
      hypotheticalHoldNetMicros:x.screenStatus==='snapshot_only'
       ?(x.side===side?row.quantity*1_000_000:0)-x.debitMicros:null});
    return {...row,original:mark(row.original),reversed:mark(row.reversed),
      modeledOnly:true,realizedOppositeNetMicros:null};
  });
}
