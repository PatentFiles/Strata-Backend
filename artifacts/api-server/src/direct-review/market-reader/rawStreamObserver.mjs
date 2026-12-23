import {authenticatedMarketStatus} from './marketStatus.mjs';
import {OrderBooks, offers, fixed} from '../../lib/strategies/matchedReplay/book.ts';
import {ObservationContinuity} from './marketDataContinuity.mjs';

const safe=Number.isSafeInteger;
const boundedTime=(x,now)=>safe(x)&&x>0&&x<=now&&now-x<=5000;
const payloadObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const sameTarget=(message,t)=>message.market_ticker===t.ticker
  && (message.open_ts===undefined||message.open_ts===t.openMs/1000)
  && (message.close_ts===undefined||message.close_ts===t.closeMs/1000)
  && (message.exchange_index===undefined||message.exchange_index===t.exchangeIndex);

// Only an otherwise valid fresh forward delta at the actual sequence check
// may identify a gap. Mark the local frame identity, never a caller field.
// Neither the frame nor a fabricated replacement sequence reaches the book.
const gaps=new WeakSet();
export const rejectedBookGap=frame=>gaps.delete(frame);
function validGapDelta(raw,t,book,received,now){
  const m=raw.msg;
  if(raw.type!=='orderbook_delta'||!sameTarget(m,t)||!book||book.sid!==raw.sid||
     !offers(book)||!boundedTime(book.providerAtMs,now)||book.providerAtMs<t.openMs||
     !boundedTime(raw.sending_ts_ms,now)||!boundedTime(m.ts_ms,raw.sending_ts_ms)||
     !boundedTime(m.ts_ms,now)||m.ts_ms<book.providerAtMs||now>=t.closeMs||
     !safe(m.clock)||m.clock<book.clock||m.clock<=book.snapshotClock||
     (m.side!=='yes'&&m.side!=='no')||m.is_deactivated===true||m.result!=null||
     (m.sid!==undefined&&m.sid!==raw.sid)||received<book.receivedAtMs)return false;
  try{
    const price=fixed(m.price_dollars,4),change=fixed(m.delta_fp,2,true);
    const next=(book[m.side].get(price)??0)+change;
    return price>0&&price<10000&&change!==0&&safe(next)&&next>=0&&next<=100000000;
  }catch{return false}
}

/** Orders-off raw-frame boundary. The caller must authenticate subscriptions;
 * this module does not open a socket or sign anything. */
export class RawStreamObserver {
  #depthProofs=new WeakMap(); #latestDepth; #data; #books; #clock; #target; #channels; #last={}; #lifecycle; #terminalBook=false;
  constructor(clock=Date.now){this.#clock=clock;this.#data=new ObservationContinuity(clock)}
  start(target,{lifecycleSid,bookSid}){
    if(!safe(lifecycleSid)||!safe(bookSid)||lifecycleSid<1||bookSid<1||lifecycleSid===bookSid)
      throw Error('invalid_subscriptions');
    this.#data.reset(target);this.#latestDepth=undefined;
    this.#target=Object.freeze({...target});
    this.#channels={lifecycle:lifecycleSid,book:bookSid};
    this.#books=new OrderBooks();
    this.#last={};this.#terminalBook=false;
    this.#lifecycle=undefined;
    return this.#data.epoch;
  }
  disconnect(epoch){
    if(epoch!==this.#data.epoch||this.#terminalBook)return false;
    this.#latestDepth=undefined;this.#data.disconnected(epoch);this.#channels=undefined;this.#books=undefined;this.#lifecycle=undefined;
    return false;
  }
  needsStatus(epoch){
    const t=this.#target,now=this.#clock();
    return epoch===this.#data.epoch&&!!this.#latestDepth&&!this.#lifecycle&&!this.#terminalBook&&
      t.openMs<=now&&now<t.closeMs&&this.#latestDepth.sourceAtMs>=t.openMs&&
      boundedTime(this.#latestDepth.sourceAtMs,now);
  }
  async observe(readRest,signal){
    const epoch=this.#data.epoch;
    const r=await this.#data.observe(readRest,signal),d=this.#latestDepth;
    const verified=r.source==='STREAM'||(r.source==='REST_STATUS_STREAM_BOOK'&&authenticatedMarketStatus(r.meta));
    if(!r.ready||!verified||!d||epoch!==this.#data.epoch||
       d.epoch!==epoch||d.sequence!==r.book.bookSequence||d.sourceAtMs!==r.book.observedAtMs)return r;
    const current=Object.freeze({...r});
    // The report's in-process identity is the token; no marker or plain
    // deserialized field can make a second object a producer-owned proof.
    this.#depthProofs.set(current,d);
    return current;
  }
  readCompletedDepth(report,{ticker,side,limitTicks,contracts,nowMs}){
    const depth=report&&this.#depthProofs.get(report);
    const life=report?.source==='REST_STATUS_STREAM_BOOK'?report.meta:this.#lifecycle;
    if(!depth||depth!==this.#latestDepth||depth.epoch!==this.#data.epoch||this.#terminalBook||
       !life||life.ticker!==ticker||this.#target.ticker!==ticker||
       !boundedTime(life.observedAtMs,nowMs)||!boundedTime(depth.sourceAtMs,nowMs)||
       depth.confirmedAtMs>nowMs||nowMs>=this.#target.closeMs||
       (side!=='YES'&&side!=='NO')||!safe(limitTicks)||limitTicks<1||limitTicks>=10000||
       !safe(contracts)||contracts<1||contracts>1000000)return null;
    const sideLevels=side==='YES'?depth.no:depth.yes;
    const available=sideLevels.reduce((q,[bid,qty])=>bid>0&&bid<10000&&10000-bid<=limitTicks?q+qty:q,0);
    if(!safe(available))return null;
    return Object.freeze({enough:available>=contracts*100,sourceAtMs:depth.sourceAtMs,
      bookSequence:depth.sequence,executionAuthority:'NONE'});
  }
  onFrame(epoch,raw,receivedAtMs,allowStatus=false){
    if(epoch!==this.#data.epoch||!this.#channels)return false;
    const fail=()=>this.#terminalBook?false:this.disconnect(epoch);
    if(!payloadObject(raw)||!payloadObject(raw.msg)||!safe(raw.seq)||raw.seq<1||
        !boundedTime(raw.sending_ts_ms,receivedAtMs)||!boundedTime(receivedAtMs,this.#clock()))
      return fail();
    const stream=raw.sid===this.#channels.lifecycle?'lifecycle':raw.sid===this.#channels.book?'book':null;
    if(stream==='book'&&this.#terminalBook)return false;
    if(!stream)return fail();
    if(this.#last[stream]!==undefined&&raw.seq!==this.#last[stream]+1){
      if(stream==='book'&&raw.seq>this.#last.book+1&&
         validGapDelta(raw,this.#target,this.#books.books.get(this.#target.ticker),receivedAtMs,this.#clock()))
        gaps.add(raw);
      return fail();
    }
    this.#last[stream]=raw.seq;
    const t=this.#target,m=raw.msg;
    const deliver=value=>this.#data.consume({epoch,stream,sequence:raw.seq,ticker:value?t.ticker:'other',value});
    if(stream==='lifecycle'){
      if(m.market_ticker===t.ticker||m.event_ticker===t.ticker.replace(/-[0-9]{2}$/,''))this.#latestDepth=undefined;
      const eventTicker=t.ticker.replace(/-[0-9]{2}$/,'');
      if(raw.type==='milestone_updated')return deliver();
      if(['event_lifecycle','event_fee_update','event_finalized'].includes(raw.type)){
        if(typeof m.event_ticker!=='string')return fail();
        if(raw.type==='event_finalized'&&m.event_ticker===eventTicker){
          const finalAt=Number.isSafeInteger(m.finalized_ts)?m.finalized_ts*1000:NaN;
          if(!boundedTime(finalAt,raw.sending_ts_ms)||finalAt<t.openMs)return fail();
          deliver({...t,exchangeIndex:t.exchangeIndex,status:'finalized',result:null,finality:'EXACT_EVENT_FINALIZED',observedAtMs:raw.sending_ts_ms});
          return fail();
        }
        if(raw.type==='event_fee_update'&&m.event_ticker===eventTicker)return fail();
        return deliver();
      }
      if(raw.type!=='market_lifecycle_v2')return fail();
      if(typeof m.market_ticker!=='string')return fail();
      if(m.market_ticker!==t.ticker)return deliver();
      if(!sameTarget(m,t))return fail();
      if(['deactivated','determined','settled','closed'].includes(m.event_type)){
        this.#lifecycle=undefined;
        const decisive=m.event_type==='settled'||(m.event_type==='determined'&&['yes','no'].includes(m.result));
        return deliver({...t,exchangeIndex:t.exchangeIndex,status:'inactive',result:m.result??null,
          ...(decisive?{finality:'EXACT_MARKET_TERMINAL'}:{}),observedAtMs:raw.sending_ts_ms});
      }
      if(!['created','activated','metadata_updated'].includes(m.event_type)||
         (m.is_deactivated!==undefined&&m.is_deactivated!==false)||
         (m.result!=null&&m.result!==''))return fail();
      if(m.event_type==='metadata_updated'){
        // The documented metadata frame need not repeat active state or identity
        // fields. Compare its strike to existing exact state, without extending it.
        if(m.strike_type!=='greater_or_equal'||!Number.isFinite(m.floor_strike)||
           m.floor_strike<=0||m.cap_strike!=null)return fail();
        if((this.#lifecycle&&this.#lifecycle.strike!==m.floor_strike)||
           (allowStatus&&m.floor_strike!==t.strike))return fail();
        return deliver();
      }
      const fields=m.event_type==='created'?m.additional_metadata:m;
      const complete=payloadObject(fields)&&m.exchange_index===t.exchangeIndex&&m.open_ts===t.openMs/1000&&m.close_ts===t.closeMs/1000
        &&fields.strike_type==='greater_or_equal'&&Number.isFinite(fields.floor_strike)&&fields.floor_strike>0
        &&fields.cap_strike==null;
      // A sparse reactivation cannot itself supply status. Permit only the
      // exact signed status path to corroborate it, never fill absent fields.
      if(!complete&&allowStatus&&m.event_type==='activated'&&!this.#lifecycle&&
         m.additional_metadata===undefined&&m.cap_strike==null&&m.result==null&&
         (m.strike_type===undefined||m.strike_type==='greater_or_equal')&&
         (m.floor_strike===undefined||m.floor_strike===t.strike))return deliver();
      if(!complete){
        // A partial event cannot refresh, authorize or preserve old evidence.
        return fail();
      }
      if(allowStatus&&fields.floor_strike!==t.strike)return fail();
      if(m.event_type!=='activated'&&!this.#lifecycle)return deliver();
      if(this.#lifecycle&&this.#lifecycle.strike!==fields.floor_strike)return fail();
      if(m.event_type==='created')return fail();
      this.#lifecycle={...t,exchangeIndex:t.exchangeIndex,status:'active',result:null,strike:fields.floor_strike,
        strikeType:fields.strike_type,observedAtMs:raw.sending_ts_ms};
      return deliver(this.#lifecycle);
    }
    if(!['orderbook_snapshot','orderbook_delta','ok'].includes(raw.type))return fail();
    if(raw.type!=='ok'&&m.market_ticker!==t.ticker)return fail();
    if(this.#terminalBook)return false;
    if(raw.type==='orderbook_snapshot'||raw.type==='orderbook_delta')this.#latestDepth=undefined;
    const before=this.#books.books.get(t.ticker);
    const frame=raw.type==='orderbook_snapshot'?{...raw,msg:{yes_dollars_fp:[],no_dollars_fp:[],...m}}:raw;
    const update=this.#books.apply({connection:String(epoch),frame},receivedAtMs,receivedAtMs);
    if(update.resnapshotRequired)return fail();
    const after=this.#books.books.get(t.ticker);
    // A full snapshot replaces prior depth; it is not a heartbeat for the last quote.
    // Losing either required side revokes old depth even inside a pending clock group.
    // Depth becomes usable again only after a coherent new group is confirmed.
    const invalidateBook=(book,terminalBook=false)=>deliver({...t,exchangeIndex:t.exchangeIndex,complete:false,terminalBook,observedAtMs:book.providerAtMs});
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
    if(!quote)return invalidateBook(before);
    const ok=deliver({...t,exchangeIndex:t.exchangeIndex,complete:true,observedAtMs:before.providerAtMs,
      confirmedAtMs:receivedAtMs,bookSequence:before.seq,bookClock:before.clock,...quote});
    // Retain only depth from the completed clock group, and never cite a
    // level whose size has already declined in the newly opened clock.
    const noDepletion=side=>[...before[side]].every(([tick,qty])=>(after[side].get(tick)??0)>=qty);
    if(ok&&noDepletion('yes')&&noDepletion('no')){
      const freezeLevels=side=>Object.freeze([...before[side]].map(x=>Object.freeze(x)));
      this.#latestDepth=Object.freeze({epoch,sequence:before.seq,sourceAtMs:before.providerAtMs,
        confirmedAtMs:receivedAtMs,yes:freezeLevels('yes'),no:freezeLevels('no')});
    }
    return ok;
  }
}
