// Champion opposite-side candidate for no-order evaluation. Never imported by a worker.
// A complete account-scoped export must already be joined by release, source and intent.
// Keep the source direction: only the chosen PURCHASE side is switched.
import {planV13IocEntry} from '../../artifacts/api-server/src/lib/v13ExecutionPlanner';
import {observeOpposite} from '../../artifacts/api-server/src/lib/v13-production/oppositeObservation';
import {batch, columns, upperCost} from './replay';

type Gate = 'PROVEN_NOT_POSTED'|'POST_ATTEMPT'|'UNKNOWN'|'ORIGINAL_PASS'|'ORIGINAL_REFUSAL';
type Phase = 'PRE_SUBMISSION'|'HISTORICAL_PROXY';
type Side = 'YES'|'NO';
type Frame = {
  status:'OBSERVED'; origin:'FINAL_MARKET_READ'; start:number; returned:number;
  yesAsk:number; noAsk:number; yesBids:[number,number][]; noBids:[number,number][];
  yesLevels:number; noLevels:number; truncated:boolean;
};
type Input = {
  ticker:string; evaluatedMs:number; gate:Gate; admissionMs:number|null;
  originalAsk:number|null; final:Frame|null;
  observation?: NonNullable<ReturnType<typeof observeOpposite>>;
};
const valid=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>0;
function check(x:unknown,reason:string):asserts x {if(!x)throw Error(reason);}
function exact(x:unknown,fields:string){
  check(x!==null&&typeof x==='object'&&!Array.isArray(x)&&
    Object.keys(x).sort().join(' ')===fields.split(' ').sort().join(' '),'extra_or_missing_fields');
}
function validateGate(x:unknown,phase:Phase):asserts x is Input {
  const linked=!!x&&typeof x==='object'&&Object.hasOwn(x,'observation');
  exact(x,'ticker evaluatedMs gate admissionMs originalAsk final'+(linked?' observation':''));
  const g=x as Input;
  const labels=phase==='PRE_SUBMISSION'?['ORIGINAL_PASS','ORIGINAL_REFUSAL','UNKNOWN']:
    ['PROVEN_NOT_POSTED','POST_ATTEMPT','UNKNOWN'];
  check(labels.includes(g.gate),'unknown_gate');
  check(g.admissionMs===null||valid(g.admissionMs),'admission');
  check(g.originalAsk===null||(valid(g.originalAsk)&&g.originalAsk<10000),'original_ask');
  if(g.gate==='ORIGINAL_PASS')check(g.final!==null&&valid(g.admissionMs)&&valid(g.originalAsk),'incomplete_check');
  if(g.gate!=='POST_ATTEMPT'&&g.gate!=='ORIGINAL_PASS')check(g.admissionMs===null&&g.final===null,'unexpected_admission');
  if(g.final===null){check(!linked,'unexpected_link');return;}
  const f=g.final;
  exact(f,'status origin start returned yesAsk noAsk yesBids noBids yesLevels noLevels truncated');
  check(f.status==='OBSERVED'&&f.origin==='FINAL_MARKET_READ'&&valid(f.start)&&valid(f.returned)&&
    f.start>=g.evaluatedMs&&f.start<=f.returned&&valid(g.admissionMs)&&f.returned<=g.admissionMs,'final_clock');
  for(const [levels,count] of [[f.yesBids,f.yesLevels],[f.noBids,f.noLevels]] as const){
    check(valid(count)&&count<=1000&&Array.isArray(levels)&&levels.length===Math.min(count,32),'level_count');
    let prev=10000;
    for(const l of levels){
      check(Array.isArray(l)&&l.length===2&&valid(l[0])&&l[0]<prev&&valid(l[1])&&l[1]<=1e9,'ladder');
      prev=l[0];
    }
  }
  check(f.truncated===(f.yesLevels>32||f.noLevels>32)&&f.yesAsk===10000-f.noBids[0]![0]&&
    f.noAsk===10000-f.yesBids[0]![0]&&f.yesAsk+f.noAsk>10000,'final_top');
}

// The original submit marker is a *retrospective* proxy for passing local checks.
// It must never be queried to select a side in real time. No ACK, fill or outcome input.
export function switchedDecisions(rows:unknown,gates:unknown){
  return evaluate(rows,gates,'HISTORICAL_PROXY');
}

// Prospective paper choice. This interface takes no submit, ACK, fill or outcome flags.
// The decision clock is the instant the original local checks finished.
export function switchBeforeSubmission(rows:unknown,checks:unknown){
  return evaluate(rows,checks,'PRE_SUBMISSION');
}

function evaluate(rows:unknown,gates:unknown,phase:Phase){
  check(Array.isArray(rows)&&rows.length<=1000,'row_count');
  const inputs=rows.map(r=>{
    if(Array.isArray(r))return {values:r,expectedJoin:null};
    exact(r,'values expectedJoin');
    check(typeof r.expectedJoin==='string'&&/^[0-9a-f]{64}$/.test(r.expectedJoin),'invalid_join');
    return {values:r.values,expectedJoin:r.expectedJoin as string};
  });
  const prepared=batch(inputs.map(i=>i.values));
  check(Array.isArray(gates)&&gates.length===prepared.length,'gate_count');
  const seen=new Set<string>();
  return prepared.map((v,i)=>{
    const g:unknown=gates[i];validateGate(g,phase);
    check(g.ticker===v.ticker&&g.evaluatedMs===v.evaluatedMs&&!seen.has(g.ticker),'gate_identity');
    seen.add(g.ticker);
    const r=inputs[i]!.values as unknown[];
    const number=(k:typeof columns[number])=>r[columns.indexOf(k)] as number;
    // No loose book or local-pass bit can produce an opposite decision. The
    // retained observer checksum is independent of the prepared export's join.
    if(g.final!==null){
      check(g.observation&&g.admissionMs!==null&&inputs[i]!.expectedJoin,'unbound_frame');
      const actual=g.observation;
      exact(actual,'kind side admissionMs limitTicks originalAsk checksum executionAuthority');
      const expected=observeOpposite(inputs[i]!.expectedJoin,v.ticker,v.evaluatedMs,v.original.side,
        g.admissionMs,number('limit'),g.final);
      check(expected!==null&&Object.entries(expected).every(([k,value])=>
        actual[k as keyof typeof actual]===value),'mismatched_frame');
    }
    const side:Side=v.observedDirection==='UP'?'NO':'YES';
    const reversedDirection=side==='YES'?'UP':'DOWN';
    const rev=v.reversed;
    check(rev.side===side&&v.original.side!==side,'direction');
    const info={phase,ticker:v.ticker,evaluatedMs:v.evaluatedMs,observed:v.observedDirection,
      originalSide:v.original.side,comparisonSide:side,gate:g.gate,
      executionAuthority:'NONE',executionVerified:false,oppositeFill:'UNKNOWN'} as const;
    const skip=(reason:string)=>({...info,reason,selectedSide:null,snapshotSide:null,snapshotDebitMicros:null,finalDebitMicros:null});
    if(g.gate!=='POST_ATTEMPT'&&g.gate!=='ORIGINAL_PASS')return skip(g.gate==='UNKNOWN'?'missing_original_decision':'original_refusal');
    if(v.original.screenStatus!=='snapshot_only')return skip('original_screen_failed');
    if(rev.screenStatus!=='snapshot_only')return skip(rev.screenStatus);
    const choice={...info,snapshotSide:side,
      quantity:v.quantity,snapshotDebitMicros:rev.debitMicros,limitTicks:rev.ceiling};
    const unknown=(reason:string)=>phase==='PRE_SUBMISSION'?skip(reason):({...choice,selectedSide:null,reason,finalDebitMicros:null});
    const at=g.admissionMs;
    if(at===null)return unknown('missing_admission_time');
    check(at>=Math.max(number('preparedMs'),number('feeMs')),'admission_order');
    if(at>=number('closeMs')||at-v.evaluatedMs+Math.max(number('btcAge'),number('receiveAge'))>3000||
       at-v.evaluatedMs+number('marketAge')>number('maxQuoteAge')||at-number('feeMs')>number('maxFeeAge'))
      return unknown('source_or_fee_expired');
    if(g.originalAsk!==null&&g.originalAsk>v.original.ceiling)return unknown('original_price_conflict');
    // A positive spread can rule a price out. It cannot prove a fill or recover a missing ask.
    if(g.originalAsk!==null&&10000-g.originalAsk>=rev.ceiling)return unknown('incompatible_with_positive_spread');
    const f=g.final;
    if(!f)return unknown('missing_final_pair');
    if(f.start<number('preparedMs')||at-f.start>number('maxQuoteAge'))return unknown('stale_final');
    const original=v.original.side==='YES'?f.yesAsk:f.noAsk;
    if(original>v.original.ceiling||g.originalAsk!==original)return unknown('original_price_conflict');
    const originalLevels=v.original.side==='YES'?f.noBids:f.yesBids;
    const originalDepth=originalLevels.reduce((sum,[p,n])=>sum+(10000-p<=v.original.ceiling?n:0),0);
    if(originalDepth<100*v.quantity)return unknown('original_depth_unproven');
    const ask=side==='YES'?f.yesAsk:f.noAsk;
    if(ask>rev.ceiling)return unknown('reverse_price_refused');
    const levels=side==='YES'?f.noBids:f.yesBids;
    const cash=number('cashBudgetCents')*10000;
    const cost=(price:number)=>upperCost(price,v.quantity,r[columns.indexOf('model')]==='DIRECT_CENTICENT_FRAGMENTS_V1');
    // The pure IOC planner receives the already intersected price bound, not an authorization.
    // Keep the whole original quantity. No synthetic class or fee approval is constructed.
    const plan=planV13IocEntry({
      signal:r[columns.indexOf('signal')] as 'SCOUT'|'CONFIRM',direction:reversedDirection,
      referenceOffer:rev.ceiling/10000,maxStakeCents:number('stakeCents'),maxContracts:v.quantity,
      bestAskDollars:(ask/10000).toFixed(4),
      askLevels:levels.map(([p,n])=>({priceDollars:((10000-p)/10000).toFixed(4),availableContracts:(n/100).toFixed(2)})),
      maxContractsAtLimit:(p,d)=>d!==reversedDirection?null:
        cost(Math.round(Number(p)*10000)).debitMicros<=cash?v.quantity:0
    });
    if(!plan.ok||plan.plan.contracts!==v.quantity)return unknown('uncertain_depth_or_budget');
    const ticks=Math.round(plan.plan.limitPrice*10000),debit=cost(ticks);
    if(ticks>rev.ceiling||debit.grossMicros>number('stakeCents')*10000||debit.debitMicros>cash)
      return unknown('reverse_limit_or_cash');
    return {...choice,selectedSide:side,selectedDirection:reversedDirection,reason:'paper_depth_only',finalLimitTicks:ticks,finalDebitMicros:debit.debitMicros};
  });
}
