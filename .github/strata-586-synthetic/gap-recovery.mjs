import {strict as assert} from "node:assert";
import {kalshiFixedReader} from './source/artifacts/api-server/src/direct-review/market-reader/fixedKalshiReader.mjs';
const target={ticker:'KXBTC15M-FIXTURE-00',exchangeIndex:0,openMs:10000,closeMs:910000,strike:25000,side:'YES',limitTicks:5200,contracts:27};
const input={origin:'wss://api.elections.kalshi.com',method:'GET',path:'/trade-api/ws/v2',ticker:target.ticker,
 exchangeIndex:0,channels:['market_lifecycle_v2','orderbook_delta'],headers:{'KALSHI-ACCESS-KEY':'fixture','KALSHI-ACCESS-TIMESTAMP':'fixture','KALSHI-ACCESS-SIGNATURE':'fixture'}};
let current=0,closed=0,subscriptions=0,late,now=11000;
const reader=kalshiFixedReader({clock:()=>now,timeoutMs:35,resolveExactTarget:()=>target,socketFactory:()=>{
 const n=++current,handlers=new Map(),lifeSid=100*n+1,bookSid=100*n+2;
 const ev=f=>handlers.get('message')({data:JSON.stringify(f)});
 const send=(type,sid,seq,data,stamp)=>ev({type,sid,seq,msg:{market_ticker:target.ticker,...data},sending_ts_ms:stamp});
 const book=()=>send('orderbook_snapshot',bookSid,10,{clock:1,yes_dollars_fp:[['0.4700','30.00']],no_dollars_fp:[['0.4800','30.00']]},now-10);
 const delta=(seq)=>send('orderbook_delta',bookSid,seq,{clock:2,ts_ms:now-5,side:'no',price_dollars:'0.4800',delta_fp:'1.00'},now);
 queueMicrotask(()=>{
  handlers.get('open')();
  ev({type:'subscribed',id:1,msg:{channel:'market_lifecycle_v2',sid:lifeSid}});
  ev({type:'subscribed',id:2,msg:{channel:'orderbook_delta',sid:bookSid}});
  if(n===2){late();return}
  send('market_lifecycle_v2',lifeSid,1,{exchange_index:0,open_ts:10,close_ts:910,event_type:'activated',floor_strike:25000,strike_type:'greater_or_equal'},now);
  book();if(n===1){late=()=>delta(11);delta(12)}else delta(11);
 });
 return {addEventListener:(name,fn)=>handlers.set(name,fn),send:data=>{assert.equal(JSON.parse(data).cmd,'subscribe');subscriptions++},close:()=>{closed++}};
}});
await assert.rejects(reader.pairedFeed(input),/refused|sequence/);
now+=80;
const stale=await reader.pairedFeed(input);
assert.equal(stale.bothAcks,true);assert.equal(stale.observationQualified,false);
now+=80;
const recovered=await reader.pairedFeed(input);
for(const k of ['bothAcks','observedRelevantLifecycle','observedBookSnapshot','observedContiguousDelta','observationQualified'])assert.equal(recovered[k],true,k);
assert.equal(recovered.observedDeactivation,false);assert.equal(current,3);assert.equal(closed,3);assert.equal(subscriptions,6);
console.log('one reader, three synthetic subscriptions: gap refused; late frame from closed socket plus ACKs unqualified; fresh paired lifecycle and completed depth qualified; 3/3 sockets closed.');
