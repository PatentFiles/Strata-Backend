import {check,micros,display} from './mandate';
import {readFeed,record} from './catalog';
import {parseUnits} from './amounts';

type Level=[bigint,bigint];
export type Book={venue:string;asks:Level[];bids:Level[];at:number;delay:number};
// 18 decimals for each side of the product, 6 decimals in the USD budget.
const base=10n**30n,ceil=(a:bigint,b:bigint)=>(a+b-1n)/b;
function levels(rows:unknown,ascending:boolean){
  check(Array.isArray(rows)&&rows.length,'empty_book');
  const result:Level[]=[];
  for(const row of rows.slice(0,60)){
    check(Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]==='string','invalid_book');
    const p=parseUnits(row[0],18),q=parseUnits(row[1],18);
    check(p>0n&&q>0n,'bad_level');
    const previous=result.at(-1)?.[0];
    check(!previous||(ascending?p>previous:p<previous),'unsorted_book');
    result.push([p,q]);
  }
  return result;
}
export function parseBook(venue:string,raw:unknown,at:number,delay:number):Book{
  const b=record(raw);
  check(b.auction_mode!==true,'auction');
  const bids=levels(b.bids,false),asks=levels(b.asks,true);
  check(asks[0]![0]>bids[0]![0],'crossed_book');
  return {venue,bids,asks,at,delay};
}
// Fees and additional price buffers are specified per leg. Round costs up and
// proceeds down. A quote never claims a fill or a locked-in return.
export function compareDepth(buy:Book,sell:Book,budget:bigint,buyBps:number,sellBps:number,buffer:number,fixed:bigint,now=Date.now(),limits={step:10n**10n,minimum:1n,minCost:1n}){
  check(buy.venue!==sell.venue&&budget>0n&&fixed>=0n&&fixed<budget,'bad_route');
  check([buyBps,sellBps,buffer].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=3000),'bad_cost');
  check([buy,sell].every(b=>now>=b.at&&now-b.at<=3000&&b.delay<=1800&&b.delay>=0)&&Math.abs(buy.at-sell.at)<=1200,'stale_books');
  const cash=(budget-fixed)*10000n/(10000n+BigInt(buyBps+buffer));
  let capacity=cash*base,qty=0n;
  for(const [price,size] of buy.asks){
    const affordable=capacity/price,take=affordable<size?affordable:size;
    capacity-=take*price;qty+=take;
    if(take<size)break;
  }
  check(capacity<buy.asks.at(-1)![0]*limits.step,'insufficient_ask_depth');
  qty-=qty%limits.step;
  check(qty>=limits.minimum&&qty>0n,'below_lot_minimum');
  // Walk both books at exactly the same tradable quantity after lot rounding.
  function consume(levels:Level[]){
    let remaining=qty,value=0n;
    for(const [price,size] of levels){
      const take=remaining<size?remaining:size;
      value+=take*price;remaining-=take;if(!remaining)break;
    }
    check(!remaining,'insufficient_bid_depth');
    return value;
  }
  const cost=consume(buy.asks),sale=consume(sell.bids);
  check(cost>=limits.minCost*base&&sale>=limits.minCost*base,'below_cost_minimum');
  const spent=ceil(cost,base),proceeds=sale/base;
  const total=spent+ceil(spent*BigInt(buyBps+buffer),10000n)+fixed;
  check(total<=budget,'over_budget');
  const net=proceeds-ceil(proceeds*BigInt(sellBps+buffer),10000n)-total;
  return {buy:buy.venue,sell:sell.venue,spent:display(total),net:display(net),observedAt:Math.min(buy.at,sell.at),delay:Math.max(buy.delay,sell.delay),atomic:false,executionEnabled:false};
}
// Venue symbols are a comparison key only. Matching ticker strings do not
// prove fungibility or establish a transferable, atomic arbitrage route.
export function pairFor(symbol:string,products:unknown,assets:unknown){
  check(/^[A-Z0-9]{1,18}$/.test(symbol)&&Array.isArray(products),'invalid_symbol');
  const alias=symbol==='BTC'?'XBT':symbol==='DOGE'?'XDG':symbol;
  const coin=products.map(record).filter(p=>p.id===symbol+'-USD'&&p.base_currency===symbol&&p.quote_currency==='USD');
  const k=record(assets);
  check(Array.isArray(k.error)&&!k.error.length,'kraken_error');
  const pairs=Object.entries(record(k.result)).filter(([,p])=>record(p).wsname===alias+'/USD');
  check(coin.length===1&&pairs.length===1,'no_unique_market');
  const c=coin[0]!,[kraken,raw]=pairs[0]!,r=record(raw);
  check(c.status==='online'&&r.status==='online'&&[c.cancel_only,c.trading_disabled,c.post_only,c.limit_only,c.auction_mode].every(x=>x===false),'market_offline');
  check(r.altname===alias+'USD'&&/^[A-Z0-9]+$/.test(kraken),'market_mismatch');
  const d=Number(r.lot_decimals);
  check(Number.isInteger(d)&&d>=0&&d<=18,'bad_step');
  const kc=10n**BigInt(18-d),cc=parseUnits(String(c.base_increment),18);
  check(cc>0n&&(cc%kc===0n||kc%cc===0n),'incompatible_lots');
  const minimum=parseUnits(String(r.ordermin),18);
  const a=micros(String(c.min_market_funds)),b=micros(String(r.costmin));
  check(minimum>0n&&a>0n&&b>0n,'missing_minimum');
  return {kraken,limits:{step:kc>cc?kc:cc,minimum,minCost:a>b?a:b}};
}
const coinbase='https://api.exchange.coinbase.com/products';
const kraken='https://api.kraken.com/0/public/';
let active:{symbol:string;promise:Promise<Book[]>}|undefined;
let nextRead=0;
async function books(symbol:string,key:string){
  if(active?.symbol===symbol)return active.promise;
  const start=Date.now();
  check(!active&&start>=nextRead,'book_cooldown');nextRead=start+1500;
  const promise=Promise.all([
    readFeed(coinbase+'/'+symbol+'-USD/book?level=2',0).then(raw=>parseBook('Coinbase',raw,Date.now(),Date.now()-start)),
    readFeed(kraken+'Depth?pair='+key+'&count=60',0).then(raw=>{
      const r=record(raw);check(Array.isArray(r.error)&&!r.error.length,'kraken_error');
      return parseBook('Kraken',record(r.result)[key],Date.now(),Date.now()-start);
    }),
  ]).finally(()=>{active=undefined;});
  active={symbol,promise};return promise;
}
export async function spreads(q:Record<string,unknown>){
  const budget=micros(String(q.amount)),fixed=micros(String(q.fixed));
  const symbol=String(q.symbol??'ETH').trim().toUpperCase();
  const a=Number(q.coinbase),b=Number(q.kraken),c=Number(q.buffer);
  check(budget>0n&&budget<=1000000000000n&&fixed>=0n&&fixed<budget,'bad_amount');
  check([a,b,c].every(n=>Number.isInteger(n)&&n>0&&n<=3000),'costs_required');
  check(/^[A-Z0-9]{1,18}$/.test(symbol),'invalid_symbol');
  const [products,assets]=await Promise.all([readFeed(coinbase,60000),readFeed(kraken+'AssetPairs',60000)]);
  const match=pairFor(symbol,products,assets);
  const [coin,other]=await books(symbol,match.kraken);
  const now=Date.now();
  return {market:symbol+'-USD',routes:[compareDepth(coin!,other!,budget,a,b,c,fixed,now,match.limits),
    compareDepth(other!,coin!,budget,b,a,c,fixed,now,match.limits)],executionEnabled:false};
}
