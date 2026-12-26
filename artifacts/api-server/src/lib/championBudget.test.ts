import test from 'node:test';
import assert from 'node:assert/strict';
import {championBudget,championCashTerms,type ClassExecutionCeiling} from './v13ClassIocTerms';
test('approved all-in cents bind stake, capital and fee-inclusive ceiling',()=>{
 for(const x of [500,1500,2000,2500,3000,3333,2500000]){
  assert.equal(championCashTerms(x,x,x),true);
  assert.equal(championCashTerms(x,x+1,x),false);
  assert.equal(championCashTerms(x,x,x+1),false);
  assert.equal(championBudget({approvedCashCents:x} as ClassExecutionCeiling),x);
 }
 for(const x of [0,499,2500001,NaN,Infinity,2000.1])assert.throws(()=>championBudget({approvedCashCents:x} as ClassExecutionCeiling));
 assert.equal(championBudget(undefined),1500);
});