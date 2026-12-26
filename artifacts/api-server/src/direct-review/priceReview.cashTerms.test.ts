import assert from 'node:assert/strict';
import test from 'node:test';
import {reviewedChampionTerms} from './priceReview';
test('class successors display only approved fee-inclusive amounts',()=>{
 const terms=(x:number,c=x,a=x,legacy=false)=>reviewedChampionTerms({maxEntryStakeCents:x,maxEntryAllInCents:a,capitalLimitCents:c},legacy);
 for(const x of [500,1500,2000,2500,3000,3333,2500000]){
  assert.deepEqual(terms(x),{scoutCents:52,confirmCents:53,entryCents:x,capitalCents:x});
  assert.throws(()=>terms(x,x,x,true));
  assert.throws(()=>terms(x,x+1));
  assert.throws(()=>terms(x,x,x-1));
 }
 for(const x of [499,2500001,NaN,Infinity,2000.5])assert.throws(()=>terms(x));
 assert.deepEqual(terms(1500,4500,1500,true),terms(1500,4500));
});
