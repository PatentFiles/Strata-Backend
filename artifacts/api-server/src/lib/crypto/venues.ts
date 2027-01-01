import {check,micros,display} from './mandate';
import {readFeed,record} from './catalog';
import {parseUnits} from './amounts';

type Level=[bigint,bigint];
export type Book={venue:string;asks:Level[];bids:Level[];at:number;delay:number};
const base=100_000_000n,ceil=(a:bigint,b:bigint)=>(a+b-1n)/b;
function levels(rows:unknown,ascending:boolean){
  check(Array.isArray(rows)&&rows.length,'empty_book');
  const result:Level[]=[];
  for(const row of rows.slice(0,60)){
    check(Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]==='string','invalid_book');
    const p=micros(row[0]),q=parseUnits(row[1],8);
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
export function compareDepth(buy:Book,sell:Book,budget:bigint,buyBps:number,sellBps:number,buffer:number,fixed:bigint,now=Date.now()){
  check(buy.venue!==sell.venue&&budget>0n&&fixed>=0n&&fixed<budget,'bad_route');
  check([buyBps,sellBps,buffer].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=3000),'bad_cost');
  check([buy,sell].every(b=>now>=b.at&&now-b.at<=3000&&b.delay<=1800&&b.delay>=0)&&Math.abs(buy.at-sell.at)<=1200,'stale_books');
  const cash=(budget-fixed)*10000n/(10000n+BigInt(buyBps+buffer));
  let spent=0n,qty=0n;
  for(const [price,size] of buy.asks){
    const canBuy=(cash-spent)*base/price;
    const take=canBuy<size?canBuy:size;
    spent+=ceil(take*price,base);qty+=take;
    if(take<size)break;
  }
  check(qty>0n&&cash-spent<ceil(buy.asks.at(-1)![0],base),'insufficient_ask_depth');
  let remaining=qty,proceeds=0n;
  for(const [price,size] of sell.bids){
    const take=remaining<size?remaining:size;
    proceeds+=take*price/base;remaining-=take;if(!remaining)break;
  }
  check(!remaining,'insufficient_bid_depth');
  const total=spent+ceil(spent*BigInt(buyBps+buffer),10000n)+fixed;
  check(total<=budget,'over_budget');
  const net=proceeds-ceil(proceeds*BigInt(sellBps+buffer),10000n)-total;
  return {buy:buy.venue,sell:sell.venue,spent:display(total),net:display(net),observedAt:Math.min(buy.at,sell.at),delay:Math.max(buy.delay,sell.delay),atomic:false,executionEnabled:false};
}
let active:Promise<Book[]>|undefined;
let nextRead=0;
async function books(){
  if(active)return active;
  const start=Date.now();
  check(start>=nextRead,'book_cooldown');nextRead=start+1500;
  active=Promise.all([
    readFeed('https://api.exchange.coinbase.com/products/ETH-USD/book?level=2',0).then(raw=>parseBook('Coinbase',raw,Date.now(),Date.now()-start)),
    readFeed('https://api.kraken.com/0/public/Depth?pair=ETHUSD&count=60',0).then(raw=>{
      const r=record(raw);check(Array.isArray(r.error)&&!r.error.length,'kraken_error');
      return parseBook('Kraken',record(r.result).XETHZUSD,Date.now(),Date.now()-start);
    }),
  ]).finally(()=>{active=undefined;});
  return active;
}
export async function spreads(q:Record<string,unknown>){
  const budget=micros(String(q.amount)),fixed=micros(String(q.fixed));
  check(budget>0n&&budget<=1000000000000n,'bad_amount');
  const [coin,kraken]=await books();
  const a=Number(q.coinbase),b=Number(q.kraken),c=Number(q.buffer);
  check(a>0&&b>0&&c>0,'costs_required');
  return {market:'ETH-USD',routes:[compareDepth(coin!,kraken!,budget,a,b,c,fixed),compareDepth(kraken!,coin!,budget,b,a,c,fixed)],executionEnabled:false};
}
