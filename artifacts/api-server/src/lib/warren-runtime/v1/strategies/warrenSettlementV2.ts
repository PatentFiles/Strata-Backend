import type {BrtiInstantFrame,BrtiWindowFrame} from "../cfBenchmarksSettlement";
/** Warren Buffett V2, isolated valuation model.
 * It has NO order, network, credential, account or ledger authority.
 * The existing qualified bot continues to use its existing source proof.
 * Exact one-second benchmark observations are required for final-minute math;
 * sampled 5 Hz worker observations are NOT asserted to be settlement evidence.
 */
export const WARREN_SETTLEMENT_V2 = Object.freeze({
 id: 'warren-buffett-settlement-ev-v2',
 version: 2,
 closeWindowSeconds: 60,
 maximumSourceAgeMs: 3000,
 minVolatilitySamples: 20,
 volatilityLookbackSeconds: 120,
 // These are provisional evaluation assumptions, NOT live risk authorization.
 minVolatilityUsdPerSqrtSecond: 0.5,
 probabilityHaircut: 0.05,
 minNetEdge: 0.03,
 fractionalKelly: 0.25,
 maxKellyFraction: 0.05,
} as const);

export type WarrenTick = Readonly<{atMs:number; price:number}>;
export type WarrenMarket = Readonly<{ticker:string; target:number; openMs:number; closeMs:number}>;
export type WarrenValuation = Readonly<{
 modelId:typeof WARREN_SETTLEMENT_V2.id;
 marketTicker:string; closeMs:number; observedAtMs:number; latestTickMs:number; observedClosingSamples:number; remainingClosingSamples:number;
 requiredRemainingAverage:number; forecastClosingAverage:number; sigmaPerSqrtSecond:number;
 settlementStdDev:number; zScore:number; yesProbability:number;
 // No equality/rounding claim: this is a continuous distribution approximation.
 normalizedDistance:number; windowSource:'EXACT_SECONDS'|'KALSHI_1HZ_ACCUMULATOR'; probabilityCalibrated:false; orderAuthority:false;
}>;
type Refusal=Readonly<{ok:false;reason:string;orderAuthority:false}>;
const no=(reason:string):Refusal=>({ok:false,reason,orderAuthority:false});
const pos=(v:number)=>Number.isFinite(v)&&v>0;
const safeTime=(v:number)=>Number.isSafeInteger(v)&&v>0;
const clamp=(v:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,v));

/** Standard normal CDF (absolute error below 1e-7). No stochastic replay. */
export function warrenNormalCdf(z:number):number{
 const a=Math.abs(z),t=1/(1+0.2316419*a);
 const tail=Math.exp(-a*a/2)/Math.sqrt(2*Math.PI)*t*
  (0.31938153+t*(-0.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));
 return clamp(z>=0?1-tail:tail,0,1);
}

/** For a 60-second simple average, solve the exact remaining-average tie
 * threshold. The caller supplies the observed closing samples, not a quote
 * or an interpolation. Reject the already-completed window. */
export function requiredRemainingAverage(target:number,observed:readonly number[]):number|null{
 if(!pos(target)||observed.length>=60||observed.some(v=>!pos(v)))return null;
 const sum=observed.reduce((a,b)=>a+b,0),remaining=60-observed.length;
 const result=(60*target-sum)/remaining;
 return Number.isFinite(result)?result:null;
}

/** Zero-drift arithmetic random-walk approximation:
 * E[future sum]=r*latest; Var[future sum]=sigma^2*[r^2*g+sum(k^2)].
 * g is the whole-second gap before the first closing observation, excluding
 * its own innovation. Correlation between future price levels is retained.
 * No independent-level / sqrt(60) approximation. No future samples allowed.
 */
export function valueWarrenSettlement(m:WarrenMarket,ticks:readonly WarrenTick[],nowMs:number):
 {ok:true;value:WarrenValuation}|Refusal{
 const s=WARREN_SETTLEMENT_V2;
 if(!/^KXBTC15M-[A-Za-z0-9-]+$/.test(m.ticker)||!pos(m.target)||!safeTime(nowMs)||
  !safeTime(m.openMs)||!safeTime(m.closeMs)||m.closeMs-m.openMs!==900000||
  m.closeMs%1000!==0||nowMs<m.openMs||nowMs>=m.closeMs||ticks.length<2||ticks.length>1000)
  return no('invalid_market_or_clock');
 let previous:WarrenTick|undefined;
 for(const tick of ticks){
  if(!safeTime(tick.atMs)||tick.atMs%1000!==0||!pos(tick.price)||tick.atMs>nowMs||
   (previous&&tick.atMs<=previous.atMs))return no('invalid_or_unordered_benchmark_tick');
  previous=tick;
 }
 const last=ticks[ticks.length-1]!;
 if(nowMs-last.atMs>s.maximumSourceAgeMs)return no('stale_benchmark_tick');
 // Kalshi's quarter-hour accumulator is (close-60s,close]. The start
 // boundary is excluded; the final sample is not observed before expiry.
 const start=m.closeMs-60000,observed=ticks.filter(t=>t.atMs>start);
 const expectedCount=Math.max(0,(last.atMs-start)/1000);
 if(observed.length!==expectedCount||observed.some((t,i)=>t.atMs!==start+(i+1)*1000))
  return no('closing_window_incomplete');
 const r=60-observed.length;
 if(r<=0)return no('no_unobserved_settlement_samples');
 const recent=ticks.filter(t=>t.atMs>=last.atMs-s.volatilityLookbackSeconds*1000);
 let sumSquares=0,elapsed=0,n=0;
 for(let i=1;i<recent.length;i++){
  const dt=recent[i]!.atMs-recent[i-1]!.atMs;
  if(dt!==1000)continue; // Do not conceal gaps with repeated values.
  const diff=recent[i]!.price-recent[i-1]!.price;
  sumSquares+=diff*diff;elapsed+=dt/1000;n++;
 }
 if(n<s.minVolatilitySamples||elapsed<=0)return no('insufficient_volatility_samples');
 const sigma=Math.max(s.minVolatilityUsdPerSqrtSecond,Math.sqrt(sumSquares/elapsed));
 const gap=observed.length?0:Math.max(0,(start-last.atMs)/1000);
 const observedSum=observed.reduce((a,b)=>a+b.price,0);
 const required=requiredRemainingAverage(m.target,observed.map(t=>t.price));
 const avg=(observedSum+r*last.price)/60;
 const variance=sigma*sigma*(r*r*gap+r*(r+1)*(2*r+1)/6)/(60*60);
 const std=Math.sqrt(variance),z=(avg-m.target)/std;
 if(required===null||!pos(sigma)||!pos(std)||!Number.isFinite(z))return no('invalid_valuation');
 // Never represent a modeled outcome as certain.
 const probability=clamp(warrenNormalCdf(z),0.000001,0.999999);
 return {ok:true,value:{modelId:s.id,marketTicker:m.ticker,closeMs:m.closeMs,observedAtMs:nowMs,latestTickMs:last.atMs,
  observedClosingSamples:observed.length,remainingClosingSamples:r,requiredRemainingAverage:required,
  forecastClosingAverage:avg,sigmaPerSqrtSecond:sigma,settlementStdDev:std,zScore:z,
  yesProbability:probability,normalizedDistance:(last.price-m.target)/sigma,
  windowSource:'EXACT_SECONDS',probabilityCalibrated:false,orderAuthority:false}};
}

/** A price/depth-aware, conservative HOLD-to-settlement comparison. Inputs
 * are integer microdollars (1 contract payout = 1,000,000). Fees, rounding,
 * slippage and the worst-case cash debit must come from an external verified
 * fee/quote/risk service. Missing evidence produces no candidate.
 * Kelly is an illustrative lower-probability sizing cap, NOT a live permit.
 * Existing approved account limits and cash/depth always dominate it. */
export type WarrenSideQuote=Readonly<{
 marketTicker:string;side:'YES'|'NO';priceMicros:number;feesMicros:number;slippageMicros:number;
 worstCaseDebitMicros:number;wholeContractsAvailable:number;receivedAtMs:number;
}>;
export type WarrenSizingLimits=Readonly<{
 spendableMicros:number;approvedEntryMicros:number;remainingExposureMicros:number;
 remainingLossMicros:number;bankrollMicros:number;
}>;
const nonnegativeInt=(n:number)=>Number.isSafeInteger(n)&&n>=0;
export function compareWarrenQuote(value:WarrenValuation,q:WarrenSideQuote,limits:WarrenSizingLimits,nowMs:number){
 const s=WARREN_SETTLEMENT_V2;
 if(value.modelId!==s.id||!Number.isFinite(value.yesProbability)||value.yesProbability<=0||value.yesProbability>=1||
  !safeTime(nowMs)||!safeTime(value.observedAtMs)||!safeTime(value.latestTickMs)||!safeTime(q.receivedAtMs)||
  q.marketTicker!==value.marketTicker||!safeTime(value.closeMs)||nowMs>=value.closeMs||
  value.latestTickMs>value.observedAtMs||value.observedAtMs>nowMs||
  q.receivedAtMs<value.observedAtMs||nowMs<q.receivedAtMs||nowMs-value.latestTickMs>s.maximumSourceAgeMs||
  !['YES','NO'].includes(q.side)||!nonnegativeInt(q.priceMicros)||q.priceMicros<=0||q.priceMicros>=1000000||
  ![q.feesMicros,q.slippageMicros,q.worstCaseDebitMicros,q.wholeContractsAvailable].every(nonnegativeInt)||
  !Object.values(limits).every(nonnegativeInt))return no('unverified_quote_or_budget');
 const allIn=q.priceMicros+q.feesMicros+q.slippageMicros;
 if(!Number.isSafeInteger(allIn)||allIn>=1000000||q.worstCaseDebitMicros<allIn)
  return no('invalid_all_in_cost');
 const probability=q.side==='YES'?value.yesProbability:1-value.yesProbability;
 const lower=clamp(probability-s.probabilityHaircut,0,1);
 const cost=allIn/1000000,ev=probability-cost,conservativeEdge=lower-cost;
 const kelly=clamp((lower-cost)/(1-cost),0,1);
 const fraction=Math.min(s.maxKellyFraction,s.fractionalKelly*kelly);
 const budget=Math.min(limits.spendableMicros,limits.approvedEntryMicros,limits.remainingExposureMicros,
  limits.remainingLossMicros,Math.floor(limits.bankrollMicros*fraction));
 const contracts=conservativeEdge>=s.minNetEdge?
  Math.min(q.wholeContractsAvailable,Math.floor(budget/q.worstCaseDebitMicros)):0;
 return {ok:true as const,side:q.side,probability,lowerProbability:lower,allInCostMicros:allIn,
  breakEvenProbability:cost,netExpectedValuePerContract:ev,conservativeEdge,kellyFraction:fraction,
  budgetMicros:budget,contracts,expectedProfitMicros:contracts*(probability*1000000-allIn),
  probabilityCalibrated:false as const,orderAuthority:false as const};
}


/** Bounded per-Warren-worker adapter for observed benchmark ticks.
 * The existing authenticated feed may deliver 5 Hz samples. Use only exact
 * second boundaries actually observed by this worker, never interpolation or
 * post-expiry revisions. Incomplete coverage gives a diagnostic refusal.
 * The estimate remains non-authoritative until settlement-source and out-of-
 * sample calibration checks qualify a separately versioned live strategy.
 */

/** Use the authenticated once-per-second feed's own final-minute aggregate.
 * The worker's cadence is not the publisher's cadence: the published sum/count
 * may cover seconds that the worker did not individually observe. Require
 * contemporaneous matching frames and the documented complete second count.
 * Volatility uses actual timestamp differences, never interpolated prices.
 */
export function valueWarrenPublishedSettlement(m:WarrenMarket,ticks:readonly WarrenTick[],
 instant:BrtiInstantFrame|null,window:BrtiWindowFrame|null,nowMs:number):
 ReturnType<typeof valueWarrenSettlement>{
 const s=WARREN_SETTLEMENT_V2;
 if(!/^KXBTC15M-[A-Za-z0-9-]+$/.test(m.ticker)||!pos(m.target)||!safeTime(nowMs)||
  !safeTime(m.openMs)||!safeTime(m.closeMs)||m.closeMs-m.openMs!==900000||
  m.closeMs%900000!==0||nowMs<m.openMs||nowMs>=m.closeMs||ticks.length>181)
  return no('invalid_market_or_clock');
 if(!instant||instant.indexId!=='BRTI'||instant.settlementAuthority!==false||
  !safeTime(instant.sourceTimestampMs)||!safeTime(instant.receivedAtMs)||
  instant.sourceTimestampMs>instant.receivedAtMs||instant.receivedAtMs>nowMs||
  nowMs-instant.sourceTimestampMs>s.maximumSourceAgeMs||!pos(Number(instant.currentIndexUsd)))
  return no('stale_or_invalid_worker_benchmark_tick');
 const last=ticks.at(-1);
 if(!last||last.atMs!==instant.sourceTimestampMs||last.price!==Number(instant.currentIndexUsd))
  return no('invalid_or_unordered_benchmark_tick');
 let previous:WarrenTick|undefined;
 for(const t of ticks){
  if(!safeTime(t.atMs)||!pos(t.price)||t.atMs>last.atMs||(previous&&t.atMs<=previous.atMs))
   return no('invalid_or_unordered_benchmark_tick');
  previous=t;
 }
 const start=m.closeMs-60000;
 let n=0,sum=0;
 // Once the actual decision clock enters the final minute, do not value a
 // pre-window source as if no observed accumulation existed.
 if(nowMs>start){
  if(last.atMs<=start||!window||window.kind!=='BRTI_FINAL_MINUTE_ESTIMATE'||
   window.indexId!=='BRTI'||window.status!=='PROVISIONAL'||
   window.quarterCloseTimestampMs!==m.closeMs||window.sourceTimestampMs!==last.atMs||
   window.receivedAtMs!==instant.receivedAtMs||Number(window.currentIndexUsd)!==last.price||
   !Number.isSafeInteger(window.windowSize)||window.windowSize<1||window.windowSize>=60||
   window.windowSize!==Math.ceil((last.atMs-start)/1000)||!pos(Number(window.windowAverageUsd)))
   return no('closing_window_incomplete');
  n=window.windowSize;sum=n*Number(window.windowAverageUsd);
 }
 const recent=ticks.filter(t=>t.atMs>=last.atMs-s.volatilityLookbackSeconds*1000);
 let sumSquares=0,elapsed=0,samples=0;
 for(let i=1;i<recent.length;i++){
  const dt=(recent[i]!.atMs-recent[i-1]!.atMs)/1000;
  if(dt<0.5||dt>3)continue;
  const diff=recent[i]!.price-recent[i-1]!.price;
  sumSquares+=diff*diff;elapsed+=dt;samples++;
 }
 if(samples<s.minVolatilitySamples||elapsed<=0)return no('insufficient_volatility_samples');
 const sigma=Math.max(s.minVolatilityUsdPerSqrtSecond,Math.sqrt(sumSquares/elapsed));
 const r=60-n,g=n?0:Math.max(0,(start-last.atMs)/1000);
 const required=(60*m.target-sum)/r,avg=(sum+r*last.price)/60;
 const std=sigma*Math.sqrt(r*r*g+r*(r+1)*(2*r+1)/6)/60,z=(avg-m.target)/std;
 if(!Number.isFinite(required)||!pos(sigma)||!pos(std)||!Number.isFinite(z))return no('invalid_valuation');
 return {ok:true,value:{modelId:s.id,marketTicker:m.ticker,closeMs:m.closeMs,
  observedAtMs:nowMs,latestTickMs:last.atMs,observedClosingSamples:n,remainingClosingSamples:r,
  requiredRemainingAverage:required,forecastClosingAverage:avg,sigmaPerSqrtSecond:sigma,
  settlementStdDev:std,zScore:z,yesProbability:clamp(warrenNormalCdf(z),0.000001,0.999999),
  normalizedDistance:(last.price-m.target)/sigma,windowSource:'KALSHI_1HZ_ACCUMULATOR',
  probabilityCalibrated:false,orderAuthority:false}};
}

export class WarrenSettlementTracker {
 private market:WarrenMarket|null=null;
 private ticks:WarrenTick[]=[];
 private publishedMode=false;
 reset():void{this.market=null;this.ticks=[];this.publishedMode=false;}
 /** Record authentic benchmark history independently of the market target.
  * This is volatility evidence only, never a settlement sample or order permit.
  * The caller resets on authenticated feed generation/continuity changes. */
 observePublishedReference(instant:BrtiInstantFrame|null,nowMs:number):Refusal|null{
  if(!safeTime(nowMs)||!instant||instant.indexId!=='BRTI'||instant.settlementAuthority!==false||
   !safeTime(instant.sourceTimestampMs)||!safeTime(instant.receivedAtMs)||
   instant.sourceTimestampMs>instant.receivedAtMs||instant.receivedAtMs>nowMs||
   nowMs-instant.sourceTimestampMs>WARREN_SETTLEMENT_V2.maximumSourceAgeMs||
   !pos(Number(instant.currentIndexUsd))){
   this.reset();return no('stale_or_invalid_worker_benchmark_tick');
  }
  if(!this.publishedMode){this.ticks=[];this.publishedMode=true;}
  const tick={atMs:instant.sourceTimestampMs,price:Number(instant.currentIndexUsd)},prior=this.ticks.at(-1);
  if(prior&&tick.atMs<prior.atMs){this.reset();return no('benchmark_clock_regression');}
  if(prior&&tick.atMs===prior.atMs&&tick.price!==prior.price){
   this.reset();return no('conflicting_benchmark_second');
  }
  // A missing interval is not a measured price change. Restart the local
  // volatility buffer when continuity cannot be established.
  if(prior&&tick.atMs-prior.atMs>3000)this.ticks=[];
  if(!prior||tick.atMs>prior.atMs)this.ticks.push(tick);
  this.ticks=this.ticks.filter(t=>t.atMs>=nowMs-180000).slice(-181);
  return null;
 }

 /** Preserve only reference-price history across a verified adjacent market
  * rollover. The valuation itself always validates the new market's own
  * accumulator; unrelated markets or changed identities restart the buffer. */
 observePublished(m:WarrenMarket,instant:BrtiInstantFrame|null,window:BrtiWindowFrame|null,
  nowMs:number):ReturnType<typeof valueWarrenSettlement>{
  if(!/^KXBTC15M-[A-Za-z0-9-]+$/.test(m.ticker)||!pos(m.target)||!safeTime(nowMs)||
   !safeTime(m.openMs)||!safeTime(m.closeMs)||m.closeMs-m.openMs!==900000||
   m.closeMs%900000!==0||nowMs<m.openMs||nowMs>=m.closeMs){
   this.reset();return no('invalid_market_or_clock');
  }
  const previous=this.market;
  if(previous&&(previous.ticker!==m.ticker||previous.target!==m.target||
    previous.openMs!==m.openMs||previous.closeMs!==m.closeMs)){
   const adjacent=previous.ticker!==m.ticker&&previous.closeMs===m.openMs&&
    previous.closeMs-previous.openMs===900000&&previous.closeMs%900000===0;
   if(!adjacent)this.reset();
  }
  this.market={...m};
  const refusal=this.observePublishedReference(instant,nowMs);
  if(refusal)return refusal;
  return valueWarrenPublishedSettlement(m,this.ticks,instant,window,nowMs);
 }

 observe(m:WarrenMarket,tick:WarrenTick,nowMs:number):ReturnType<typeof valueWarrenSettlement>{
  if(this.publishedMode)this.reset();
  if(this.market&&(this.market.ticker!==m.ticker||this.market.target!==m.target||
    this.market.openMs!==m.openMs||this.market.closeMs!==m.closeMs))this.reset();
  this.market={...m};
  if(!safeTime(tick.atMs)||tick.atMs>nowMs||!pos(tick.price)||nowMs-tick.atMs>WARREN_SETTLEMENT_V2.maximumSourceAgeMs){
   this.reset();return no('stale_or_invalid_worker_benchmark_tick');
  }
  // Never round a 5 Hz timestamp into a fabricated settlement observation.
  if(tick.atMs%1000===0){
   const prior=this.ticks.at(-1);
   if(prior&&tick.atMs<prior.atMs){this.reset();return no('benchmark_clock_regression');}
   if(prior&&tick.atMs===prior.atMs&&prior.price!==tick.price){
    this.reset();return no('conflicting_benchmark_second');
   }
   if(!prior||tick.atMs>prior.atMs)this.ticks.push({...tick});
  }
  this.ticks=this.ticks.filter(t=>t.atMs>=nowMs-180000).slice(-181);
  return valueWarrenSettlement(m,this.ticks,nowMs);
 }
}
