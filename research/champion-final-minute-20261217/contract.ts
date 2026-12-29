/** Standalone evidence contract. No settings, account or execution authority. */
import {V13_CHAMPION_PARAMETER_HASH} from '../../lib/v13-strategy/src/index';
import {digest,integer,label,money,object,reject,TICKER,type JsonObject,type FeeMode} from '../../artifacts/api-server/src/lib/strategies/matchedReplay/schema';
export {digest,integer,label,money,object,reject,TICKER};
export type Plan=Readonly<{version:'CHAMPION_FINAL_MINUTE_V1';id:string;datasetKind:'EMPIRICAL'|'SYNTHETIC';baseCommit:string;championParameterHash:string;
 registeredAtMs:number;captureStartMs:number;captureEndMs:number;settlementGraceMs:number;stakeMicros:'15000000';initialCashMicros:string;
 latencyMs:readonly number[];liquidityHaircutPpm:number;decisionCadenceMs:number;finalWindowMs:30000;finalMaxPriceTick:number;feeModes:readonly FeeMode[];scoutChallengerUsd?:11;journalProfile?:'DEPTH_768M_V1'}>;
export const CHANNELS=['cfbenchmarks_value','cfbenchmarks_value_5hz','orderbook_delta','market_lifecycle_v2'] as const;
export const WINDOW=900000,REFERENCE_MAX_AGE=3000,BOOK_MAX_AGE=5000;
export function parsePlan(value:unknown):Plan{
 const p=object(value),keys=['version','id','datasetKind','baseCommit','championParameterHash','registeredAtMs','captureStartMs','captureEndMs','settlementGraceMs','stakeMicros','initialCashMicros','latencyMs','liquidityHaircutPpm','decisionCadenceMs','finalWindowMs','finalMaxPriceTick','feeModes'];
 const depth=Object.hasOwn(p,'journalProfile');
 if(depth)keys.push('journalProfile');
 const compare=Object.hasOwn(p,'scoutChallengerUsd');
 if(compare){
  keys.push('scoutChallengerUsd');
  if(p.scoutChallengerUsd!==11||!Array.isArray(p.feeModes)||p.feeModes.length!==2)reject('PLAN_SCOUT_COMPARISON_INVALID');
 }
 if(Object.keys(p).length!==keys.length||keys.some(k=>!Object.hasOwn(p,k))||p.version!=='CHAMPION_FINAL_MINUTE_V1'||!['EMPIRICAL','SYNTHETIC'].includes(String(p.datasetKind)))reject('PLAN_FIELDS_INVALID');
 const start=integer(p.captureStartMs,1),end=integer(p.captureEndMs,start+WINDOW,start+96*WINDOW);
 if(depth&&(p.journalProfile!=='DEPTH_768M_V1'||end-start!==WINDOW||integer(p.settlementGraceMs,0)>180000))reject('PLAN_JOURNAL_PROFILE_INVALID');
 if(start%WINDOW||end%WINDOW||p.stakeMicros!=='15000000'||p.finalWindowMs!==30000||p.championParameterHash!==V13_CHAMPION_PARAMETER_HASH)reject('PLAN_STRATEGY_OR_WINDOW_INVALID');
 const cash=money(p.initialCashMicros);if(cash<15000000n||cash>1000000000n)reject('PLAN_CAPITAL_INVALID');
 if(!Array.isArray(p.latencyMs)||p.latencyMs.length<1||p.latencyMs.length>8||new Set(p.latencyMs).size!==p.latencyMs.length)reject('PLAN_LATENCIES_INVALID');
 if(!Array.isArray(p.feeModes)||p.feeModes.length<1||p.feeModes.length>2||new Set(p.feeModes).size!==p.feeModes.length||p.feeModes.some(m=>!['REVIEWED','DURABLE'].includes(String(m))))reject('PLAN_FEE_MODES_INVALID');
 return Object.freeze({version:'CHAMPION_FINAL_MINUTE_V1',id:label(p.id),datasetKind:p.datasetKind as Plan['datasetKind'],baseCommit:label(p.baseCommit,/^[a-f0-9]{40}$/),championParameterHash:V13_CHAMPION_PARAMETER_HASH,
  registeredAtMs:integer(p.registeredAtMs,1,start-1),captureStartMs:start,captureEndMs:end,settlementGraceMs:integer(p.settlementGraceMs,0,1800000),stakeMicros:'15000000',initialCashMicros:String(cash),
  latencyMs:Object.freeze(p.latencyMs.map(v=>integer(v,0,5000))),liquidityHaircutPpm:integer(p.liquidityHaircutPpm,1,1000000),decisionCadenceMs:integer(p.decisionCadenceMs,200,5000),
  finalWindowMs:30000,finalMaxPriceTick:integer(p.finalMaxPriceTick,100,9900),feeModes:Object.freeze(p.feeModes as FeeMode[]),...(depth?{journalProfile:'DEPTH_768M_V1' as const}:{}),...(compare?{scoutChallengerUsd:11 as const}:{})});
}
export type Event={schemaVersion:1;seq:number;kind:'START'|'MARKET'|'REFERENCE'|'WS'|'FEE'|'FEE_LIFECYCLE'|'GAP'|'END';availableAtMs:number;receivedAtMs:number;monotonicNs:string;requestStartedAtMs?:number;payload:JsonObject};
export function parseEvent(raw:unknown):Event{
 const e=object(raw);if(e.schemaVersion!==1||!['START','MARKET','REFERENCE','WS','FEE','FEE_LIFECYCLE','GAP','END'].includes(String(e.kind)))reject('EVENT_KIND_INVALID');
 const available=integer(e.availableAtMs,1),received=integer(e.receivedAtMs,1,available);
 return {schemaVersion:1,seq:integer(e.seq,1),kind:e.kind as Event['kind'],availableAtMs:available,receivedAtMs:received,
  monotonicNs:label(e.monotonicNs,/^[0-9]{1,24}$/),...(e.requestStartedAtMs===undefined?{}:{requestStartedAtMs:integer(e.requestStartedAtMs,1,received)}),payload:object(e.payload)};
}
export function isStudyInterval(plan:Plan,open:number,close:number){return open>=plan.captureStartMs&&close<=plan.captureEndMs&&open%WINDOW===0&&close-open===WINDOW;}
