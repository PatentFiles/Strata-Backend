import {digest,hash,int,requireThat,WARREN_VALUE_SPEC_HASH} from './spec';
export type TimingPoint={stage:'REFERENCE_RECEIVED'|'DECISION'|'PREPARED'|'FINAL_CHECK'|'WIRE_STARTED'|'ACK'|'FIRST_FILL'|'TERMINAL'|'RECONCILED';atMs:number;monotonicMs:number;};
export type ExecutionTrace={version:'WV3_EXECUTION_TRACE';specHash:string;clientOrderId:string;decisionDigest:string;mode:'IOC'|'POST_ONLY_GTC';
 side:'YES'|'NO';priceMicros:number;points:TimingPoint[];futureBids:{observedAtMs:number;bidMicros:number;bookDigest:string}[];};
/** Markout is an observation, never a fill. Missing horizon data stays null.
 * Wall clocks cannot reorder stages; monotonic durations reveal hidden delay.
 * First quote at/after each prespecified horizon only, with bounded staleness. */
export function executionDiagnostics(t:ExecutionTrace){
 requireThat(t.version==='WV3_EXECUTION_TRACE'&&t.specHash===WARREN_VALUE_SPEC_HASH&&hash(t.decisionDigest)&&
  /^wv3-[a-f0-9-]{36}$/.test(t.clientOrderId)&&['IOC','POST_ONLY_GTC'].includes(t.mode)&&['YES','NO'].includes(t.side)&&
  int(t.priceMicros,100,999900)&&t.points.length>0&&t.points.length<=9&&t.futureBids.length<=10000,'trace_invalid');
 const stages=['REFERENCE_RECEIVED','DECISION','PREPARED','FINAL_CHECK','WIRE_STARTED','ACK','FIRST_FILL','TERMINAL','RECONCILED'];let previous=-1,mono=-1,wall=-1;
 for(const p of t.points){const index=stages.indexOf(p.stage);requireThat(index>previous&&int(p.atMs,Math.max(1,wall))&&Number.isFinite(p.monotonicMs)&&p.monotonicMs>=mono,'trace_stage_clock_invalid');
  if(mono>=0)requireThat(Math.abs((p.atMs-wall)-(p.monotonicMs-mono))<=250,'trace_clock_jump');previous=index;wall=p.atMs;mono=p.monotonicMs;}
 let at=0;for(const q of t.futureBids){requireThat(int(q.observedAtMs,at+1)&&int(q.bidMicros,0,1000000)&&hash(q.bookDigest),'markout_evidence_invalid');at=q.observedAtMs;}
 const point=(stage:TimingPoint['stage'])=>t.points.find(p=>p.stage===stage),span=(a:TimingPoint['stage'],b:TimingPoint['stage'])=>point(a)&&point(b)?point(b)!.monotonicMs-point(a)!.monotonicMs:null;
 const fill=point('FIRST_FILL');return {traceDigest:digest(t),mode:t.mode,decisionToFillMs:span('DECISION','FIRST_FILL'),preWireMs:span('DECISION','WIRE_STARTED'),wireToAckMs:span('WIRE_STARTED','ACK'),
  markouts:[1000,5000,30000].map(horizonMs=>{const q=fill?t.futureBids.find(q=>q.observedAtMs>=fill.atMs+horizonMs):undefined;
   return {horizonMs,priceChangeMicros:q&&q.observedAtMs<=fill!.atMs+horizonMs+1000?q.bidMicros-t.priceMicros:null};}),
  recordedFillStagePresent:!!fill,netProfitClaimed:false,executionAuthority:'NONE' as const};
}
