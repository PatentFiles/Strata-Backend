import assert from 'node:assert/strict';
import test from 'node:test';
import {asRecorded,opposite,policy} from './policy';
import {reviewBatch,reviewTerms} from './review';
import {observeOpposite} from '../../artifacts/api-server/src/lib/v13-production/oppositeObservation';

const ticker='KXBTC15M-26JAN011230-30';
const values=[ticker,1000000,1010,1000,-2,3,5200,4900,'SCOUT','UP','YES',5200,
 1000110,5200,3700,5000,3700,5200,37,2000,2000,'DIRECT_CENTICENT_FRAGMENTS_V1',true,
 'standard-quadratic-0.07-v1',114,180,161,1600000,1000060,5000,5000];
const termsDigest=reviewTerms.digest,expectedJoin='d'.repeat(64);
const frame:Parameters<typeof observeOpposite>[6]={status:'OBSERVED',origin:'FINAL_MARKET_READ',
 start:1000200,returned:1000230,yesAsk:5200,noAsk:5000,yesLevels:1,noLevels:1,
 truncated:false,yesBids:[[5000,3700]],noBids:[[4800,3700]]};
const fixture=(down=false)=>{
 const row=values.slice();
 if(down)row.splice(2,10,990,1000,2,-3,4900,5200,'SCOUT','DOWN','NO',5200);
 const final=down?{...frame,yesAsk:5000,noAsk:5200,yesBids:frame.noBids,noBids:frame.yesBids}:frame;
 const observation=observeOpposite(expectedJoin,ticker,1000000,down?'NO':'YES',1000300,5200,final);
 const check={ticker,evaluatedMs:1000000,originalAsk:5200,gate:'ORIGINAL_PASS',admissionMs:1000300,final,observation};
 return {termsDigest,rows:[{values:row,expectedJoin}],checks:[check]};
};
test('two observed directions remain distinct from the paper purchase',()=>{
 for(const down of [false,true]){
  const v=reviewBatch(fixture(down))[0]!;
  assert.equal(v.observed,down?'DOWN':'UP');assert.equal(v.paperSide,down?'YES':'NO');
  assert.equal(v.executionAuthority,'NONE');assert.equal(v.actualOppositeFill,'UNKNOWN');
  assert.equal(v.limitDebitMicros,19147500);
 }
});
test('an earlier definition, approval field, response or private outcome cannot select the side',()=>{
 for(const id of [null,undefined,policy(asRecorded).id,policy(opposite).id]){
  assert.throws(()=>reviewBatch({...fixture(),termsDigest:id}),/separate_terms/);
 }
 for(const name of ['approval','filled','outcome','ack','settled']){
  assert.throws(()=>reviewBatch({...fixture(),[name]:true}));
  assert.throws(()=>reviewBatch({...fixture(),checks:[{...fixture().checks[0],[name]:true}]}));
 }
 assert.throws(()=>reviewBatch({...fixture(),checks:[{...fixture().checks[0],gate:'POST_ATTEMPT'}]}),/unknown_gate/);
});
test('original refusal or unknown cannot become a comparison purchase',()=>{
 for(const gate of ['UNKNOWN','ORIGINAL_REFUSAL']){
  const checks=[{ticker,evaluatedMs:1000000,originalAsk:null,gate,admissionMs:null,final:null}];
  const v=reviewBatch({...fixture(),checks})[0]!;
  assert.equal(v.paperSide,null);assert.equal(v.limitDebitMicros,null);
 }
});
test('mismatched scope, ladder or stale current evidence cannot pass',()=>{
 const {checks,rows}=fixture();
 assert.throws(()=>reviewBatch({...fixture(),rows:[{values,expectedJoin:'c'.repeat(64)}]}),/mismatched_frame/);
 assert.throws(()=>reviewBatch({...fixture(),checks:[{...checks[0],final:{...frame,yesBids:[[5000,3701]]}}]}));
 assert.throws(()=>reviewBatch({termsDigest,checks:[...checks,...checks],rows:[...rows,...rows]}));
 const late=values.slice();late[25]=2800;
 assert.equal(reviewBatch({...fixture(),rows:[{values:late,expectedJoin}]})[0]!.paperSide,null);
});
