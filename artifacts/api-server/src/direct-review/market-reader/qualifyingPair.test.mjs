import {test} from 'node:test';
import {equal,rejects} from 'node:assert/strict';
import {kalshiFixedReader} from './fixedKalshiReader.mjs';
const t={ticker:'KXBTC15M-FIXTURE-00',exchangeIndex:0,openMs:10000,closeMs:910000,strike:25000,side:'YES',limitTicks:5200,contracts:27};
const op={origin:'wss://api.elections.kalshi.com',method:'GET',path:'/trade-api/ws/v2',ticker:t.ticker,exchangeIndex:t.exchangeIndex,
 channels:['market_lifecycle_v2','orderbook_delta'],headers:{'KALSHI-ACCESS-KEY':'fixture','KALSHI-ACCESS-TIMESTAMP':'fixture','KALSHI-ACCESS-SIGNATURE':'fixture'}};
for(const v of ['positive','ack-only','quiet-life','wrong-exchange','wrong-strike','stale','gap','insufficient','same-clock','terminal','empty-reset','life-interleaves','book-interleaves','unacked-lifecycle','startup-limit']){
 test(v,async()=>{
   const l=new Map(),at=11000;
   const read=kalshiFixedReader({clock:()=>at,timeoutMs:20,resolveExactTarget:()=>t,socketFactory:()=>{
     queueMicrotask(()=>{
       const ev=(f)=>l.get('message')({data:JSON.stringify(f)});
       const emit=(type,sid,seq,msg,sending_ts_ms=at)=>ev({type,sid,seq,msg,sending_ts_ms});
       const ackLife=()=>ev({type:'subscribed',id:1,msg:{channel:'market_lifecycle_v2',sid:2}});
       const ackBook=()=>ev({type:'subscribed',id:2,msg:{channel:'orderbook_delta',sid:3}});
       const life=(seq=1)=>emit('market_lifecycle_v2',2,seq,{market_ticker:t.ticker,exchange_index:v==='wrong-exchange'?2:0,open_ts:10,close_ts:910,event_type:'activated',
         floor_strike:v==='wrong-strike'?25001:25000,strike_type:'greater_or_equal'},v==='stale'?5000:at);
       const book=()=>emit('orderbook_snapshot',3,10,{market_ticker:t.ticker,clock:1,yes_dollars_fp:[['0.4700','30.00']],
         no_dollars_fp:[['0.4800',v==='insufficient'?'25.00':'30.00']]},10990);
       l.get('open')();
       if(v==='unacked-lifecycle'){life();return}
       if(v==='startup-limit'){ackLife();for(let i=1;i<=17;i++)life(i);ackBook();return}
       if(v==='life-interleaves'){ackLife();life();ackBook();book()}
       else if(v==='book-interleaves'){ackBook();book();ackLife();life()}
       else{ackLife();ackBook();if(v==='ack-only')return;if(v!=='quiet-life')life();book()}
       emit('orderbook_delta',3,v==='gap'?12:11,{market_ticker:t.ticker,clock:v==='same-clock'?1:2,ts_ms:10995,side:'no',price_dollars:'0.4800',delta_fp:'1.00'});
       if(v==='terminal')emit('market_lifecycle_v2',2,2,{market_ticker:t.ticker,exchange_index:0,event_type:'settled'});
       if(v==='empty-reset')emit('orderbook_snapshot',3,12,{market_ticker:t.ticker,clock:3,yes_dollars_fp:[],no_dollars_fp:[]});
     });
     return {addEventListener:(n,h)=>l.set(n,h),send:()=>{},close:()=>{}};
   }});
   if(['wrong-exchange','stale','gap','same-clock','unacked-lifecycle','startup-limit'].includes(v))await rejects(read.pairedFeed(op),/refused|startup_frame_limit|unbound/);
   else{
     const got=await read.pairedFeed(op);
     equal(got.bothAcks,true);equal(got.observationQualified,['positive','life-interleaves','book-interleaves'].includes(v));
   }
 });
}
