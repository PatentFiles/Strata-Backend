import {BASELINE,experimentDigest,verifiedExperiment,type WarrenExperiment} from './profiles';
export type ExitSample={atMs:number;providerAtMs:number;market:string;positionId:string;side:'YES'|'NO';
 target:number;btc:number;velocity:number|null;closeMs:number;sigma:number|null;
 /** Bounds refer to the OWNED side. Entry cost is already sunk. */
 holdLowMicros:number|null;holdHighMicros:number|null;sellNetMicros:number|null;calibrationDigest:string|null;};
export type WarrenExitProof={version:'WARREN_EXIT_PROOF_V1';profileHash:string;
 reason:'legacy_exit'|'persistent_reversal'|'hard_adverse_move'|'sale_value_dominates'|'model_unavailable_legacy_exit';samples:ExitSample[];};
const valid=(s:ExitSample)=>Number.isSafeInteger(s.atMs)&&Number.isSafeInteger(s.providerAtMs)&&s.providerAtMs<=s.atMs&&
 s.atMs-s.providerAtMs<=3000&&s.atMs<s.closeMs&&/^KXBTC15M-[A-Za-z0-9-]+$/.test(s.market)&&
 typeof s.positionId==='string'&&s.positionId.length>0&&['YES','NO'].includes(s.side)&&
 Number.isFinite(s.target)&&s.target>0&&Number.isFinite(s.btc)&&s.btc>0&&(s.velocity===null||Number.isFinite(s.velocity));
const adverse=(s:ExitSample)=>(s.side==='YES'?-1:1)*(s.btc-s.target);
const legacy=(s:ExitSample)=>adverse(s)>=8||s.velocity!==null&&(s.side==='YES'?s.velocity<=0:s.velocity>=0);
const calibrated=(s:ExitSample,e:WarrenExperiment)=>e.calibrationDigest!==null&&s.calibrationDigest===e.calibrationDigest&&
 [s.holdLowMicros,s.holdHighMicros,s.sellNetMicros].every(n=>Number.isSafeInteger(n)&&n!>=0&&n!<=1_000_000)&&s.holdLowMicros!<=s.holdHighMicros!;
/** Only admits the existing reduce-only preparation. It never sends an order. */
export function evaluateWarrenExit(samples:readonly ExitSample[],selection:WarrenExperiment|null):WarrenExitProof|null{
 if(!samples.length||samples.length>64||samples.some(s=>!valid(s)))return null;
 const last=samples[samples.length-1]!,e=selection&&verifiedExperiment(selection),p=e?.profile??BASELINE;
 if(selection&&!e)return null;
 if(samples.some((s,i)=>s.positionId!==last.positionId||s.market!==last.market||s.side!==last.side||s.target!==last.target||s.closeMs!==last.closeMs||
  i>0&&(s.atMs<=samples[i-1]!.atMs||s.providerAtMs<=samples[i-1]!.providerAtMs)))return null;
 const proof=(reason:WarrenExitProof['reason'],rows:readonly ExitSample[]=samples):WarrenExitProof=>({version:'WARREN_EXIT_PROOF_V1',profileHash:e?.profileHash??experimentDigest(BASELINE),reason,samples:rows.map(s=>({...s}))});
 if(p.exit==='LEGACY')return legacy(last)?proof('legacy_exit',[last]):null;
 // Extreme moves bypass persistence; this does not replace account risk limits.
 const hard=Number.isFinite(last.sigma)&&last.sigma!>0?Math.max(p.hardAdverseUsd,p.hardAdverseSigma*last.sigma!):p.hardAdverseUsd;
 if(adverse(last)>=hard)return proof('hard_adverse_move',[last]);
 if(p.exit==='SETTLEMENT_VALUE'){
  if(!e||!calibrated(last,e))return legacy(last)?proof('model_unavailable_legacy_exit',[last]):null;
  if(last.sellNetMicros!>=last.holdHighMicros!+p.exitAdvantageMicros)return proof('sale_value_dominates',[last]);
  if(last.holdLowMicros!>=last.sellNetMicros!+p.exitAdvantageMicros)return null;
 }
 if(!legacy(last))return null;
 let from=samples.length-1;
 while(from>0&&legacy(samples[from-1]!)&&samples[from]!.atMs-samples[from-1]!.atMs<=p.maximumGapMs&&
  samples[from]!.providerAtMs-samples[from-1]!.providerAtMs<=p.maximumGapMs)from--;
 const run=samples.slice(from);
 return run.length>=p.minimumSamples&&last.providerAtMs-run[0]!.providerAtMs>=p.persistenceMs?proof('persistent_reversal',run):null;
}
export function verifyWarrenExitProof(value:unknown,selection:WarrenExperiment|null,current:Pick<ExitSample,'market'|'positionId'|'side'|'target'|'btc'|'velocity'|'atMs'|'closeMs'>):boolean{
 if(!value||typeof value!=='object')return false;const v=value as WarrenExitProof;
 if(v.version!=='WARREN_EXIT_PROOF_V1'||!Array.isArray(v.samples))return false;
 const s=v.samples.at(-1);if(!s||Object.entries(current).some(([k,x])=>(s as unknown as Record<string,unknown>)[k]!==x))return false;
 const recomputed=evaluateWarrenExit(v.samples,selection);
 return !!recomputed&&experimentDigest(recomputed)===experimentDigest(v);
}
export class WarrenExitHistory{
 private samples:ExitSample[]=[];
 reset(){this.samples=[];}
 observe(s:ExitSample,e:WarrenExperiment|null){
  const prev=this.samples.at(-1),p=e?.profile??BASELINE;
  if(!valid(s)){this.reset();return null;}
  if(prev&&(prev.positionId!==s.positionId||prev.market!==s.market||prev.side!==s.side||prev.target!==s.target||
   s.providerAtMs<=prev.providerAtMs||s.atMs<=prev.atMs||s.atMs-prev.atMs>p.maximumGapMs||s.providerAtMs-prev.providerAtMs>p.maximumGapMs))this.reset();
  this.samples.push({...s});this.samples=this.samples.slice(-64);
  return evaluateWarrenExit(this.samples,e);
 }
}
