import {integer,label,object,reject,TICKER,SOURCE_MAX_AGE_MS,type JsonObject,type Side} from './schema';
export type Levels=Map<number,number>;
export type Book=Readonly<{
 market:string;yes:Levels;no:Levels;providerAtMs:number;receivedAtMs:number;availableAtMs:number;
 connection:string;sid:number;seq:number;clock:number;snapshotClock:number;firstSnapshotAtMs:number;
}>;
export type BookUpdate=Readonly<{market?:string;invalidated:readonly string[];reason?:string;resnapshotRequired:boolean}>;
/** Parse declared provider precision, never infer cents versus dollars. */
export function fixed(raw:unknown,places:number,signed=false):number {
 if(typeof raw!=='string'||!(signed?/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/:/^(?:0|[1-9]\d*)(?:\.\d+)?$/).test(raw))reject('FIXED_POINT_INVALID');
 const negative=raw.startsWith('-'),text=negative?raw.slice(1):raw;
 const [whole,fraction='']=text.split('.');
 if(fraction.length>places||whole!.length>12)reject('FIXED_POINT_PRECISION_INVALID');
 const n=BigInt(whole!)*10n**BigInt(places)+BigInt(fraction.padEnd(places,'0'));
 if(n>BigInt(Number.MAX_SAFE_INTEGER))reject('FIXED_POINT_RANGE_INVALID');
 return Number(negative?-n:n);
}
function depth(raw:unknown):Levels {
 if(!Array.isArray(raw)||raw.length>10_001)reject('SNAPSHOT_DEPTH_INVALID');
 const levels:Levels=new Map();
 for(const row of raw){
  if(!Array.isArray(row)||row.length!==2)reject('SNAPSHOT_LEVEL_INVALID');
  const p=integer(fixed(row[0],4),0,10_000),q=integer(fixed(row[1],2),1,100_000_000);
  if(levels.has(p))reject('SNAPSHOT_DUPLICATE_PRICE');levels.set(p,q);
 }
 return levels;
}
export const copyBook=(b:Book):Book=>({...b,yes:new Map(b.yes),no:new Map(b.no)});
export function freshBook(book:Book|undefined,now:number):book is Book {
 return Boolean(book&&book.providerAtMs<=book.receivedAtMs&&book.receivedAtMs<=book.availableAtMs&&
  book.availableAtMs<=now&&now-book.providerAtMs<=SOURCE_MAX_AGE_MS&&now-book.receivedAtMs<=SOURCE_MAX_AGE_MS);
}
export function bestBid(book:Book,side:Side):number|null {
 const levels=book[side];return levels.size?Math.max(...levels.keys()):null;
}
export function offers(book:Book):{upOffer:number;downOffer:number}|null {
 const yes=bestBid(book,'yes'),no=bestBid(book,'no');
 if(yes===null||no===null||yes+no>10_000||yes<=0||no<=0||yes>=10_000||no>=10_000)return null;
 return {upOffer:(10_000-no)/10_000,downOffer:(10_000-yes)/10_000};
}
export type VisibleLevel=Readonly<{tick:number;quantityHundredths:number;bookSide:Side;bidTick:number}>;
export function visible(book:Book,side:Side,action:'BUY'|'SELL',limitTick:number):VisibleLevel[]{
 const bookSide:Side=action==='BUY'?(side==='yes'?'no':'yes'):side;
 return [...book[bookSide]].map(([p,q])=>({tick:action==='BUY'?10_000-p:p,quantityHundredths:q,bookSide,bidTick:p}))
  .filter(l=>action==='BUY'?l.tick>0&&l.tick<=limitTick:l.tick>=limitTick)
  .sort((a,b)=>action==='BUY'?a.tick-b.tick:b.tick-a.tick);
}

/** One sequence cursor per connection/subscription, NOT per market. Exchange
 * clocks may repeat across deltas and are only comparable within a market.
 * A broken reconstruction is discarded, and only a fresh snapshot restores it. */
export class OrderBooks {
 readonly books=new Map<string,Book>();
 private readonly sequences=new Map<string,number>();
 private connection:string|undefined;
 invalidateAll():string[]{const markets=[...this.books.keys()];this.books.clear();return markets;}
 apply(raw:JsonObject,receivedAtMs:number,availableAtMs:number):BookUpdate {
  let market:string|undefined;
  try {
   const connection=label(raw.connection),frame=object(raw.frame),type=label(frame.type);
   const msg=object(frame.msg??{});
   const priorMarkets=this.connection!==undefined&&this.connection!==connection?this.invalidateAll():[];
   this.connection=connection;
   if(msg.market_ticker!==undefined)market=label(msg.market_ticker,TICKER);
   const sidValue=frame.sid??msg.sid;
   const invalidated=new Set(priorMarkets);
   let reason=priorMarkets.length?'WS_CONNECTION_REPLACED':undefined;
   let sid:number|undefined,seq:number|undefined;
   if(frame.seq!==undefined){
    sid=integer(sidValue,1);seq=integer(frame.seq,1);
    const key=connection+':'+sid,last=this.sequences.get(key);
    if(last!==undefined&&seq!==last+1){
     for(const key of this.invalidateAll())invalidated.add(key);
     if(market)invalidated.add(market);
     reason=seq<=last?'WS_SEQUENCE_REGRESSION':'WS_SEQUENCE_GAP';
     if(seq<=last)return {market,invalidated:[...invalidated],reason,resnapshotRequired:true};
    }
    this.sequences.set(key,seq);
   }
   if(type==='error'){
    for(const key of this.invalidateAll())invalidated.add(key);
    return {invalidated:[...invalidated],reason:'WS_PROVIDER_ERROR',resnapshotRequired:true};
   }
   if(type!=='orderbook_snapshot'&&type!=='orderbook_delta')
    return {invalidated:[...invalidated],...(reason?{reason}:{}),resnapshotRequired:Boolean(reason)};
   if(!market||sid===undefined||seq===undefined)reject('BOOK_SEQUENCE_OR_IDENTITY_MISSING');
   const sent=integer(frame.sending_ts_ms,1,receivedAtMs),clock=integer(msg.clock);
   const source=type==='orderbook_delta'?integer(msg.ts_ms,1,sent):sent;
   const old=this.books.get(market);
   if(type==='orderbook_snapshot'){
    const yes=depth(msg.yes_dollars_fp),no=depth(msg.no_dollars_fp);
    if(old&&clock<old.clock){invalidated.add(market);reason='EXCHANGE_CLOCK_REGRESSION';}
    this.books.set(market,Object.freeze({market,yes,no,providerAtMs:source,receivedAtMs,availableAtMs,
     connection,sid,seq,clock,snapshotClock:clock,firstSnapshotAtMs:old?.firstSnapshotAtMs??availableAtMs}));
   }else{
    if(!old||old.connection!==connection||old.sid!==sid)reject('DELTA_REQUIRES_FRESH_SNAPSHOT');
    if(clock<old.clock||clock<=old.snapshotClock)reject('EXCHANGE_CLOCK_REGRESSION');
    if(msg.side!=='yes'&&msg.side!=='no')reject('DELTA_SIDE_INVALID');
    const p=integer(fixed(msg.price_dollars,4),0,10_000),change=fixed(msg.delta_fp,2,true);
    const next=(old[msg.side].get(p)??0)+change;
    if(!Number.isSafeInteger(next)||next<0||next>100_000_000)reject('DELTA_QUANTITY_INVALID');
    const updated=new Map(old[msg.side]);if(next===0)updated.delete(p);else updated.set(p,next);
    this.books.set(market,Object.freeze({...old,[msg.side]:updated,providerAtMs:source,receivedAtMs,availableAtMs,seq,clock}));
   }
   return {market,invalidated:[...invalidated],...(reason?{reason}:{}),resnapshotRequired:Boolean(reason)};
  }catch(error){
   const reason=error instanceof Error?error.message:'BOOK_INVALID';
   const invalidated=market?(this.books.delete(market),[market]):this.invalidateAll();
   return {market,invalidated,reason,resnapshotRequired:true};
  }
 }
}
