// A single read-only, exact-market corroboration of a signed socket.
// Never take a quote or an order capability from the cached market endpoint.
import {setTimeout as wait} from 'node:timers/promises';
const host='https://api.elections.kalshi.com';
const issued=new WeakMap();
const utc=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(s)?Date.parse(s):NaN;
const deny=()=>{throw Error('reader_market_status_unproven')};
export const authenticatedMarketStatus=(m,target)=>issued.has(m)&&(!target||issued.get(m)===target);
export async function readMarketStatus({target:t,clock,signal,fetchExact,signExact,maxBytes,retire}){
  const start=clock();
  if(signal.aborted||!/^KXBTC15M-[A-Z0-9]+-[0-9]{2}$/.test(t.ticker)||
     !Number.isSafeInteger(start)||start<t.openMs||start>=t.closeMs)return deny();
  const url=host+'/trade-api/v2/markets/'+t.ticker;
  // Do not round up an ambiguous Date. Wait inside the existing 750 ms
  // continuity budget before sending one GET. There is no second attempt.
  const until=(1000-start%1000)%1000;
  if(until>250)return deny();
  if(until)await wait(until+1,undefined,{signal});
  signal.throwIfAborted();
  if(clock()>=t.closeMs||clock()<start)return deny();
  const headers=await signExact();
  signal.throwIfAborted();
  const res=await fetchExact(url,{method:'GET',headers,redirect:'error',cache:'no-store',signal});
  const rejectBody=()=>{void res.body?.cancel().catch(()=>{});return deny()};
  if(res.status!==200||res.redirected||res.url!==url)return rejectBody();
  const date=res.headers.get('date'),served=Date.parse(date),age=res.headers.get('age');
  const size=res.headers.get('content-length');
  // Date is second-resolution. Never round up to receipt time, including when
  // the origin cannot prove that this status was served after the probe began.
  if(!Number.isSafeInteger(served)||new Date(served).toUTCString()!==date||
     served<t.openMs||served>clock()||clock()-served>5000||(age!==null&&age!=='0')||
     (size!==null&&(!/^\d+$/.test(size)||Number(size)>maxBytes)))return rejectBody();
  const reader=res.body?.getReader();
  if(!reader)return deny();
  let bytes=0;
  const chunks=[];
  try {
    for(;;){
      signal.throwIfAborted();
      const part=await reader.read();
      if(part.done)break;
      bytes+=part.value.length;
      if(bytes>maxBytes)return deny();
      chunks.push(part.value);
    }
  }finally{void reader.cancel().catch(()=>{})}
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))?.market;
  signal.throwIfAborted();
  const end=clock();
  if(m?.ticker===t.ticker&&m.exchange_index===t.exchangeIndex&&
     (['inactive','closed','determined','settled','finalized','disputed','amended'].includes(m.status)||
       m.is_deactivated===true||['yes','no','scalar'].includes(m.result)))retire();
  if(served<start||!Number.isSafeInteger(end)||end<served||end-start>750||end>=t.closeMs||
     m?.ticker!==t.ticker||m.event_ticker!==t.ticker.replace(/-\d\d$/,'')||
     (m.series_ticker!==undefined&&m.series_ticker!=='KXBTC15M')||
     m.exchange_index!==t.exchangeIndex||m.market_type!=='binary'||
     utc(m.open_time)!==t.openMs||utc(m.close_time)!==t.closeMs||
     m.status!=='active'||(m.is_deactivated!==undefined&&m.is_deactivated!==false)||
     m.result!==''||m.strike_type!=='greater_or_equal'||
     !Number.isFinite(m.floor_strike)||m.floor_strike<=0||m.floor_strike!==t.strike||
     ['cap_strike','functional_strike','custom_strike','floorStrike','strike','target','threshold']
       .some(k=>m[k]!=null))return deny();
  const meta=Object.freeze({ticker:t.ticker,exchangeIndex:t.exchangeIndex,openMs:t.openMs,closeMs:t.closeMs,
    status:'active',result:null,strikeType:m.strike_type,strike:m.floor_strike,observedAtMs:served});
  issued.set(meta,t);
  return Object.freeze({bookUnavailable:true,meta});
}
