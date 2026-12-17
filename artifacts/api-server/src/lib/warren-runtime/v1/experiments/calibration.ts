
import {experimentDigest} from './profiles';
export type CalibrationObservation={market:string;observedAtMs:number;closeMs:number;settledAtMs:number;
 predictedYes:number;marketYes:number;resolvedYes:boolean;sourceDigest:string;};
type Bin={index:number;horizon:number;trainingCount:number;validationCount:number;probability:number;low:number;high:number;validationRate:number|null};
export type CalibrationReport={version:'WARREN_CALIBRATION_REPORT_V1';modelId:'warren-buffett-settlement-ev-v2';
 dataKind:'RECORDED_MARKET_OUTCOMES';datasetDigest:string;trainEndMs:number;validationStartMs:number;validationEndMs:number;
 trainingMarkets:number;validationMarkets:number;trainingDays:number;validationDays:number;
 validationBrier:number;marketBrier:number;meanCalibrationError:number;qualified:boolean;reasons:string[];bins:Bin[];
 orderAuthority:false;};
function wilson(wins:number,n:number){const z=1.96,p=wins/n,d=1+z*z/n,m=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return {low:Math.max(0,m-r),high:Math.min(1,m+r)};}
const bucket=(p:number)=>Math.min(9,Math.floor(p*10));
const horizon=(remainingMs:number)=>remainingMs>=300000?0:remainingMs>=60000?1:remainingMs>=10000?2:3;
const cell=(r:CalibrationObservation)=>horizon(r.closeMs-r.observedAtMs)*10+bucket(r.predictedYes);
/** One prespecified prediction per distinct market. Chronological splitting
 * prevents the same settlement label from leaking into fit and validation.
 * This computes an evaluation artifact, never a trading permit or fill. */
export function evaluateCalibration(rows:readonly CalibrationObservation[],trainEndMs:number):CalibrationReport{
 if(!Array.isArray(rows)||rows.length<2||rows.length>200000||!Number.isSafeInteger(trainEndMs))throw Error('warren_calibration_dataset_invalid');
 const markets=new Set<string>();let previous=0;
 for(const r of rows){if(!/^KXBTC15M-[A-Za-z0-9-]+$/.test(r.market)||markets.has(r.market)||
  ![r.observedAtMs,r.closeMs,r.settledAtMs].every(Number.isSafeInteger)||r.observedAtMs<=0||r.observedAtMs<previous||
  r.observedAtMs>=r.closeMs||r.settledAtMs<r.closeMs||!Number.isFinite(r.predictedYes)||r.predictedYes<=0||r.predictedYes>=1||
  !Number.isFinite(r.marketYes)||r.marketYes<=0||r.marketYes>=1||typeof r.resolvedYes!=='boolean'||!/^[a-f0-9]{64}$/.test(r.sourceDigest))
   throw Error('warren_calibration_duplicate_future_or_unverified_row');markets.add(r.market);previous=r.observedAtMs;}
 // Training outcomes must be KNOWN before the holdout starts, not merely entries.
 const train=rows.filter(r=>r.settledAtMs<=trainEndMs),validation=rows.filter(r=>r.observedAtMs>trainEndMs);
 if(!train.length||!validation.length)throw Error('warren_calibration_chronological_split_required');
 const bins:Bin[]=Array.from({length:40},(_,index)=>{
  const t=train.filter(r=>cell(r)===index),v=validation.filter(r=>cell(r)===index);
  const wins=t.filter(r=>r.resolvedYes).length,p=t.length?wins/t.length:(index%10+.5)/10;
  return {index,horizon:Math.floor(index/10),trainingCount:t.length,validationCount:v.length,probability:p,...(t.length?wilson(wins,t.length):{low:0,high:1}),validationRate:v.length?v.filter(r=>r.resolvedYes).length/v.length:null};});
 let brier=0,marketBrier=0,error=0;for(const r of validation){const y=Number(r.resolvedYes),b=bins[cell(r)]!;brier+=(b.probability-y)**2;marketBrier+=(r.marketYes-y)**2;}
 for(const b of bins)if(b.validationCount)error+=b.validationCount*Math.abs(b.probability-b.validationRate!);
 const days=(r:readonly CalibrationObservation[])=>new Set(r.map(x=>new Date(x.observedAtMs).toISOString().slice(0,10))).size;
 const reasons:string[]=[];
 if(train.length<400)reasons.push('insufficient_training_markets');if(validation.length<200)reasons.push('insufficient_validation_markets');
 if(days(train)<14||days(validation)<7)reasons.push('insufficient_independent_days');
 if(brier/validation.length>=marketBrier/validation.length-.001)reasons.push('does_not_improve_market_brier');
 if(error/validation.length>.05)reasons.push('holdout_calibration_error_excessive');
 if(!bins.some(b=>b.trainingCount>=30&&b.validationCount>=30))reasons.push('no_supported_probability_bin');
 return {version:'WARREN_CALIBRATION_REPORT_V1',modelId:'warren-buffett-settlement-ev-v2',dataKind:'RECORDED_MARKET_OUTCOMES',
  datasetDigest:experimentDigest(rows),trainEndMs,validationStartMs:validation[0]!.observedAtMs,validationEndMs:validation.reduce((m,r)=>Math.max(m,r.settledAtMs),0),
  trainingMarkets:train.length,validationMarkets:validation.length,trainingDays:days(train),validationDays:days(validation),
  validationBrier:brier/validation.length,marketBrier:marketBrier/validation.length,meanCalibrationError:error/validation.length,
  qualified:reasons.length===0,reasons,bins,orderAuthority:false};
}
export type CalibrationArtifact={report:CalibrationReport;rows:CalibrationObservation[];};
export type VerifiedCalibration={digest:string;report:CalibrationReport};
const issued=new WeakSet<object>();
export function verifyCalibrationArtifact(value:unknown,expectedDigest:string,now:number):VerifiedCalibration|null{
 try{if(!/^[a-f0-9]{64}$/.test(expectedDigest)||!value||typeof value!=='object'||experimentDigest(value)!==expectedDigest)return null;
  const a=value as CalibrationArtifact,r=evaluateCalibration(a.rows,a.report.trainEndMs);
  if(experimentDigest(r)!==experimentDigest(a.report)||!r.qualified||r.validationEndMs>now||now-r.validationEndMs>7*86400000)return null;
  for(const b of r.bins)Object.freeze(b);Object.freeze(r.bins);Object.freeze(r.reasons);Object.freeze(r);
  const result=Object.freeze({digest:expectedDigest,report:r});issued.add(result);return result;
 }catch{return null;}
}
/** Operator-provisioned evaluation file, not a browser upload or user metadata.
 * Recompute the entire report. A boolean labelled 'qualified' is not evidence. */
export function loadWarrenCalibration(now=Date.now()):VerifiedCalibration|null{
 const path=process.env.STRATA_WARREN_CALIBRATION_FILE,digest=process.env.STRATA_WARREN_CALIBRATION_DIGEST;
 if(!path||!digest)return null;
 // Optional evidence loading must not add filesystem access to baseline execution.
 try{const {readFileSync,statSync}=require('node:fs') as typeof import('node:fs');if(statSync(path).size>64*1024*1024)return null;return verifyCalibrationArtifact(JSON.parse(readFileSync(path,'utf8')),digest,now);}catch{return null;}
}
export function calibratedBounds(proof:VerifiedCalibration|null,rawYes:number,now:number,closeMs:number):{yesLowMicros:number;yesHighMicros:number;calibrationDigest:string}|null{
 if(!proof||!issued.has(proof)||!Number.isFinite(rawYes)||rawYes<=0||rawYes>=1||!Number.isSafeInteger(closeMs)||closeMs-now<5000||now<proof.report.validationEndMs||now-proof.report.validationEndMs>7*86400000)return null;
 const b=proof.report.bins[horizon(closeMs-now)*10+bucket(rawYes)];if(!b||b.trainingCount<30||b.validationCount<30||b.validationRate===null||Math.abs(b.probability-b.validationRate)>.10)return null;
 return {yesLowMicros:Math.floor(b.low*1e6),yesHighMicros:Math.ceil(b.high*1e6),calibrationDigest:proof.digest};
}
