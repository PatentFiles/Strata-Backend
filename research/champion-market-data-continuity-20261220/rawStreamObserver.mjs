import {OrderBooks, offers} from '../../artifacts/api-server/src/lib/strategies/matchedReplay/book.ts';
import {ObservationContinuity} from './marketDataContinuity.mjs';

const safe=Number.isSafeInteger;
const boundedTime=(x,now)=>safe(x)&&x>0&&x<=now&&now-x<=5000;
const payloadObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const sameTarget=(message,t)=>message.market_ticker===t.ticker
  && (message.open_ts===undefined||message.open_ts===t.openMs/1000)
  && (message.close_ts===undefined||message.close_ts===t.closeMs/1000)
  && (message.exchange_index===undefined||message.exchange_index===2);

/** Orders-off raw-frame boundary. The caller must authenticate subscriptions;
 * this module does not open a socket or sign anything. */
export class RawStreamObserver {
  #data; #books; #clock; #target; #channels; #last={}; #lifecycle; #terminalBook=false;
  constructor(clock=Date.now){this.#clock=clock;this.#data=new ObservationContinuity(clock)}
  start(target,{lifecycleSid,bookSid}){
    if(!safe(lifecycleSid)||!safe(bookSid)||lifecycleSid<1||bookSid<1||lifecycleSid===bookSid)
      throw Error('invalid_subscriptions');
    this.#data.reset(target);
    this.#target=Object.freeze({...target});
    this.#channels={lifecycle:lifecycleSid,book:bookSid};
    this.#books=new OrderBooks();
    this.#last={};this.#terminalBook=false;
    this.#lifecycle=undefined;
    return this.#data.epoch;
  }
  disconnect(epoch){
    if(epoch!==this.#data.epoch||this.#terminalBook)return false;
    this.#data.disconnected(epoch);this.#channels=undefined;this.#books=undefined;this.#lifecycle=undefined;
    return false;
  }
  observe(readRest,signal){return this.#data.observe(readRest,signal)}
  onFrame(epoch,raw,receivedAtMs){
    if(epoch!==this.#data.epoch||!this.#channels||this.#terminalBook)return false;
    const fail=()=>this.disconnect(epoch);
    if(!payloadObject(raw)||!payloadObject(raw.msg)||!safe(raw.seq)||raw.seq<1||
        !boundedTime(raw.sending_ts_ms,receivedAtMs)||!boundedTime(receivedAtMs,this.#clock()))
      return fail();
    const stream=raw.sid===this.#channels.lifecycle?'lifecycle':raw.sid===this.#channels.book?'book':null;
    if(!stream||(this.#last[stream]!==undefined&&raw.seq!==this.#last[stream]+1))return fail();
    this.#last[stream]=raw.seq;
    const t=this.#target,m=raw.msg;
    const deliver=value=>this.#data.consume({epoch,stream,sequence:raw.seq,ticker:value?t.ticker:'other',value});
    if(stream==='lifecycle'){
      const eventTicker=t.ticker.replace(/-[0-9]{2}$/,'');
      if(raw.type==='milestone_updated')return deliver();
      if(['event_lifecycle','event_fee_update','event_finalized'].includes(raw.type)){
        if(typeof m.event_ticker!=='string')return fail();
        if(raw.type!=='event_lifecycle'&&m.event_ticker===eventTicker)return fail();
        return deliver();
      }
      if(raw.type!=='market_lifecycle_v2')return fail();
      if(typeof m.market_ticker!=='string')return fail();
      if(m.market_ticker!==t.ticker)return deliver();
      if(!sameTarget(m,t))return fail();
      if(['deactivated','determined','settled','closed'].includes(m.event_type)){
        this.#lifecycle=undefined;
        return deliver({...t,exchangeIndex:2,status:'inactive',result:m.result??null,observedAtMs:raw.sending_ts_ms});
      }
      if(!['created','activated','metadata_updated'].includes(m.event_type))return fail();
      if(m.event_type==='metadata_updated'){
        // The documented metadata frame need not repeat active state or identity
        // fields. Compare its strike to existing exact state, without extending it.
        if(m.strike_type!=='greater_or_equal'||!Number.isFinite(m.floor_strike)||
           m.floor_strike<=0||m.cap_strike!=null)return fail();
        if(this.#lifecycle&&this.#lifecycle.strike!==m.floor_strike)return fail();
        return deliver();
      }
      const fields=m.event_type==='created'?m.additional_metadata:m;
      const complete=payloadObject(fields)&&m.exchange_index===2&&m.open_ts===t.openMs/1000&&m.close_ts===t.closeMs/1000
        &&fields.strike_type==='greater_or_equal'&&Number.isFinite(fields.floor_strike)&&fields.floor_strike>0
        &&fields.cap_strike==null;
      if(!complete){
        // A partial event cannot refresh, authorize or preserve old evidence.
        return fail();
      }
      if(m.event_type!=='activated'&&!this.#lifecycle)return deliver();
      if(this.#lifecycle&&this.#lifecycle.strike!==fields.floor_strike)return fail();
      if(m.event_type==='created')return fail();
      this.#lifecycle={...t,exchangeIndex:2,status:'active',result:null,strike:fields.floor_strike,
        strikeType:fields.strike_type,observedAtMs:raw.sending_ts_ms};
      return deliver(this.#lifecycle);
    }
    if(!['orderbook_snapshot','orderbook_delta','ok'].includes(raw.type))return fail();
    if(raw.type!=='ok'&&m.market_ticker!==t.ticker)return fail();
    if(this.#terminalBook)return false;
    const before=this.#books.books.get(t.ticker);
    const frame=raw.type==='orderbook_snapshot'?{...raw,msg:{yes_dollars_fp:[],no_dollars_fp:[],...m}}:raw;
    const update=this.#books.apply({connection:String(epoch),frame},receivedAtMs,receivedAtMs);
    if(update.resnapshotRequired)return fail();
    const after=this.#books.books.get(t.ticker);
    // A full snapshot replaces prior depth; it is not a heartbeat for the last quote.
    // Losing either required side revokes old depth even inside a pending clock group.
    // Depth becomes usable again only after a coherent new group is confirmed.
    const invalidateBook=(book,terminalBook=false)=>deliver({...t,exchangeIndex:2,complete:false,terminalBook,observedAtMs:book.providerAtMs});
    // Both explicitly supplied empty sides on a full exact-market snapshot
    // terminate this book epoch. A missing side or a one-sided book does not.
    if(raw.type==='orderbook_snapshot'&&after&&Array.isArray(m.yes_dollars_fp)&&!m.yes_dollars_fp.length&&
       Array.isArray(m.no_dollars_fp)&&!m.no_dollars_fp.length){
      this.#terminalBook=true;
      return invalidateBook(after,true);
    }
    if(after&&(raw.type==='orderbook_snapshot'||(raw.type==='orderbook_delta'&&!offers(after))))
      return invalidateBook(after);
    // Only a higher exchange clock proves all updates at the previous clock
    // arrived. This does not re-time the older book to this confirmation.
    if(raw.type!=='orderbook_delta'||!before||!after||after.clock<=before.clock)return deliver();
    const quote=offers(before);
    return quote?deliver({...t,exchangeIndex:2,complete:true,observedAtMs:before.providerAtMs,
      confirmedAtMs:receivedAtMs,bookSequence:before.seq,bookClock:before.clock,...quote}):invalidateBook(before);
  }
}
