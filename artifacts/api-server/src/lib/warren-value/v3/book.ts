import {int,requireThat,ticker,fresh,digest,WARREN_VALUE_V3 as S} from './spec';import type {ValueBook} from './economics';
type Ladder=Map<number,number>;
type Book={market:string;yes:Ladder;no:Ladder;snapshotClock:number;clock:number;providerAtMs:number;receivedAtMs:number;seq:number;valid:boolean};
export type BookEnvelope={connection:string;receivedAtMs:number;updateIntervalMs:0;frame:{type:'orderbook_snapshot'|'orderbook_delta'|'ok'|'unsubscribed';sid:number;seq:number;sending_ts_ms?:number;msg:Record<string,unknown>}};
const fixed=(raw:unknown,scale:number,signed=false):number=>{
 requireThat(typeof raw==='string'&&(signed?/^-?[0-9]{1,12}(?:\.[0-9]+)?$/:/^[0-9]{1,12}(?:\.[0-9]+)?$/).test(raw),'book_decimal_invalid');
 const negative=raw.startsWith('-'),[whole,decimal='']=raw.replace(/^-/,'').split('.');requireThat(decimal.length<=scale,'book_decimal_precision');
 const v=BigInt(whole!)*10n**BigInt(scale)+BigInt(decimal.padEnd(scale,'0'));requireThat(v<=BigInt(Number.MAX_SAFE_INTEGER),'book_number_range');return Number(v)*(negative?-1:1);
};
/** One authenticated WS book subscription, side prices explicitly requested as
 * use_yes_price=false. Every message sequence counts, including controls.
 * Market clocks can repeat within a book action; they are never a dedup key.
 * Reconnect or sequence gaps invalidate all prior depth until fresh snapshots.
 * No snapshot is obtained from REST and no missing depth is synthesized. */
export class SequencedBooks{
 private generation:string|null=null;private sid:number|null=null;private sequence=0;private books=new Map<string,Book>();
 invalidate(){for(const b of this.books.values())b.valid=false;}
 apply(e:BookEnvelope):{ok:boolean;reason:string;market:string|null}{
  let market:string|null=null;
  try{
   requireThat(e&&typeof e.connection==='string'&&/^[A-Za-z0-9:_-]{1,100}$/.test(e.connection)&&int(e.receivedAtMs,1)&&e.updateIntervalMs===0&&
    e.frame&&int(e.frame.sid,1)&&int(e.frame.seq,1),'book_envelope_invalid');
   const f=e.frame,newSession=this.generation!==e.connection||this.sid!==f.sid;
   if(newSession){this.books.clear();this.generation=e.connection;this.sid=f.sid;this.sequence=0;}
   // Replayed/backwards snapshots cannot repair continuity. Sequence gaps
   // need a strictly newer snapshot. Control frames also count in sequence.
   requireThat(newSession||this.sequence===0||f.seq>this.sequence,'book_sequence_replayed');
   const gap=this.sequence!==0&&f.seq!==this.sequence+1;if(gap)this.invalidate();this.sequence=f.seq;
   if(f.type==='unsubscribed'){this.invalidate();return {ok:false,reason:'book_unsubscribed',market:null};}
   if(f.type==='ok')return {ok:!gap,reason:gap?'book_sequence_gap':'book_control_observed',market:null};
   requireThat(f.type==='orderbook_snapshot'||f.type==='orderbook_delta','book_message_type_invalid');
   const m=f.msg;requireThat(m&&ticker(m.market_ticker),'book_market_invalid');market=m.market_ticker;
   const clock=m.clock;requireThat(int(clock,1),'book_clock_missing');
   const provider=m.ts_ms??f.sending_ts_ms;requireThat(typeof provider==='number'&&fresh(provider,e.receivedAtMs,S.bookMaxAgeMs),'book_provider_clock_invalid');
   if(f.type==='orderbook_snapshot'){
    const old=this.books.get(market);
    requireThat(newSession||!old||clock>=old.clock&&provider>=old.providerAtMs&&e.receivedAtMs>=old.receivedAtMs,'book_snapshot_clock_regression');
    const ladder=(raw:unknown):Ladder=>{requireThat(Array.isArray(raw)&&raw.length<=1000,'book_snapshot_ladder_invalid');const levels=new Map<number,number>();
     for(const row of raw){requireThat(Array.isArray(row)&&row.length===2,'book_snapshot_level_invalid');const p=fixed(row[0],4)*100,q=fixed(row[1],2);
      requireThat(int(p,100,999900)&&int(q,1,100000000)&&!levels.has(p),'book_snapshot_level_duplicate_or_invalid');levels.set(p,q);}return levels;};
    requireThat(this.books.has(market)||this.books.size<128,'book_market_limit');
    this.books.set(market,{market,yes:ladder(m.yes_dollars_fp??[]),no:ladder(m.no_dollars_fp??[]),snapshotClock:clock,clock,providerAtMs:provider,receivedAtMs:e.receivedAtMs,seq:f.seq,valid:true});
    return {ok:true,reason:gap||newSession?'book_fresh_snapshot_after_reset':'book_snapshot_replaced',market};
   }
   const b=this.books.get(market);requireThat(!gap&&!newSession&&b?.valid,'book_snapshot_required_after_gap');
   requireThat(clock>b.snapshotClock&&clock>=b.clock&&provider>=b.providerAtMs&&e.receivedAtMs>=b.receivedAtMs&&(m.side==='yes'||m.side==='no'),'book_delta_clock_or_side_invalid');
   const px=fixed(m.price_dollars,4)*100,delta=fixed(m.delta_fp,2,true),levels=m.side==='yes'?b.yes:b.no;
   requireThat(int(px,100,999900)&&Number.isSafeInteger(delta),'book_delta_price_or_quantity');const next=(levels.get(px)??0)+delta;
   requireThat(int(next,0,100000000)&&(!next||levels.has(px)||levels.size<1000),'book_delta_underflow_or_limit');
   if(next===0)levels.delete(px);else levels.set(px,next);b.clock=clock;b.providerAtMs=provider;b.receivedAtMs=e.receivedAtMs;b.seq=f.seq;
   return {ok:true,reason:'book_delta_applied',market};
  }catch(e){this.invalidate();return {ok:false,reason:e instanceof Error&&e.message.startsWith('wv3_')?e.message:'book_frame_invalid',market};}
 }
 current(market:string,now:number,priceTickMicros:number):ValueBook|null{
  const b=this.books.get(market);if(!b?.valid||!this.generation||!fresh(b.receivedAtMs,now,S.bookMaxAgeMs)||!fresh(b.providerAtMs,now,S.bookMaxAgeMs)||
   !int(priceTickMicros,100,10000)||1000000%priceTickMicros)return null;
  const ladder=(levels:Ladder)=>[...levels.entries()].sort((a,b)=>b[0]-a[0]).map(([priceMicros,quantityHundredths])=>({priceMicros,quantityHundredths}));
  const yes=ladder(b.yes),no=ladder(b.no);if(!yes.length||!no.length||yes[0]!.priceMicros+no[0]!.priceMicros>=1000000)return null;
  return {market,observedAtMs:b.receivedAtMs,providerAtMs:b.providerAtMs,generation:this.generation,sequence:b.seq,clock:b.clock,continuity:'CONTIGUOUS',priceTickMicros,yesBids:yes,noBids:no};
 }
}
