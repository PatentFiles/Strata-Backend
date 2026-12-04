import {V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
import {digest,parseExperiment,type CaptureEvent,type EventKind,type FeeMode,type JsonObject} from './schema';
export const OPEN=Date.parse('2026-12-03T00:00:00Z');
export const MARKET='KXBTC15M-MATCHED-FIXTURE';
export const experiment=(patch:JsonObject={})=>parseExperiment({schemaVersion:1,id:'synthetic-orders-off-test',
 datasetKind:'SYNTHETIC',baseCommit:'a'.repeat(40),championParameterHash:V13_CHAMPION_PARAMETER_HASH,
 registeredAtMs:OPEN-2000,captureStartMs:OPEN,captureEndMs:OPEN+900_000,holdoutStartMs:OPEN,
 settlementGraceMs:10_000,stakeMicros:'5000000',initialCashMicros:'25000000',latencyMs:[0],
 liquidityHaircutPpm:1_000_000,primaryVariant:'RETAIN_ALL',minimumHoldoutMarkets:1,minimumHoldoutDays:1,...patch});
export function fee(at:number,mode:FeeMode='REVIEWED',patch:JsonObject={}){
 const base={market:MARKET,mode,receiptId:'synthetic-fee-receipt',publicationDigest:'b'.repeat(64),apiEvidenceDigest:'c'.repeat(64),
  observedAtMs:at,marketVerifiedAtMs:at,validFromMs:OPEN-5000,validUntilMs:OPEN+1_000_000,
  entryRatePpm:70_000,exitRatePpm:70_000,entryMultiplierPpm:1_000_000,exitMultiplierPpm:1_000_000,
  settlementFeeMicrosPerHundredth:'0',rounding:'CONSERVATIVE_CENTICONTRACT_CASH',provenance:'SYNTHETIC',...patch};
 return {...base,termsDigest:digest(base)};
}
export function snapshot(at:number,seq=1,patch:JsonObject={}){
 return {connection:'fixture-connection',frame:{type:'orderbook_snapshot',sid:1,seq,sending_ts_ms:at,
  msg:{market_ticker:MARKET,clock:seq,yes_dollars_fp:[['0.4800','100.00']],no_dollars_fp:[['0.4800','100.00']],...patch}}};
}
export function delta(at:number,seq:number,patch:JsonObject={}){
 return {connection:'fixture-connection',frame:{type:'orderbook_delta',sid:1,seq,sending_ts_ms:at,
  msg:{market_ticker:MARKET,clock:seq,price_dollars:'0.4800',delta_fp:'1.00',side:'yes',ts_ms:at,...patch}}};
}
export class Fixture {
 readonly exp;readonly events:CaptureEvent[]=[];wsSeq=0;
 constructor(patch:JsonObject={}){
  this.exp=experiment(patch);
  this.add('START',OPEN-1000,{experimentDigest:digest(this.exp),sourceCommit:this.exp.baseCommit,
   btcSource:'COINBASE_EXCHANGE_BTC_USD_TICKER',datasetKind:this.exp.datasetKind,ordersEnabled:false});
 }
 add(kind:EventKind,at:number,payload:JsonObject){
  const previous=this.events.at(-1);if(previous&&at<previous.availableAtMs)throw Error('FIXTURE_OUT_OF_ORDER');
  this.events.push({schemaVersion:1,seq:this.events.length+1,kind,availableAtMs:at,receivedAtMs:at,
   monotonicNs:String(BigInt(at-(OPEN-1000))*1_000_000n),payload});
 }
 market(at:number,patch:JsonObject={}){
  this.add('MARKET',at,{source:'KALSHI_EXACT_MARKET',market:{ticker:MARKET,market_type:'binary',
   open_time:new Date(OPEN).toISOString(),close_time:new Date(OPEN+900_000).toISOString(),
   floor_strike:100000,strike_type:'greater',status:'active',...patch}});
 }
 book(at:number,patch:JsonObject={}){this.add('WS',at,snapshot(at,++this.wsSeq,patch));}
 fees(at:number,patch:JsonObject={}){for(const mode of ['REVIEWED','DURABLE'] as const)this.add('FEE',at,fee(at,mode,patch));}
 btc(at:number,buffer:number){this.add('BTC',at,{source:'COINBASE_EXCHANGE_BTC_USD_TICKER',price:String(100000+buffer),providerAtMs:at});}
 head(){this.market(OPEN-100);this.book(OPEN-100);return this;}
 cycle(i:number,buffer:number,bookPatch:JsonObject={}){
  const at=OPEN+i*1000;this.market(at);this.fees(at);this.book(at,bookPatch);this.btc(at+1,buffer);return this;
 }
 end(at=OPEN+900_000){this.add('END',at,{eventCount:this.events.length,complete:true});return this;}
}
