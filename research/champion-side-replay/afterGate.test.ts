import assert from 'node:assert/strict';
import test from 'node:test';
import {observeOpposite} from '../../artifacts/api-server/src/lib/v13-production/oppositeObservation';
import {columns} from './replay';
import {switchedDecisions,switchBeforeSubmission} from './afterGate';

const ticker='KXBTC15M-26JAN011230-30';
const seed=[ticker,1000000,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
 1000110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
 'standard-quadratic-0.07-v1',114,180,161,1600000,1000060,5000,5000];
const down={btc:978,previousBuffer:2,velocity:-4,signal:'CONFIRM',direction:'DOWN',side:'NO',
  yesAsk:5300,noAsk:4900,entryAsk:4900,limit:5300,bid:4800,ask:5000};
const row=(p:Record<string,unknown>)=>columns.map((k,i)=>Object.hasOwn(p,k)?p[k]:seed[i]);
const book={origin:'FINAL_MARKET_READ',status:'OBSERVED',start:1000200,returned:1000230,
 yesAsk:5200,noAsk:5000,yesLevels:1,noLevels:1,truncated:false,yesBids:[[5000,3700]],noBids:[[4800,3700]]};
const gate={ticker,evaluatedMs:1000000,gate:'POST_ATTEMPT',admissionMs:1000300,originalAsk:5200,final:book};
// Standalone planner tests. Bind synthetic frames at creation. The capture
// integration below tests mismatches without ever recomputing a passed marker.
const join='4'.repeat(64);
function linked(r:Record<string,unknown>,g:Record<string,unknown>){
 const frame=g.final as typeof book|null;
 if(!frame)return g;
 const s=r.side==='NO'?'NO':'YES';
 const observation=observeOpposite(join,ticker,1000000,s,g.admissionMs as number,
   Number(r.limit??5200),frame as unknown as Parameters<typeof observeOpposite>[6]);
 return {...g,observation};
}
const scoped=(values:unknown[])=>({values,expectedJoin:join});
const result=(r={},g={})=>switchedDecisions([scoped(row(r))],[linked(r,{...gate,...g})])[0]!;
test('UP becomes NO and DOWN becomes YES after original local checks',()=>{
 for(const [terms,receipt,observed,paper] of [[{},gate,'UP','NO'],[down,{...gate,originalAsk:5000},'DOWN','YES']] as const){
  const v=result(terms,receipt);
  assert.equal(v.observed,observed);assert.equal(v.selectedSide,paper);
  assert.equal(v.executionAuthority,'NONE');assert.equal(v.executionVerified,false);
  assert.equal(v.reason,'paper_depth_only');assert.equal(v.oppositeFill,'UNKNOWN');
  assert.equal(v.finalDebitMicros,observed==='UP'?19147500:19886500);
 }
});
test('all original local refusals stay out even if the opposite price fits',()=>{
 for(const g of ['PROVEN_NOT_POSTED','UNKNOWN']){
  const v=result({},{gate:g,final:null,admissionMs:null});
  assert.equal(v.selectedSide,null);assert.equal(v.finalDebitMicros,null);
  assert.equal(v.snapshotDebitMicros,null);
 }
 assert.throws(()=>result({},{gate:'PROVEN_NOT_POSTED'}),/unexpected_admission/);
});
test('no filter on ACK, fill, zero, settlement or profit, and no duplicate observations',()=>{
 for(const field of ['filled','terminalZero','ack','outcome','settlement','net'])
  assert.throws(()=>result({},{[field]:true}),/fields/);
 for(const g of ['FILLED','TERMINAL_ZERO','CANCELLED'])assert.throws(()=>result({},{gate:g}),/unknown_gate/);
 assert.throws(()=>switchedDecisions([seed,seed],[gate,gate]),/duplicate/);
 assert.throws(()=>switchedDecisions([seed],[]),/gate_count/);
 assert.throws(()=>result({},{ticker:ticker+'X'}),/gate_identity/);
 assert.throws(()=>result({},{evaluatedMs:1000001}),/gate_identity/);
});
test('no carry forward of preparation quotes or unobserved liquidity into final',()=>{
 const v=result({},{final:null});assert.equal(v.reason,'missing_final_pair');
 assert.equal(v.finalDebitMicros,null);assert.equal(v.selectedSide,null);assert.equal(v.snapshotSide,'NO');
 assert.equal(result({},{admissionMs:null,final:null}).reason,'missing_admission_time');
 assert.equal(result({},{originalAsk:4800,final:null}).reason,'incompatible_with_positive_spread');
 assert.equal(result({},{originalAsk:5300,final:null}).reason,'original_price_conflict');
 assert.equal(result({},{originalAsk:null}).reason,'original_price_conflict');
});
test('uses the opposing ladder and full quantity, preserving class, spread and fee-inclusive cash',()=>{
 const quote=(p:number,n=3700)=>({...book,noAsk:p,yesBids:[[10000-p,n]]});
 assert.equal(result({},{final:quote(5200)}).reason,'paper_depth_only');
 assert.equal(result({},{final:quote(5201)}).reason,'reverse_price_refused');
 assert.equal(result({},{final:quote(5000,3699)}).reason,'uncertain_depth_or_budget');
 const levels={...book,yesBids:[[5000,3699],[4800,1]],yesLevels:2};
 assert.equal(result({},{final:levels}).finalDebitMicros,19886500);
 assert.equal(result({cashBudgetCents:1988,ask:5000,bid:4900},{final:levels}).reason,'uncertain_depth_or_budget');
 assert.equal(result({cashBudgetCents:1989},{final:levels}).reason,'paper_depth_only');
 assert.equal(result({...down,bid:4700},{originalAsk:5000}).reason,'over_budget');
 assert.equal(result({noAsk:5300}).reason,'signal_above_class');
 assert.equal(result({bid:4700}).reason,'above_sealed_limit');
 assert.equal(result({classBound:false}).reason,'above_reference');
});
test('refuses an inconsistent, incomplete, stale or future book',()=>{
 for(const extra of [{status:'UNAVAILABLE'},{origin:'REJECTED_WS_FRAME'},{start:999999},
   {returned:1000301},{yesLevels:2},{noAsk:4900},{yesBids:[[5000,0]]},
   {yesBids:[[5000,1],[5000,1]],yesLevels:2},{noAsk:4800,yesBids:[[5200,3700]]}])
   assert.throws(()=>result({},{final:{...book,...extra}}));
 assert.equal(result({},{final:{...book,start:1000001}}).reason,'stale_final');
 assert.equal(result({},{admissionMs:1002820}).reason,'paper_depth_only');
 assert.equal(result({},{admissionMs:1002821}).reason,'source_or_fee_expired');
 assert.equal(result({closeMs:1000300}).reason,'source_or_fee_expired');
 assert.equal(result({feeMs:995299}).reason,'source_or_fee_expired');
 assert.equal(result({feeMs:995300}).reason,'paper_depth_only');
});
test('both cash lattices remain distinct in the same reversed decision',()=>{
 const cent=result({model:'NON_DIRECT_CENT_FRAGMENTS_V1'});
 assert.equal(cent.finalDebitMicros,19150000);assert.equal(result().finalDebitMicros,19147500);
});

test('prospective selection does not require or accept an original order attempt',()=>{
 const pass={...gate,gate:'ORIGINAL_PASS'};
 const selected=switchBeforeSubmission([scoped(seed)],[linked({},pass)])[0]!;
 assert.equal(selected.selectedSide,'NO');
 assert.equal(selected.reason,'paper_depth_only');
 assert.equal(selected.phase,'PRE_SUBMISSION');
 assert.equal(selected.executionAuthority,'NONE');
 const flipped=switchBeforeSubmission([scoped(row(down))],[linked(down,{...pass,originalAsk:5000})])[0]!;
 assert.equal(flipped.selectedSide,'YES');
 assert.equal(flipped.reason,'paper_depth_only');
 assert.throws(()=>switchBeforeSubmission([seed],[gate]),/unknown_gate/);
 assert.throws(()=>switchedDecisions([seed],[pass]),/unknown_gate/);
 assert.throws(()=>switchBeforeSubmission([seed],[{...pass,final:null}]),/incomplete_check/);
 const skip=switchBeforeSubmission([seed],[{...pass,gate:'ORIGINAL_REFUSAL',admissionMs:null,final:null}])[0]!;
 assert.equal(skip.selectedSide,null);
 for(const final of [{...book,yesBids:[[5000,3699]]},{...book,noBids:[[4800,3699]]}]){
    assert.equal(switchBeforeSubmission([scoped(seed)],[linked({},{...pass,final})])[0]!.selectedSide,null);
 }
});
