import {test} from 'node:test';
import {equal,rejects} from 'node:assert/strict';
import {kalshiFixedReader} from './fixedKalshiReader.mjs';

const target=Object.freeze({ticker:'KXBTC15M-FIXTURE-00',exchangeIndex:0,openMs:10000,closeMs:910000,
  strike:25000,side:'YES',limitTicks:5200,contracts:27});
const op={origin:'wss://api.elections.kalshi.com',method:'GET',path:'/trade-api/ws/v2',ticker:target.ticker,
  exchangeIndex:0,channels:['market_lifecycle_v2','orderbook_delta'],
  headers:{'KALSHI-ACCESS-KEY':'fixture','KALSHI-ACCESS-TIMESTAMP':'fixture','KALSHI-ACCESS-SIGNATURE':'fixture'}};
const changes={ticker:'KXBTC15M-OTHER-00',exchangeIndex:1,openMs:10001,closeMs:909999,
  strike:25001,side:'NO',limitTicks:5300,contracts:26};

function setup(){
  let now=11000,current=target,sockets=0;
  const controller=new AbortController();
  const reader=kalshiFixedReader({clock:()=>now,timeoutMs:20,resolveExactTarget:()=>current,
    httpsFetch:()=>{throw Error('no external access')},socketFactory:()=>{
      sockets++;
      const l=new Map();
      queueMicrotask(()=>{
        const send=f=>l.get('message')({data:JSON.stringify(f)});
        l.get('open')();
        send({type:'subscribed',id:1,msg:{channel:'market_lifecycle_v2',sid:2}});
        send({type:'subscribed',id:2,msg:{channel:'orderbook_delta',sid:3}});
        const market_ticker=target.ticker;
        send({type:'market_lifecycle_v2',sid:2,seq:1,sending_ts_ms:11000,msg:{market_ticker,exchange_index:0,
          open_ts:10,close_ts:910,event_type:'activated',floor_strike:25000,strike_type:'greater_or_equal'}});
        send({type:'orderbook_snapshot',sid:3,seq:10,sending_ts_ms:10990,msg:{market_ticker,clock:1,
          yes_dollars_fp:[['0.4700','30.00']],no_dollars_fp:[['0.4800','30.00']]}});
        send({type:'orderbook_delta',sid:3,seq:11,sending_ts_ms:11000,msg:{market_ticker,clock:2,
          ts_ms:10995,side:'no',price_dollars:'0.4800',delta_fp:'1.00'}});
      });
      return {addEventListener:(n,h)=>l.set(n,h),send(){},close(){}};
    }});
  const grant={reference:'fixture',scope:target,withConnection:work=>work()};
  const verify=(work,deadline=performance.now()+1500)=>reader.verifyRecoveredPair(
    {openForVerifiedReader:work},grant,controller.signal,deadline);
  const observe=async()=>{
    const native=await reader.pairedFeed(op);
    equal(native.observationQualified,true);
    return {paired:native.bothAcks,observationsVerified:native.observationQualified};
  };
  return {verify,observe,sockets:()=>sockets,expire:at=>{now=at},replace:value=>{current=value},abort:()=>controller.abort()};
}
for(const [field,value] of Object.entries(changes)){
 test('recovery refuses final target change to '+field,async()=>{
   const f=setup();
   equal(await f.verify(async()=>{
     const result=await f.observe();
     f.replace(Object.freeze({...target,[field]:value}));
     return result;
   }),false);
   equal(f.sockets(),1);
 });
}
for(const [at,expected] of [[11000,true],[15990,true],[15991,false]]){
 test('completed group age '+(at-10990)+' ms',async()=>{
   const f=setup();
   equal(await f.verify(async()=>{const reply=await f.observe();f.expire(at);return reply}),expected);
   equal(f.sockets(),1);
 });
}
test('ordinary observation and parallel recovery cannot lend their group to a second request',async()=>{
  const f=setup();
  const prior=await f.observe();
  const [first,second]=await Promise.all([f.verify(f.observe),f.verify(()=>prior)]);
  equal(first,true);
  equal(second,false);
  equal(await f.verify(()=>prior),false);
  equal(f.sockets(),2);
});
test('no second socket or reuse after ambiguous observation',async()=>{
  const f=setup();
  equal(await f.verify(async()=>{
    const result=await f.observe();
    await rejects(f.observe(),/ambiguous_recovery/);
    return result;
  }),false);
  equal(f.sockets(),1);
});
test('expired deadline, missing host target or aborted recovery deny',async()=>{
  const f=setup();
  equal(await f.verify(f.observe,performance.now()-1),false);
  equal(f.sockets(),0);
  equal(await f.verify(async()=>{const r=await f.observe();f.replace(null);return r}),false);
  const g=setup();
  equal(await g.verify(async()=>{const r=await g.observe();g.abort();return r}),false);
});
