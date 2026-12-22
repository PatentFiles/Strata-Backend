// Orders-disabled observation core. Adapters supply normalized provider evidence.
// Never synthesize fresh clocks from socket liveness or return execution authority.
import {authenticatedMarketStatus} from './marketStatus.mjs';
const integer = Number.isSafeInteger;
const tickerOK = x => typeof x === 'string' && /^KXBTC15M-[A-Z0-9]+-[0-9]{2}$/.test(x);
const timeOK = (x,now,age) => integer(x) && x > 0 && x <= now && now-x <= age;
const matches = (m,t) => m?.ticker===t.ticker && m.openMs===t.openMs && m.closeMs===t.closeMs;
const active = (m,t,now) => matches(m,t) && m.exchangeIndex===t.exchangeIndex && m.status==='active' &&
  Number.isFinite(m.strike) && m.strike>0 && m.strikeType==='greater_or_equal' && m.result===null &&
  timeOK(m.observedAtMs,now,5000);
const complete = (b,t,now) => matches(b,t) && b.exchangeIndex===t.exchangeIndex && b.complete===true &&
  timeOK(b.observedAtMs,now,5000);
const marketKey = t => JSON.stringify([t.ticker,t.openMs,t.closeMs,t.exchangeIndex]);
const deny = reason => ({ready:false,reason,executionAuthority:'NONE'});

export class ObservationContinuity {
  // Market facts survive socket resets; none is an execution capability.
  #confirmedFinality=new Set(); #emptyBookSuspicion=new Map();
  #corroborated;
  #epoch=0; #target; #life; #book; #states={}; #request; #bookRevision=0; #terminalBook=false; #blockedUntil=0; #clock; #statusConflict=false;
  constructor(clock=Date.now){this.#clock=clock}
  get epoch(){return this.#epoch}
  reset(target){
    if(!tickerOK(target?.ticker)||!integer(target.exchangeIndex)||target.exchangeIndex<0||!integer(target.openMs)||!integer(target.closeMs)||target.closeMs-target.openMs!==900000)
      throw Error('invalid_target');
    this.#corroborated=undefined;this.#epoch++;this.#statusConflict=false;this.#terminalBook=false;this.#target=Object.freeze({...target});this.#life=undefined;this.#book=undefined;
    this.#states={lifecycle:{seq:0,valid:true},book:{seq:0,valid:true}};
    this.#request?.controller.abort();
    return this.#epoch;
  }
  disconnected(epoch){
    if(epoch!==this.#epoch||!this.#target)return;
    this.reset(this.#target);
  }
  consume({epoch,stream,sequence,ticker,value}){
    if(epoch!==this.#epoch||!this.#states[stream])return false;
    const state=this.#states[stream];
    if(!state.valid||(stream==='book'&&this.#terminalBook))return false;
    if(!integer(sequence)||sequence<1||(state.seq!==0&&sequence!==state.seq+1)){
      this.disconnected(epoch); return false;
    }
    // Lifecycle subscription is global: unrelated tickers still advance its sequence.
    state.seq=sequence;
    if(ticker!==this.#target.ticker) return true;
    const previous=stream==='lifecycle'?this.#life:this.#book;
    if(!matches(value,this.#target)||!timeOK(value.observedAtMs,this.#clock(),5000)||
       (previous&&value.observedAtMs<previous.observedAtMs)){
      this.disconnected(epoch);return false;
    }
    if(stream==='lifecycle'){
      this.#corroborated=undefined;
      this.#life=Object.freeze({...value});
      if(value.exchangeIndex===this.#target.exchangeIndex&&['EXACT_MARKET_TERMINAL','EXACT_EVENT_FINALIZED'].includes(value.finality)){
        this.#confirmedFinality.add(marketKey(this.#target));
        this.#request?.controller.abort();
      }
    }
    else if(value.complete===true)this.#book=Object.freeze({...value});
    else {
      this.#corroborated=undefined;this.#book=undefined;this.#bookRevision++;
      if(value.terminalBook===true){
        this.#terminalBook=true;
        const key=marketKey(this.#target);
        this.#emptyBookSuspicion.set(key,Math.max(this.#emptyBookSuspicion.get(key)??0,value.observedAtMs));
        this.#request?.controller.abort();
      }
    }
    return true;
  }
  #window(now){
    const t=this.#target;
    return integer(now)&&t&&t.openMs<=now&&now<t.closeMs?t:null;
  }
  #fromStream(t,now){
    if(!active(this.#life,t,now)||!complete(this.#book,t,now))return null;
    const key=marketKey(t), suspectAt=this.#emptyBookSuspicion.get(key);
    // After an ambiguous empty book, only a new coherent exact stream pair
    // can corroborate reopening. A fresh local REST receipt is not proof.
    if(suspectAt!==undefined){
      if(this.#life.observedAtMs<=suspectAt||this.#book.observedAtMs<=suspectAt)return null;
      this.#emptyBookSuspicion.delete(key);
    }
    return {ready:true,source:'STREAM',meta:this.#life,book:this.#book,executionAuthority:'NONE'};
  }
  async observe(readRest,signal){
    const now=this.#clock(), t=this.#window(now), epoch=this.#epoch, bookRevision=this.#bookRevision;
    if(signal?.aborted)return deny('ABORTED');
    if(!t)return deny('NO_ACTIVE_WINDOW');
    const key=marketKey(t);
    if(this.#confirmedFinality.has(key))return deny('MARKET_FINALIZED');
    if(this.#terminalBook)return deny('TERMINAL_BOOK');
    if(this.#statusConflict)return deny('LIFECYCLE_CONFLICT');
    // A current completed group may supersede the first group while waiting
    // for the socket deadline. Never supersede the original status timestamp.
    if(this.#corroborated&&!this.#life&&!this.#emptyBookSuspicion.has(key)&&
       active(this.#corroborated,t,now)&&complete(this.#book,t,now)){
      return {ready:true,source:'REST_STATUS_STREAM_BOOK',meta:this.#corroborated,
        book:this.#book,executionAuthority:'NONE'};
    }
    const stream=this.#fromStream(t,now);
    if(stream)return stream;
    if(this.#emptyBookSuspicion.has(key))return deny('BOOK_RECOVERY_UNCONFIRMED');
    if(now<this.#blockedUntil)return deny('REST_COOLDOWN');
    if(this.#request)return deny('REST_IN_FLIGHT');
    if(this.#life?.status==='inactive'||this.#life?.status==='closed'||this.#life?.result!=null)return deny('LIFECYCLE_CONFLICT');
    const controller=new AbortController();
    this.#request={controller};
    const signals=signal?[controller.signal,signal]:[controller.signal];
    const cancel=AbortSignal.any([...signals,AbortSignal.timeout(750)]);
    let onAbort,finished=false;
    const release=()=>{finished=true;if(this.#request?.controller===controller)this.#request=undefined};
    try {
      const read=Promise.resolve().then(()=>cancel.aborted?null:readRest(t,cancel));
      // A transport that ignores cancellation must not permit a second GET.
      read.then(release,release);
      const result=await Promise.race([read,new Promise(resolve=>{
        onAbort=()=>resolve(null);
        cancel.addEventListener('abort',onAbort,{once:true});
        if(cancel.aborted)onAbort();
      })]);
      const checked=this.#clock();
      if(epoch!==this.#epoch||this.#window(checked)!==t||signal?.aborted)return deny('WINDOW_CHANGED_OR_ABORTED');
      if(this.#confirmedFinality.has(key))return deny('MARKET_FINALIZED');
      if(this.#terminalBook)return deny('TERMINAL_BOOK');
      if(result?.retryAfterMs>0&&integer(result.retryAfterMs))
        this.#blockedUntil=Math.max(this.#blockedUntil,Math.min(Number.MAX_SAFE_INTEGER,checked+result.retryAfterMs));
      // Test-only observation: a missing read can fall back to the stream, but
      // a fresh contradictory status for this exact market cannot.
      const status=result?.meta;
      if(!cancel.aborted&&matches(status,t)&&status.exchangeIndex===t.exchangeIndex&&
         timeOK(status.observedAtMs,checked,5000)&&status.observedAtMs>=now&&
         (['inactive','closed','settled','determined','finalized'].includes(status.status)||
          status.result!=null||
          (this.#life&&active(status,t,checked)&&status.strike!==this.#life.strike))){
        this.#statusConflict=true;
        if(['settled','finalized'].includes(status.status)||(status.status==='determined'&&['yes','no'].includes(status.result)))
          this.#confirmedFinality.add(key);
        return deny('LIFECYCLE_CONFLICT');
      }
      const recovered=this.#fromStream(t,checked);
      if(recovered)return recovered;
      // A new authoritative book reset or loss of depth invalidates any REST
      // pair already in flight, even if transport stamps a late local receipt.
      if(bookRevision!==this.#bookRevision)return deny('BOOK_CHANGED_DURING_REST');
      if(this.#life?.status==='inactive'||this.#life?.status==='closed'||this.#life?.result!=null)return deny('LIFECYCLE_CONFLICT');
      // Research-only fallback for a failed REST book read. Require a fresh exact
      // market-status result and genuinely complete stream depth in the same epoch.
      if(!cancel.aborted&&result?.bookUnavailable===true&&result.book==null&&
         active(result.meta,t,checked)&&result.meta.observedAtMs>=now&&complete(this.#book,t,checked)&&
         (!this.#life||this.#life.strike===result.meta.strike)){
        if(!this.#life&&authenticatedMarketStatus(result.meta,t))this.#corroborated=result.meta;
        return {ready:true,source:'REST_STATUS_STREAM_BOOK',meta:result.meta===this.#corroborated?result.meta:Object.freeze({...result.meta}),
          book:this.#book,executionAuthority:'NONE'};
      }
      if(cancel.aborted||!result||!active(result.meta,t,checked)||!complete(result.book,t,checked)||
         result.meta.observedAtMs<now||result.book.observedAtMs<now){
        this.#blockedUntil=Math.max(this.#blockedUntil,checked+1000);
        return deny('FRESH_REST_PAIR_UNAVAILABLE');
      }
      return {ready:true,source:'REST',meta:Object.freeze({...result.meta}),book:Object.freeze({...result.book}),executionAuthority:'NONE'};
    }catch{
      if(epoch===this.#epoch&&!signal?.aborted)this.#blockedUntil=Math.max(this.#blockedUntil,this.#clock()+1000);
      return deny('REST_READ_FAILED');
    }finally{
      if(onAbort)cancel.removeEventListener('abort',onAbort);
      if(finished)release();
    }
  }
}
