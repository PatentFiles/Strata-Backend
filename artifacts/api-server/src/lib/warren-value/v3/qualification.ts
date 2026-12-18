import {WARREN_VALUE_V3 as S,WARREN_VALUE_SPEC_HASH,digest,dollars,signedDollars,hash,int,ticker,requireThat} from './spec';
import type {ExecutionMode} from './fees';
export type OutcomeRow={market:string;observedAtMs:number;closeMs:number;settledAtMs:number;
 predictedYes:number;marketYes:number;resolvedYes:boolean;sourceDigest:string;
 execution:null|{mode:ExecutionMode;side:'YES'|'NO';quantityHundredths:number;priceMicros:number;entryFeeMicros:string;
  exitPriceMicros:number|null;exitFeeMicros:string;settlementFeeMicros:string;fillAtMs:number;closedAtMs:number;
  orderEvidenceDigest:string;queueEvidenceDigest:string|null;postFillMarkoutMicros:number[];};};
export type QualificationDataset={version:'WARREN_VALUE_QUALIFICATION_DATA_V3';dataKind:'RECORDED_MARKET_OUTCOMES'|'SYNTHETIC_TEST';
 specHash:string;registeredAtMs:number;trainEndMs:number;validationEndMs:number;testEndMs:number;rows:OutcomeRow[];};
type Cell={index:number;trainingCount:number;probability:number;low:number;high:number;validationCount:number;testCount:number;};
type ExecutionResult={mode:ExecutionMode;markets:number;days:number;netMicros:string;meanNetPerContractMicros:number|null;
 dailyMeanThreeSeLowerMicros:number|null;worstDailyNetMicros:string|null;meanMarkoutMicros:number[];qualified:boolean;reasons:string[];};
export type QualificationReport={version:'WARREN_VALUE_QUALIFICATION_REPORT_V3';specHash:string;datasetDigest:string;dataKind:QualificationDataset['dataKind'];
 registeredAtMs:number;trainEndMs:number;validationEndMs:number;testEndMs:number;qualified:boolean;reasons:string[];
 trainingMarkets:number;validationMarkets:number;testMarkets:number;trainingDays:number;validationDays:number;testDays:number;
 validationBrier:number;testBrier:number;validationMarketBrier:number;testMarketBrier:number;
 validationCalibrationError:number;testCalibrationError:number;cells:Cell[];execution:ExecutionResult[];
 evidenceAuthenticity:'SOURCE_ARCHIVE_REQUIRED';executionAuthority:'NONE';profitabilityEstablished:false;};
const cell=(r:Pick<OutcomeRow,'predictedYes'|'closeMs'|'observedAtMs'>)=>{
 const remaining=r.closeMs-r.observedAtMs,h=remaining>=300000?0:remaining>=60000?1:remaining>=10000?2:3;
 return h*10+Math.min(9,Math.floor(r.predictedYes*10));};
const day=(at:number)=>new Date(at).toISOString().slice(0,10);
const days=(rows:OutcomeRow[])=>new Set(rows.map(r=>day(r.observedAtMs))).size;
function wilson(n:number,wins:number){if(!n)return {p:0.5,low:0,high:1};const z=1.96,p=wins/n,d=1+z*z/n,c=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;return {p,low:Math.max(0,c-r),high:Math.min(1,c+r)};}
function tradePnl(row:OutcomeRow):{net:bigint;quantity:number}{
 const e=row.execution!;const payout=e.exitPriceMicros??(row.resolvedYes===(e.side==='YES')?1000000:0);
 const gross=BigInt(payout-e.priceMicros)*BigInt(e.quantityHundredths);
 requireThat(gross%100n===0n,'execution_submicro_pnl');
 return {net:gross/100n-dollars(e.entryFeeMicros)-dollars(e.exitFeeMicros)-dollars(e.settlementFeeMicros),quantity:e.quantityHundredths};
}
/** Statistical gates are fixed before the data. Unique markets, event-time
 * chronological splits and day-level lower bounds prevent row-count inflation.
 * The receipt proves deterministic calculations, not the external authenticity
 * of an archive and never a permission to send money. */
export function evaluateQualification(d:QualificationDataset,now:number):QualificationReport{
 requireThat(d?.version==='WARREN_VALUE_QUALIFICATION_DATA_V3'&&d.specHash===WARREN_VALUE_SPEC_HASH&&
  ['RECORDED_MARKET_OUTCOMES','SYNTHETIC_TEST'].includes(d.dataKind)&&
  int(d.registeredAtMs,1)&&int(d.trainEndMs,d.registeredAtMs+1)&&int(d.validationEndMs,d.trainEndMs+S.durationMs)&&
  int(d.testEndMs,d.validationEndMs+S.durationMs,now)&&int(now,d.testEndMs)&&
  Array.isArray(d.rows)&&d.rows.length>=3&&d.rows.length<=100000,'qualification_contract_invalid');
 const seen=new Set<string>();let last=0;
 for(const r of d.rows){
  requireThat(ticker(r.market)&&!seen.has(r.market)&&hash(r.sourceDigest)&&int(r.observedAtMs,d.registeredAtMs+1)&&r.observedAtMs>=last&&
   int(r.closeMs,r.observedAtMs+1)&&r.closeMs%S.durationMs===0&&r.closeMs-r.observedAtMs<=S.durationMs&&int(r.settledAtMs,r.closeMs,d.testEndMs)&&
   Number.isFinite(r.predictedYes)&&r.predictedYes>0&&r.predictedYes<1&&Number.isFinite(r.marketYes)&&r.marketYes>0&&r.marketYes<1&&typeof r.resolvedYes==='boolean',
   'qualification_duplicate_future_or_invalid_row');seen.add(r.market);last=r.observedAtMs;
  const e=r.execution;if(e!==null){
   requireThat(e&&['IOC','POST_ONLY_GTC'].includes(e.mode)&&['YES','NO'].includes(e.side)&&int(e.quantityHundredths,1,1000000)&&
    int(e.priceMicros,1,999999)&&e.priceMicros%100===0&&int(e.fillAtMs,r.observedAtMs,r.closeMs-1)&&int(e.closedAtMs,e.fillAtMs,d.testEndMs)&&
    hash(e.orderEvidenceDigest)&&(e.exitPriceMicros===null?e.closedAtMs>=r.settledAtMs:int(e.exitPriceMicros,0,1000000)&&e.closedAtMs<=r.closeMs)&&
    (e.queueEvidenceDigest===null||hash(e.queueEvidenceDigest))&&Array.isArray(e.postFillMarkoutMicros)&&e.postFillMarkoutMicros.length===3&&
    e.postFillMarkoutMicros.every(x=>Number.isSafeInteger(x)&&x>=-1000000&&x<=1000000),'qualification_execution_invalid');
   dollars(e.entryFeeMicros);dollars(e.exitFeeMicros);dollars(e.settlementFeeMicros);
   requireThat(e.exitPriceMicros===null?e.exitFeeMicros==='0':e.settlementFeeMicros==='0','qualification_double_counted_fee');
  }
 }
 const train=d.rows.filter(r=>r.settledAtMs<=d.trainEndMs),validation=d.rows.filter(r=>r.observedAtMs>d.trainEndMs&&r.settledAtMs<=d.validationEndMs),
  test=d.rows.filter(r=>r.observedAtMs>d.validationEndMs&&r.settledAtMs<=d.testEndMs);
 requireThat(train.length&&validation.length&&test.length,'qualification_three_chronological_splits_required');
 // Labels crossing either split boundary are deliberately purged, not fitted.
 const cells:Cell[]=Array.from({length:40},(_,index)=>{const t=train.filter(r=>cell(r)===index),w=wilson(t.length,t.filter(r=>r.resolvedYes).length);
  return {index,trainingCount:t.length,probability:w.p,low:w.low,high:w.high,validationCount:validation.filter(r=>cell(r)===index).length,testCount:test.filter(r=>cell(r)===index).length};});
 const scores=(rows:OutcomeRow[])=>{let brier=0,market=0,error=0;for(const r of rows){const p=cells[cell(r)]!.probability,y=Number(r.resolvedYes);brier+=(p-y)**2;market+=(r.marketYes-y)**2;}
  for(const c of cells){const x=rows.filter(r=>cell(r)===c.index);if(x.length)error+=x.length*Math.abs(c.probability-x.filter(r=>r.resolvedYes).length/x.length);}
  return {brier:brier/rows.length,market:market/rows.length,error:error/rows.length};};
 const val=scores(validation),holdout=scores(test),reasons:string[]=[];
 if(d.dataKind!=='RECORDED_MARKET_OUTCOMES')reasons.push('synthetic_data_not_financial_evidence');
 for(const [label,rows,minimum,minimumDays] of [['training',train,S.qualification.trainingMarkets,S.qualification.trainingDays],['validation',validation,S.qualification.validationMarkets,S.qualification.validationDays],['test',test,S.qualification.testMarkets,S.qualification.testDays]] as const){
  if(rows.length<minimum)reasons.push(label+'_markets_insufficient');if(days(rows)<minimumDays)reasons.push(label+'_independent_days_insufficient');
 }
 if(val.brier>=val.market-S.qualification.minimumMarketBrierImprovement||holdout.brier>=holdout.market-S.qualification.minimumMarketBrierImprovement)reasons.push('does_not_improve_market_out_of_sample');
 if(val.error>S.qualification.maximumCalibrationError||holdout.error>S.qualification.maximumCalibrationError)reasons.push('calibration_error_excessive');
 if(now-d.testEndMs>S.qualification.maximumAgeMs)reasons.push('evidence_expired');
 if(!cells.some(c=>c.trainingCount>=30&&c.validationCount>=30&&c.testCount>=30))reasons.push('supported_probability_cells_missing');
 const execution:ExecutionResult[]=(['IOC','POST_ONLY_GTC'] as const).map(mode=>{
  const rows=test.filter(r=>r.execution?.mode===mode),grouped=new Map<string,bigint>([...new Set(test.map(r=>day(r.observedAtMs)))].map(d=>[d,0n]));let net=0n,quantity=0,mark=[0,0,0];const why:string[]=[];
  for(const row of rows){const p=tradePnl(row);net+=p.net;quantity+=p.quantity;const key=day(row.observedAtMs);grouped.set(key,(grouped.get(key)??0n)+p.net);
   row.execution!.postFillMarkoutMicros.forEach((v,i)=>{mark[i]!+=v;});
   const c=cells[cell(row)]!;if(c.trainingCount<S.qualification.minimumCellSamples||c.validationCount<30)why.push('selected_trade_in_unsupported_cell');
   if(mode==='POST_ONLY_GTC'&&!row.execution!.queueEvidenceDigest)why.push('maker_queue_evidence_missing');
  }
  const daily=[...grouped.values()].map(Number),mean=daily.length?daily.reduce((a,b)=>a+b,0)/daily.length:0;
  const variance=daily.length>1?daily.reduce((n,x)=>n+(x-mean)**2,0)/(daily.length-1):Infinity;
  // Three-standard-error day-level stress statistic, not a guaranteed 95%
  // confidence interval. Zero-trade evaluation days remain in the denominator.
  const lower=daily.length>=7?Math.floor(mean-3*Math.sqrt(variance/daily.length)):null;
  const average=quantity?Number(net)*100/quantity:null;
  if(rows.length<S.qualification.selectedMarkets)why.push('selected_execution_markets_insufficient');
  if(grouped.size<S.qualification.testDays)why.push('selected_execution_days_insufficient');
  if(lower===null||lower<=0||average===null||average<S.qualification.minimumSelectedEdgeMicros)why.push('net_edge_not_positive_under_day_stress');
  if(!rows.length||mark[1]!/rows.length<-S.minimumNetEdgeMicros)why.push('adverse_selection_excessive');
  return {mode,markets:rows.length,days:grouped.size,netMicros:String(net),meanNetPerContractMicros:average,
   dailyMeanThreeSeLowerMicros:lower,worstDailyNetMicros:daily.length?String(Math.min(...daily)):null,
   meanMarkoutMicros:mark.map(n=>rows.length?n/rows.length:0),qualified:why.length===0,reasons:[...new Set(why)]};
 });
 if(!execution.some(e=>e.qualified))reasons.push('no_execution_mode_qualified_after_costs');
 return {version:'WARREN_VALUE_QUALIFICATION_REPORT_V3',specHash:WARREN_VALUE_SPEC_HASH,datasetDigest:digest(d),dataKind:d.dataKind,
  registeredAtMs:d.registeredAtMs,trainEndMs:d.trainEndMs,validationEndMs:d.validationEndMs,testEndMs:d.testEndMs,
  qualified:reasons.length===0,reasons,trainingMarkets:train.length,validationMarkets:validation.length,testMarkets:test.length,
  trainingDays:days(train),validationDays:days(validation),testDays:days(test),validationBrier:val.brier,testBrier:holdout.brier,
  validationMarketBrier:val.market,testMarketBrier:holdout.market,validationCalibrationError:val.error,testCalibrationError:holdout.error,
  cells,execution,evidenceAuthenticity:'SOURCE_ARCHIVE_REQUIRED',executionAuthority:'NONE',profitabilityEstablished:false};
}
export type QualifiedEvidence={readonly report:QualificationReport;readonly artifactDigest:string};
const verified=new WeakSet<object>();
export const isVerifiedQualification=(value:unknown):value is QualifiedEvidence=>!!value&&typeof value==='object'&&verified.has(value);
export function verifyQualification(artifact:unknown,expectedDigest:string,now:number):QualifiedEvidence|null{
 try{requireThat(hash(expectedDigest)&&digest(artifact)===expectedDigest,'artifact_digest_mismatch');const a=artifact as {dataset:QualificationDataset;report:QualificationReport};
  const recomputed=evaluateQualification(a.dataset,now);requireThat(recomputed.qualified&&digest(recomputed)===digest(a.report),'artifact_report_unqualified_or_changed');
  for(const c of recomputed.cells)Object.freeze(c);Object.freeze(recomputed.cells);for(const e of recomputed.execution){Object.freeze(e.reasons);Object.freeze(e.meanMarkoutMicros);Object.freeze(e);}Object.freeze(recomputed.execution);Object.freeze(recomputed.reasons);Object.freeze(recomputed);
  const p=Object.freeze({report:recomputed,artifactDigest:expectedDigest});verified.add(p);return p;
 }catch{return null;}
}
export function probabilityBounds(proof:QualifiedEvidence|null,rawYes:number,atMs:number,closeMs:number){
 if(!proof||!verified.has(proof)||!Number.isFinite(rawYes)||rawYes<=0||rawYes>=1||!int(atMs,proof.report.testEndMs)||
  atMs-proof.report.testEndMs>S.qualification.maximumAgeMs||!int(closeMs,atMs+S.minimumRemainingMs))return null;
 const c=proof.report.cells[cell({predictedYes:rawYes,closeMs,observedAtMs:atMs})];
 if(!c||c.trainingCount<30||c.validationCount<30||c.testCount<30)return null;
 return {yesLowMicros:Math.floor(c.low*1e6),yesHighMicros:Math.ceil(c.high*1e6),qualificationDigest:proof.artifactDigest,
  supportedModes:proof.report.execution.filter(e=>e.qualified).map(e=>e.mode)};
}
