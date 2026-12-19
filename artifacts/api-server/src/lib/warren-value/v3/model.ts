import {WARREN_VALUE_V3 as S,WARREN_VALUE_SPEC_HASH,digest,int,ticker,hash,requireThat,fresh} from './spec';
export type ReferenceTick={sourceAtMs:number;receivedAtMs:number;priceUsd:string};
export type SettlementInput={market:string;openMs:number;closeMs:number;targetUsd:string;officialTermsDigest:string;
 nowMs:number;reference:'BRTI_1HZ';ticks:ReferenceTick[];
 window:null|{sourceAtMs:number;receivedAtMs:number;startMs:number;closeMs:number;count:number;averageUsd:string;status:'PROVISIONAL'};};
export type SettlementValue={version:'WARREN_VALUE_ESTIMATE_V3';specHash:string;market:string;atMs:number;sourceAtMs:number;closeMs:number;
 officialTermsDigest:string;inputDigest:string;observedSamples:number;remainingSamples:number;requiredRemainingAverageUsd:number;
 forecastClosingAverageUsd:number;sigmaUsdPerSqrtSecond:number;settlementStdDevUsd:number;rawYesProbability:number;
 probabilityCalibrated:false;executionAuthority:'NONE';};
const price=(v:unknown)=>{requireThat(typeof v==='string'&&/^[0-9]{1,12}(?:\.[0-9]{1,12})?$/.test(v)&&Number(v)>0,'benchmark_decimal_invalid');return Number(v);};
export function normalCdf(z:number):number{requireThat(Number.isFinite(z),'zscore_invalid');const a=Math.abs(z),t=1/(1+0.2316419*a);
 const tail=Math.exp(-a*a/2)/Math.sqrt(2*Math.PI)*t*(0.319381530+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
 return Math.max(0.000001,Math.min(0.999999,z>=0?1-tail:tail));}
/** Arithmetic random-walk baseline for the contract's final-minute AVERAGE.
 * Covariance of future price levels is retained; do not divide volatility by
 * sqrt(60) as if the sixty prices were independent. No drift/alpha is assumed.
 * A future outcome never enters this function. Calibration is a separate gate. */
export function valueSettlement(input:SettlementInput):SettlementValue{
 requireThat(input&&ticker(input.market)&&input.reference==='BRTI_1HZ'&&hash(input.officialTermsDigest)&&
  int(input.nowMs,1)&&int(input.openMs,1)&&int(input.closeMs,1)&&input.closeMs-input.openMs===S.durationMs&&
  input.closeMs%S.durationMs===0&&input.openMs<=input.nowMs&&input.nowMs<input.closeMs,'market_clock_or_terms_invalid');
 requireThat(Array.isArray(input.ticks)&&input.ticks.length>=S.minimumVolatilitySamples+1&&input.ticks.length<=250,'benchmark_sample_count');
 const target=price(input.targetUsd);let prior:ReferenceTick|undefined;
 for(const tick of input.ticks){price(tick.priceUsd);requireThat(int(tick.sourceAtMs,1)&&int(tick.receivedAtMs,tick.sourceAtMs,input.nowMs)&&
  (!prior||tick.sourceAtMs>prior.sourceAtMs&&tick.receivedAtMs>=prior.receivedAtMs),'benchmark_sequence_or_future');prior=tick;}
 const last=input.ticks.at(-1)!;requireThat(fresh(last.sourceAtMs,input.nowMs,S.referenceMaxAgeMs),'benchmark_stale');
 const recent=input.ticks.filter(t=>t.sourceAtMs>=last.sourceAtMs-S.volatilityWindowMs);let n=0,elapsed=0,sumSquares=0;
 for(let i=1;i<recent.length;i++){const dt=(recent[i]!.sourceAtMs-recent[i-1]!.sourceAtMs)/1000;
  requireThat(dt>=0.5&&dt<=1.5,'volatility_history_gap');const diff=price(recent[i]!.priceUsd)-price(recent[i-1]!.priceUsd);sumSquares+=diff*diff;elapsed+=dt;n++;}
 requireThat(n>=S.minimumVolatilitySamples&&elapsed>0,'volatility_samples_insufficient');
 const start=input.closeMs-S.settlementWindowMs;let observed=0,observedSum=0;
 // Accumulator membership follows source time, not a delayed receipt.
 // The start-boundary source is excluded by the contract rule.
 if(last.sourceAtMs>start){const w=input.window;
  requireThat(w&&w.status==='PROVISIONAL'&&w.startMs===start&&w.closeMs===input.closeMs&&w.sourceAtMs===last.sourceAtMs&&
   w.receivedAtMs===last.receivedAtMs&&int(w.count,1,59)&&w.count===Math.ceil((last.sourceAtMs-start)/1000)&&
   last.sourceAtMs>start,'settlement_accumulator_missing_or_wrong_window');
  observed=w.count;observedSum=observed*price(w.averageUsd);
  // When individual retained seconds cover the same window, independently
  // check the aggregate. A gap is not filled by repeated/interpolated prices.
  const values=input.ticks.filter(t=>t.sourceAtMs>start);const slots=values.map(t=>Math.ceil((t.sourceAtMs-start)/1000));
  requireThat(values.length===observed&&new Set(slots).size===observed&&slots.every((v,i)=>v===i+1),'settlement_sample_coverage_missing');
  const sum=values.reduce((a,t)=>a+price(t.priceUsd),0);requireThat(Math.abs(sum-observedSum)<=observed*1e-7,'settlement_accumulator_mismatch');
 }else requireThat(input.window===null,'unexpected_final_minute_accumulator');
 const remaining=60-observed,sigma=Math.max(S.volatilityFloorUsdPerSqrtSecond,Math.sqrt(sumSquares/elapsed)),lastPrice=price(last.priceUsd);
 const gap=observed===0?Math.max(0,(start-last.sourceAtMs)/1000):0;
 const variance=sigma*sigma*(remaining*remaining*gap+remaining*(remaining+1)*(2*remaining+1)/6)/3600;
 const std=Math.sqrt(variance),forecast=(observedSum+remaining*lastPrice)/60,required=(60*target-observedSum)/remaining;
 requireThat(Number.isFinite(std)&&std>0&&Number.isFinite(forecast)&&Number.isFinite(required),'valuation_domain');
 return {version:'WARREN_VALUE_ESTIMATE_V3',specHash:WARREN_VALUE_SPEC_HASH,market:input.market,atMs:input.nowMs,sourceAtMs:last.sourceAtMs,
  closeMs:input.closeMs,officialTermsDigest:input.officialTermsDigest,inputDigest:digest(input),observedSamples:observed,remainingSamples:remaining,
  requiredRemainingAverageUsd:required,forecastClosingAverageUsd:forecast,sigmaUsdPerSqrtSecond:sigma,settlementStdDevUsd:std,
  rawYesProbability:normalCdf((forecast-target)/std),probabilityCalibrated:false,executionAuthority:'NONE'};
}
