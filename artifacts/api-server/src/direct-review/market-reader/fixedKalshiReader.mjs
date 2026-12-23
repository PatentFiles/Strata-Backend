import { AsyncLocalStorage } from 'node:async_hooks';
import { readMarketStatus } from './marketStatus.mjs';
import { RawStreamObserver, rejectedBookGap } from './rawStreamObserver.mjs';
const HOST='api.elections.kalshi.com', HTTP='https://'+HOST, WSS='wss://'+HOST;
const INV='/trade-api/v2/api_keys', SOCKET='/trade-api/ws/v2';
const LIFE='market_lifecycle_v2', BOOK='orderbook_delta';
const H=['KALSHI-ACCESS-KEY','KALSHI-ACCESS-TIMESTAMP','KALSHI-ACCESS-SIGNATURE'];
const bookGaps=new WeakSet();
export const observedBookGap=reason=>bookGaps.has(reason);
const bad=why=>new Error('kalshi_reader_'+why);
function headers(o,origin,path){
 if(!o||o.method!=='GET'||o.origin!==origin||o.path!==path||!o.headers||
   Object.keys(o.headers).length!==3||!H.every(k=>typeof o.headers[k]==='string'&&o.headers[k].length>0)||o.signal?.aborted)throw bad('operation');
 return Object.freeze(Object.fromEntries(H.map(k=>[k,o.headers[k]])));
}
export function kalshiFixedReader({httpsFetch=fetch,socketFactory,clock=Date.now,timeoutMs=1000,maxBytes=65536,resolveExactTarget}={}) {
 if(typeof socketFactory!=='function'||typeof httpsFetch!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<20||timeoutMs>15000||!Number.isSafeInteger(maxBytes)||maxBytes<64||maxBytes>1048576)return null;
 // Market-wide finality and contradictory observations must outlive one
 // connection. Retire only at the trusted close of the exact instrument.
 const retired=new Map();
 // A private recovery request may observe exactly one native pair. Keep its
 // completed book in this reader only, never in a broker reply or on the wire.
 const recovery=new AsyncLocalStorage();
 return Object.freeze({
  async verifyRecoveredPair(broker,grant,signal,until){
    if(recovery.getStore()||typeof resolveExactTarget!=='function'||signal.aborted||
       !Number.isFinite(until)||performance.now()>=until)return false;
    const {ticker,exchangeIndex}=grant.scope;
    const slot={closed:false,seen:false,conflict:false,check:null};
    try{
      // The broker consumes the one-use admission and awaits grant.current()
      // again after the socket closes. Never spend another claim or start a
      // second provider operation for the final, synchronous depth check.
      const reply=await recovery.run(slot,()=>grant.withConnection(()=>
        broker.openForVerifiedReader(grant.reference,grant,ticker,signal)));
      slot.closed=true;
      if(reply?.paired!==true||reply.observationsVerified!==true||slot.conflict||
         !slot.check||signal.aborted||performance.now()>=until)return false;
      return slot.check(resolveExactTarget(ticker,exchangeIndex))===true&&
        !signal.aborted&&performance.now()<until;
    }finally{
      slot.closed=true;
      slot.check=null;
    }
  },
  async keyInventory(op){
    const h=headers(op,HTTP,INV);
    const timer=AbortSignal.timeout(timeoutMs),signal=op.signal?AbortSignal.any([timer,op.signal]):timer;
    const res=await httpsFetch(HTTP+INV,{method:'GET',headers:h,signal,redirect:'error',cache:'no-store'});
    if(!res?.ok||res.redirected||res.url!==HTTP+INV)throw bad('redirect_or_status');
    const size=res.headers.get('content-length');
    if(size!==null&&(!/^\d+$/.test(size)||Number(size)>maxBytes))throw bad('inventory_size');
    const reader=res.body?.getReader();if(!reader)throw bad('inventory_body');
    let length=0;const chunks=[];
    try{
      for(;;){
        signal.throwIfAborted();const r=await reader.read();if(r.done)break;
        length+=r.value.length;if(length>maxBytes)throw bad('inventory_size');chunks.push(r.value);
      }
      const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      if(!Array.isArray(payload?.api_keys))throw bad('inventory_shape');
      return payload;
    }finally{void reader.cancel().catch(()=>{})}
  },
  async pairedFeed(op){
    const slot=recovery.getStore();
    if(slot){
      if(slot.closed||slot.seen){slot.conflict=true;throw bad('ambiguous_recovery')}
      slot.seen=true;
    }
    const h=headers(op,WSS,SOCKET);
    if(typeof op.ticker!=='string'||!/^KXBTC15M-[A-Z0-9]{5,90}-[0-9]{2}$/.test(op.ticker)||
       !Array.isArray(op.channels)||op.channels.length!==2||op.channels[0]!==LIFE||op.channels[1]!==BOOK)throw bad('channels');
    let target;
    if(typeof resolveExactTarget==='function'){
      // Trusted configuration, not a body field. A promise-based ambient lookup
      // is not allowed to extend the observation budget or resynthesize clocks.
      const t=resolveExactTarget(op.ticker,op.exchangeIndex);
      if(!t||t.ticker!==op.ticker||!Number.isSafeInteger(op.exchangeIndex)||op.exchangeIndex<0||
        t.exchangeIndex!==op.exchangeIndex||!Number.isSafeInteger(t.openMs)||
        t.closeMs-t.openMs!==900000||!Number.isFinite(t.strike)||t.strike<=0||
        !['YES','NO'].includes(t.side)||!Number.isSafeInteger(t.limitTicks)||t.limitTicks<1||
        t.limitTicks>=10000||!Number.isSafeInteger(t.contracts)||t.contracts<1)throw bad('trusted_target');
      target=Object.freeze({...t});
    }
    const canRead=!!target&&typeof op.signExactStatus==='function';
    const marketKey=target&&JSON.stringify([op.ticker,op.exchangeIndex]);
    for(const [k,close] of retired)if(close<=clock())retired.delete(k);
    if(target&&retired.has(marketKey))throw bad('market_retired');
    const socket=socketFactory(WSS+SOCKET,h);
    return await new Promise((resolve,reject)=>{
      let done=false,opened=false,ls=0,bs=0,seq=0,count=0,life=false,snapshot=false,delta=false,terminal=false;
      let observer,epoch,qualified=false;const startup=[];
      const stop=new AbortController();
      const combined=op.signal?AbortSignal.any([stop.signal,op.signal]):stop.signal;
      let started=false,verified=false;
      const retire=()=>retired.set(marketKey,target.closeMs);
      const invalidateEarly=frame=>{
        const m=frame.msg,relevant=m?.market_ticker===target.ticker||
          m?.event_ticker===target.ticker.replace(/-[0-9]{2}$/,'');
        if(relevant&&((frame.sid===ls&&frame.type===LIFE&&
           (['deactivated','determined','settled','closed'].includes(m.event_type)||
             m.is_deactivated===true||['yes','no','scalar'].includes(m.result)))||
           (frame.sid===ls&&frame.type==='event_finalized')||(frame.sid===bs&&frame.type==='orderbook_snapshot'&&
             Array.isArray(m.yes_dollars_fp)&&m.yes_dollars_fp.length===0&&
             Array.isArray(m.no_dollars_fp)&&m.no_dollars_fp.length===0)))retire();
      };
      const record=(frame,receivedAtMs)=>{
        const relevant=frame.msg?.market_ticker===target.ticker||
          frame.msg?.event_ticker===target.ticker.replace(/-[0-9]{2}$/,'');
        if(!observer.onFrame(epoch,frame,receivedAtMs,canRead)){
          // Only a strictly forward hole in our subscribed, previously
          // snapshotted stream is eligible. Preserve the original rejection.
          const gap=snapshot&&!retired.has(marketKey)&&!terminal&&rejectedBookGap(frame);
          finish('raw_observer_refused',gap);return false;
        }
        if(started&&relevant&&frame.sid===ls){finish('status_changed');return false}
        return true;
      };
      let scheduled;
      const corroborate=()=>{
        if(!canRead||started||done||!observer?.needsStatus(epoch)||retired.has(marketKey))return;
        // HTTP Date is only precise to a whole second. Start the single
        // bounded probe near the next boundary, inside the original socket
        // budget. If the socket expires first there is no status proof.
        const until=(1000-clock()%1000)%1000;
        if(scheduled===undefined&&until>250){
          scheduled=setTimeout(corroborate,until-249);
          return;
        }
        if(scheduled!==undefined&&until>250)return;
        clearTimeout(scheduled);
        started=true;
        // The existing continuity controller bounds this to 750 ms. The
        // original socket deadline remains the final cutoff, even if pending.
        void observer.observe((t,signal)=>readMarketStatus({target:t,signal,clock,
          signExact:op.signExactStatus,fetchExact:httpsFetch,maxBytes,retire}),combined)
          .then(r=>{verified=!done&&r.ready&&r.source==='REST_STATUS_STREAM_BOOK'&&r.meta.strike===target.strike;})
          .catch(()=>{verified=false});
      };
      const openPairedObserver=()=>{
        if(!target||!ls||!bs)return;
        observer=new RawStreamObserver(clock);epoch=observer.start(target,{lifecycleSid:ls,bookSid:bs});
        for(const queued of startup){if(!record(queued.frame,queued.receivedAtMs))return;}
        startup.length=0;corroborate();
      };
      const finish=(reason,gap=false)=>{
        if(done)return;done=true;clearTimeout(scheduled);stop.abort();clearTimeout(timer);op.signal?.removeEventListener('abort',cancel);
        try{socket.close(1000,'reader_finished')}catch{}
        if(reason){const e=bad(reason);if(gap)bookGaps.add(e);reject(e);return}
        resolve(Object.freeze({exactTicker:op.ticker,bothAcks:ls>0&&bs>0,observedRelevantLifecycle:life,
          observedBookSnapshot:snapshot,observedContiguousDelta:delta,observedDeactivation:terminal,observationQualified:qualified}));
      };
      const extend=async()=>{
        if(!observer||done||op.signal?.aborted||retired.has(marketKey)||(started&&!verified)){finish(null);return;}
        const proof=await observer.observe(()=>null,op.signal);
        if(done)return;
        const readDepth=()=>observer.readCompletedDepth(proof,{ticker:target.ticker,side:target.side,
          limitTicks:target.limitTicks,contracts:target.contracts,nowMs:clock()});
        const depth=readDepth();
        const sourceOk=started?verified&&proof.source==='REST_STATUS_STREAM_BOOK':proof.source==='STREAM';
        qualified=!combined.aborted&&!retired.has(marketKey)&&sourceOk&&proof.ready===true&&proof.meta?.strike===target.strike&&
          !terminal&&depth?.enough===true&&depth.executionAuthority==='NONE';
        if(qualified&&slot&&!slot.closed){
          slot.check=current=>{
            if(!current||!Object.isFrozen(current)||!Object.isFrozen(proof)||
               proof.executionAuthority!=='NONE'||retired.has(marketKey)||
               !['ticker','exchangeIndex','openMs','closeMs','strike','side','limitTicks','contracts']
                .every(k=>current[k]===target[k]))return false;
            // Re-read the original observer-owned group at the current clock.
            // A ready boolean cannot substitute for this exact report.
            const latest=readDepth();
            return latest?.enough===true&&latest.executionAuthority==='NONE'&&
              latest.sourceAtMs===depth.sourceAtMs&&latest.bookSequence===depth.bookSequence;
          };
        }
        finish(null);
      };
      const cancel=()=>finish('cancelled'), timer=setTimeout(()=>{void extend().catch(()=>finish('observer_failure'));},timeoutMs);
      op.signal?.addEventListener('abort',cancel,{once:true});if(op.signal?.aborted){cancel();return}
      socket.addEventListener('error',()=>finish('socket_error'));
      socket.addEventListener('close',()=>finish('socket_closed'));
      socket.addEventListener('open',()=>{
        if(done||opened){finish('duplicate_open');return}
        opened=true;
        try{
          socket.send(JSON.stringify({id:1,cmd:'subscribe',params:{channels:[LIFE]}}));
          socket.send(JSON.stringify({id:2,cmd:'subscribe',params:{channels:[BOOK],market_ticker:op.ticker}}));
        }catch{finish('subscribe')}
      });
      socket.addEventListener('message',e=>{
        if(done)return;
        if(!opened||++count>2048||typeof e.data!=='string'||Buffer.byteLength(e.data)>maxBytes){finish('frame_size');return}
        let f;try{f=JSON.parse(e.data)}catch{finish('frame_parse');return}
        if(!f||f.type==='error'){finish('provider_error');return}
        if(f.type==='subscribed'){
          const {sid,channel}=f.msg??{};
          if(!Number.isSafeInteger(sid)||sid<=0||sid===ls||sid===bs){finish('ack_sid');return}
          if(f.id===1&&channel===LIFE&&!ls){ls=sid;openPairedObserver();return}
          if(f.id===2&&channel===BOOK&&!bs){bs=sid;openPairedObserver();return}
          finish('ack_mismatch');return;
        }
        if(target){
          if(!Number.isSafeInteger(f.sid)||f.sid<=0||(f.sid!==ls&&f.sid!==bs)){finish('unbound_market_frame');return}
          // A terminal frame can arrive before the other channel ACKs.
          // Preserve that refusal even if this socket closes immediately.
          invalidateEarly(f);
          const receivedAtMs=clock();
          if(!observer){
            if(startup.length>=16){finish('startup_frame_limit');return}
            startup.push({frame:f,receivedAtMs});
          }else if(!record(f,receivedAtMs))return;
          else corroborate();
        }
        if(ls&&f.sid===ls&&f.type===LIFE&&f.msg?.market_ticker===op.ticker){
          const stamp=f.sending_ts_ms,now=clock();
          if(!Number.isSafeInteger(stamp)||stamp>now||now-stamp>5000){finish('life_time');return}
          const e=f.msg.event_type;
          if(['deactivated','determined','settled','closed'].includes(e)){terminal=true;finish(null);return}
          life=life||['created','activated','metadata_updated'].includes(e);
        }
        if(bs&&f.sid===bs&&['orderbook_snapshot','orderbook_delta'].includes(f.type)){
          if(f.msg?.market_ticker!==op.ticker||!Number.isSafeInteger(f.seq)||f.seq<=0){finish('book_scope');return}
          if(f.type==='orderbook_snapshot'){
            snapshot=[f.msg.yes_dollars_fp,f.msg.no_dollars_fp].some(side=>Array.isArray(side)&&side.length>0);
            seq=f.seq;delta=false;
          }else if(!seq||f.seq!==seq+1){finish('book_sequence');return}
          else{seq=f.seq;delta=snapshot;}
        }
        if(!target&&ls&&bs&&life&&snapshot&&delta)finish(null);
      });
    });
  },
 });
}
