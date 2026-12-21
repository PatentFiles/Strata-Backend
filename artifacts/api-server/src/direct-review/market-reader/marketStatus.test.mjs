import {test} from 'node:test';
import {equal,deepEqual,rejects} from 'node:assert/strict';
import {kalshiFixedReader} from './fixedKalshiReader.mjs';

const T=1_800_000_000_000;
const t={ticker:'KXBTC15M-FIXTURE-00',exchangeIndex:2,openMs:T,closeMs:T+900000,
  strike:25000,side:'YES',limitTicks:5200,contracts:27};
const op={origin:'wss://api.elections.kalshi.com',method:'GET',path:'/trade-api/ws/v2',ticker:t.ticker,exchangeIndex:t.exchangeIndex,
  channels:['market_lifecycle_v2','orderbook_delta'],
  headers:{'KALSHI-ACCESS-KEY':'fixture','KALSHI-ACCESS-TIMESTAMP':'fixture','KALSHI-ACCESS-SIGNATURE':'fixture'}};
const market={ticker:t.ticker,event_ticker:'KXBTC15M-FIXTURE',exchange_index:2,
  open_time:new Date(T).toISOString(),close_time:new Date(T+900000).toISOString(),
  market_type:'binary',status:'active',result:'',floor_strike:25000,strike_type:'greater_or_equal',
  updated_time:new Date(T-120000).toISOString()}; // Last edit is not a fresh observation.
function fixture(v){
  let now=T+300000,signs=0,gets=0,opens=0,interrupt,resolveLate;
  const tokens={};
  const read=kalshiFixedReader({clock:()=>now,timeoutMs:45,resolveExactTarget:()=>t,
    socketFactory:()=>{
      opens++;
      const l=new Map();
      if(v==='rollover')now=T-100;
      queueMicrotask(()=>{
        const ev=f=>l.get('message')({data:JSON.stringify(f)});
        const emit=(type,sid,seq,msg)=>ev({type,sid,seq,msg,sending_ts_ms:now});
        const life=(event_type,extra={})=>emit('market_lifecycle_v2',71,5,{market_ticker:t.ticker,event_type,...extra});
        const book=(seq=10,clock=1,levels=true)=>emit('orderbook_snapshot',72,seq,{market_ticker:t.ticker,clock,
          yes_dollars_fp:levels?[['0.4700','30.00']]:[],no_dollars_fp:levels?[['0.4800',v==='thin'?'26.00':'30.00']]:[]});
        const delta=(seq,clock,size='1.00')=>emit('orderbook_delta',72,seq,{market_ticker:t.ticker,clock,ts_ms:now,
          side:'no',price_dollars:'0.4800',delta_fp:size});
        l.get('open')();
        if(v==='early-empty'){
          ev({id:2,type:'subscribed',msg:{channel:'orderbook_delta',sid:72}});
          book(10,1,false);l.get('close')();return;
        }
        ev({id:1,type:'subscribed',msg:{channel:'market_lifecycle_v2',sid:71}});
        if(v==='early-settled'){life('settled');return}
        if(v==='early-final'){
          emit('event_finalized',71,2,{event_ticker:market.event_ticker,finalized_ts:now/1000});
          l.get('close')();return;
        }
        ev({id:2,type:'subscribed',msg:{channel:'orderbook_delta',sid:72}});
        if(v==='ack-only')return;
        if(v==='rollover')now=T+992; // Normal opening is implicit.
        if(v==='preopen')now=T-1000;
        if(v==='sparse')life('activated');
        if(v==='wrong-sparse')life('activated',{exchange_index:1});
        if(v==='metadata-conflict')life('metadata_updated',{strike_type:'greater_or_equal',floor_strike:1});
        if(v==='inactive-first')life('deactivated');
        if(v==='unrelated')emit('market_lifecycle_v2',71,1,{market_ticker:'other',event_type:'activated'});
        if(v==='subsecond'||v==='ambiguous-terminal')now+=994;
        if(v==='paused')life('activated',{is_deactivated:true});
        if(v==='result')life('activated',{open_ts:T/1000,close_ts:T/1000+900,exchange_index:2,
          result:'yes',strike_type:'greater_or_equal',floor_strike:25000});
        book();
        if(v==='snapshot-only')return;
        delta(v==='gap'?12:11,2);
        interrupt=()=>{
          if(v==='settled-race')life('settled');
          if(v==='metadata-race')life('metadata_updated',{strike_type:'greater_or_equal',floor_strike:1});
          if(v==='empty-race')book(12,3,false);
          if(v==='reset-race')book(12,3);
          if(v==='depleted')delta(12,3,'-7.00');
          if(v==='changed-depth')delta(12,3);
          if(v==='late-gap')delta(13,3);
          if(v==='disconnected')l.get('close')();
        };
      });
      return {addEventListener:(n,h)=>l.set(n,h),send:()=>{},close:()=>{}};
    },
    httpsFetch:async(url,options)=>{
      gets++;
      equal(url,'https://api.elections.kalshi.com/trade-api/v2/markets/'+t.ticker);
      deepEqual([options.method,options.redirect,options.cache,options.headers===tokens],['GET','error','no-store',true]);
      if(v==='late')await new Promise(ok=>{resolveLate=ok});
      const m={...market};
      if(v==='foreign')m.ticker+='1';
      if(v==='other-event')m.event_ticker+='1';
      if(v==='wrong-shard')m.exchange_index=1;
      if(v==='wrong-time')m.close_time=m.open_time;
      if(v==='wrong-strike')m.floor_strike+=1;
      if(v==='wrong-type')m.strike_type='greater';
      if(v==='no-floor')delete m.floor_strike;
      if(v==='two-strikes')m.cap_strike=25500;
      if(v==='rest-paused')m.is_deactivated=true;
      if(v==='terminal-rest'||v==='ambiguous-terminal')m.status='settled';
      if(v==='has-result')m.result='yes';
      if(v==='slow')now+=751;
      if(v==='rollover')now=T+1000; // A fresh provider second falls within both deadlines.
      const date=new Date(now+(v==='future'?1000:v==='stale'?-6000:0)).toUTCString();
      const headers=new Headers({date,age:v==='cached'?'1':'0'});
      if(v==='missing-date')headers.delete('date');
      const body=new Response(JSON.stringify({market:m})).body;
      if(v==='oversize')headers.set('content-length','1048577');
      interrupt();
      if(v==='age-over')setTimeout(()=>{now+=5001},2);
      return {url:v==='wrong-url'?url+'x':url,status:200,redirected:v==='redirect',body,headers};
    }});
  const run=()=>read.pairedFeed({...op,signExactStatus:async()=>{signs++;return tokens}});
  return {run,stats:()=>[opens,signs,gets],resolve:()=>resolveLate?.()};
}
for(const v of ['midmarket','rollover','sparse','unrelated','changed-depth','ack-only','preopen','snapshot-only',
 'early-final','early-empty','early-settled','paused','result','ambiguous-terminal','thin','wrong-sparse','metadata-conflict','inactive-first','gap','foreign','other-event','wrong-shard','wrong-time',
 'wrong-strike','wrong-type','no-floor','two-strikes','has-result','stale','missing-date','cached','future','subsecond',
 'redirect','wrong-url','oversize','slow','age-over','reset-race','depleted','disconnected','terminal-rest','rest-paused',
 'settled-race','metadata-race','empty-race','late-gap','late']){
  test('scoped status and exact depth / '+v,async()=>{
    const f=fixture(v);
    let result;
    try{result=await f.run()}catch(error){
      if(!['early-final','early-empty','paused','result','gap','wrong-sparse','metadata-conflict','late-gap','disconnected','metadata-race','settled-race'].includes(v)||
         !/^kalshi_reader_(raw_observer_refused|book_sequence|socket_closed|status_changed)$/.test(error.message))throw error;
    }
    const positive=['midmarket','rollover','sparse','unrelated','changed-depth'].includes(v);
    equal(result?.observationQualified===true,positive);
    if(v==='ack-only')equal(result?.bothAcks,true);
    if(positive){
      equal(result.bothAcks,true);
      equal(result.observedRelevantLifecycle,v==='sparse');
      equal(result.observedContiguousDelta,true);
    }
    if(['early-final','early-empty','early-settled','paused','result','ambiguous-terminal','settled-race','empty-race','inactive-first','terminal-rest','rest-paused'].includes(v))
      await rejects(f.run(),/market_retired/);
    f.resolve();
    const expected=['early-final','early-empty','early-settled','paused','result','ack-only','snapshot-only','gap','wrong-sparse','metadata-conflict','inactive-first','preopen'].includes(v)?0:1;
    deepEqual(f.stats(),[1,expected,expected]);
  });
}
