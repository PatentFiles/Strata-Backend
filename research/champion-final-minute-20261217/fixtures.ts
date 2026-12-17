import {createHash} from 'node:crypto';
import {canonical} from '../../artifacts/api-server/src/lib/strategies/matchedReplay/schema';
import {parsePlan,digest,type Event,type Plan} from './contract';
export const START=Math.floor(Date.UTC(2026,11,17,12)/900000)*900000,CLOSE=START+900000,TICKER='KXBTC15M-SYNTHETIC-00';
export const plan=(changes:Partial<Plan>={})=>parsePlan({version:'CHAMPION_FINAL_MINUTE_V1',id:'SYNTHETIC_ONLY',datasetKind:'SYNTHETIC',baseCommit:'a'.repeat(40),championParameterHash:'314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',registeredAtMs:START-60000,captureStartMs:START,captureEndMs:CLOSE,settlementGraceMs:60000,stakeMicros:'15000000',initialCashMicros:'100000000',latencyMs:[0,250,1000],liquidityHaircutPpm:500000,decisionCadenceMs:1000,finalWindowMs:30000,finalMaxPriceTick:5300,feeModes:['REVIEWED','DURABLE'],...changes});
export function fee(at:number,mode='REVIEWED',changes:Record<string,unknown>={}){
 const f={market:TICKER,mode,receiptId:'fixture-'+mode,publicationDigest:'b'.repeat(64),apiEvidenceDigest:'c'.repeat(64),observedAtMs:at,marketVerifiedAtMs:at,validFromMs:START-10000,validUntilMs:CLOSE+60000,entryRatePpm:70000,exitRatePpm:70000,entryMultiplierPpm:1000000,exitMultiplierPpm:1000000,settlementFeeMicrosPerHundredth:'0',rounding:'CONSERVATIVE_CENTICONTRACT_CASH',provenance:'SYNTHETIC',...changes};return {...f,termsDigest:digest(f)};
}
export function ref(channel:'cfbenchmarks_value'|'cfbenchmarks_value_5hz',provider:number,price:number,seq:number,average?:{sum:number;count:number}){
 const fast=channel.endsWith('5hz');return {connection:'1',channel,frame:{type:channel,sid:fast?2:1,seq,sending_ts_ms:provider+2,msg:{index_id:'BRTI',received_at:provider+1,
 data:JSON.stringify({id:'BRTI',type:'value',time:provider,value:price.toFixed(8)}),...(fast?{source_ts_ms:provider,value_usd:price.toFixed(8)}:{}),
 ...(average?{last_60s_windowed_average_15min:{value:(average.sum/average.count).toFixed(8),window_size:average.count,window_start_ts_ms:CLOSE-60000,window_end_ts_exclusive:provider}}:{})}}};
}
export function book(provider:number,seq:number,quantity='100.00',yes='0.4900',no='0.5000'){
 return {connection:'1',frame:{type:'orderbook_snapshot',sid:3,seq,sending_ts_ms:provider+2,msg:{market_ticker:TICKER,clock:seq,yes_dollars_fp:[[yes,quantity]],no_dollars_fp:[[no,quantity]]}}};
}
export function market(at:number,final=false,changes:Record<string,unknown>={}){return {source:'KALSHI_EXACT_MARKET',market:{ticker:TICKER,market_type:'binary',open_time:new Date(START).toISOString(),close_time:new Date(CLOSE).toISOString(),floor_strike:50000,strike_type:'greater',status:final?'finalized':'active',result:final?'yes':null,...(final?{settlement_ts:new Date(CLOSE+1000).toISOString()}:{}),...changes}};}
export function capture(options:{p?:Plan;price?:(at:number)=>number;alter?:(e:Event)=>Event|null;result?:'yes'|'no';quantity?:string;bookEveryTick?:boolean;bookPrice?:(at:number)=>{yes:string;no:string}}={}){
 const p=options.p??plan(),events:Event[]=[];let seq=0,slow=0,fast=0,books=0,sum=0,count=0;
 const emit=(kind:Event['kind'],at:number,payload:Record<string,unknown>)=>{const e:Event={schemaVersion:1,seq:++seq,kind,availableAtMs:at,receivedAtMs:at,monotonicNs:String(BigInt(at-(START-10000))*1000000n),payload};const changed=options.alter?options.alter(e):e;if(changed)events.push(changed);};
 emit('START',START-9000,{experimentDigest:digest(p),sourceCommit:p.baseCommit,datasetKind:p.datasetKind,referenceSource:'KALSHI_DUAL_BRTI_WS',ordersEnabled:false});
 const price=options.price??(at=>{const remaining=CLOSE-at;return remaining<=27000&&remaining>26000?49999:remaining<=26000&&remaining>21000?50001:remaining<=21000&&remaining>20000?49990:remaining<=20000?50010:50002;});
 for(let t=START-2000;t<=CLOSE;t+=200){
  if(t%1000===0){emit('MARKET',t+5,market(t));for(const mode of p.feeModes)emit('FEE',t+5,fee(t+5,mode));if(!options.bookEveryTick){const prices=options.bookPrice?.(t);emit('WS',t+5,book(t,++books,options.quantity,prices?.yes,prices?.no));}
   if(t>CLOSE-60000&&t<=CLOSE){sum+=price(t);count++;}
   emit('REFERENCE',t+5,ref('cfbenchmarks_value',t,price(t),++slow,count?{sum,count}:undefined));
  }
  if(options.bookEveryTick){const prices=options.bookPrice?.(t);emit('WS',t+5,book(t,++books,options.quantity,prices?.yes,prices?.no));}
  emit('REFERENCE',t+5,ref('cfbenchmarks_value_5hz',t,price(t),++fast));
 }
 emit('MARKET',CLOSE+2000,market(CLOSE+2000,true,options.result?{result:options.result}:{}));
 // Resequence only this deliberate synthetic generator. Replay never resequences
 // empirical inputs and integrity tests explicitly corrupt the returned events.
 for(let i=0;i<events.length;i++)events[i]!.seq=i+1;
 const lines=events.map(e=>canonical(e)+'\n').join(''),hash=createHash('sha256').update(lines).digest('hex');
 events.push({schemaVersion:1,seq:events.length+1,kind:'END',availableAtMs:CLOSE+3000,receivedAtMs:CLOSE+3000,monotonicNs:String(BigInt(CLOSE+3000-(START-10000))*1000000n),payload:{eventCount:events.length,captureSha256:hash,complete:true,ordersEnabled:false}});
 return {p,events,text:events.map(e=>canonical(e)+'\n').join('')};
}
