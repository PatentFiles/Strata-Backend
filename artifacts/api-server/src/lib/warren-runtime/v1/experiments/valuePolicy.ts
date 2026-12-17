import {verifiedExperiment,type WarrenExperiment} from './profiles';
export type ValueBounds={yesLowMicros:number;yesHighMicros:number;calibrationDigest:string};
export type ValueQuote={side:'YES'|'NO';askMicros:number;bidMicros:number;feeMicros:number;slippageMicros:number;depthHundredths:string;observedAtMs:number;};
const money=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=1_000_000;
/** Integer microdollars throughout. These functions only rank/reject a quote;
 * existing signed fee, cash, depth and risk proofs still set the final quantity. */
export function assessValueQuote(experiment:WarrenExperiment,b:ValueBounds,q:ValueQuote,now:number,closeMs:number){
 const e=verifiedExperiment(experiment),p=e?.profile;
 if(!e||p?.entry!=='SETTLEMENT_VALUE'||!e.calibrationDigest||b.calibrationDigest!==e.calibrationDigest||
  ![b.yesLowMicros,b.yesHighMicros,q.askMicros,q.bidMicros,q.feeMicros,q.slippageMicros].every(money)||
  b.yesLowMicros>b.yesHighMicros||!['YES','NO'].includes(q.side)||q.askMicros<=0||q.bidMicros>q.askMicros||
  !/^[1-9][0-9]*$/.test(q.depthHundredths)||BigInt(q.depthHundredths)<100n||
  !Number.isSafeInteger(now)||!Number.isSafeInteger(q.observedAtMs)||now<q.observedAtMs||now-q.observedAtMs>3000||
  !Number.isSafeInteger(closeMs)||closeMs-now<p.minimumRemainingMs)return {ok:false as const,reason:'value_evidence_unverified'};
 const lower=q.side==='YES'?b.yesLowMicros:1_000_000-b.yesHighMicros;
 const net=lower-p.probabilityHaircutMicros-q.askMicros-q.feeMicros-q.slippageMicros;
 if(q.askMicros>p.maximumPriceMicros||q.askMicros-q.bidMicros>p.maximumSpreadMicros||net<p.minimumNetEdgeMicros)
  return {ok:false as const,reason:'value_edge_after_costs_insufficient',netEdgeMicros:net};
 return {ok:true as const,netEdgeMicros:net,lowerProbabilityMicros:lower,maximumPriceMicros:Math.min(p.maximumPriceMicros,
  lower-p.probabilityHaircutMicros-q.feeMicros-q.slippageMicros-p.minimumNetEdgeMicros)};
}
export type WarrenPricePermission={readonly maximumMicros:number};
const issued=new WeakSet<object>();
/** Only trusted executor code may mint this after checking its sealed source.
 * JSON-shaped values cannot alter either the generic planner or C52/C53. */
export function warrenPricePermission(e:WarrenExperiment):WarrenPricePermission|null{
 const v=verifiedExperiment(e);if(!v||v.profile.entry!=='SETTLEMENT_VALUE'||!v.calibrationDigest)return null;
 const p=Object.freeze({maximumMicros:v.profile.maximumPriceMicros});issued.add(p);return p;
}
export const verifiedWarrenMaximum=(p:WarrenPricePermission|undefined):number|null=>p&&issued.has(p)?p.maximumMicros:null;
