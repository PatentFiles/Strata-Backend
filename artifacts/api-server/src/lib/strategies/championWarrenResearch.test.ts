import test from 'node:test';
import assert from 'node:assert/strict';
import {ChampionWarrenResearch} from './championWarrenResearch';
import type {WarrenObservation} from './warrenBuffett';
const open=Date.parse('2026-11-27T00:00:00Z');
const market='KXBTC15M-COMBINED-FIXTURE';
const obs=(i:number,d:number,override:Partial<WarrenObservation>={}):WarrenObservation=>{
 const nowMs=open+10000+i*2500;
 return {market,target:100000,btc:100000+d,openMs:open,closeMs:open+900000,nowMs,providerAtMs:nowMs-100,receivedAtMs:nowMs-50,marketObservedAtMs:nowMs,...override};
};
const quote=(o:WarrenObservation,price=.52)=>({market:o.market,requestStartedAtMs:o.nowMs,receivedAtMs:o.nowMs+40,upOffer:price,downOffer:price});
const run=(e:ChampionWarrenResearch,values:number[])=>values.map((d,i)=>e.observe(obs(i,d))).at(-1);
for(const sign of [-1,1]){
 test('persistent delayed entry requires a full second of continuing separation '+sign,()=>{
  const e=new ChampionWarrenResearch('COMBINED',{persistentDelayed:true,includeExpiryReceipt:true});
  assert.equal(run(e,[-sign,3*sign,10*sign])?.reason,'AWAITING_PERSISTENT_SEPARATION');
  const at=obs(2,10*sign);
  const next=(ms:number,d:number)=>obs(2,d*sign,{nowMs:at.nowMs+ms,providerAtMs:at.providerAtMs+ms,
   receivedAtMs:at.receivedAtMs+ms,marketObservedAtMs:at.nowMs+ms});
  assert.equal(e.observe(next(999,10)).status,'NO_CANDIDATE');
  assert.equal(e.observe(next(1000,11)).status,'BOOK_REQUIRED');
  const last=next(1000,11),result=e.price(quote(last),last.nowMs+40);
  assert.equal(result.status,'SHADOW_MATCH');assert.equal(result.lane,'WARREN_DELAYED');
  assert.equal(result.expiresAtMs,obs(1,3*sign).nowMs+15000);
  assert.equal(result.executionAuthority,'NONE');
 });
}
test('contraction, out-of-band ticks, and target recross interrupt confirmation',()=>{
 for(const values of [[-1,3,11,10],[-1,3,10,17,12],[-1,3,10,-2,-10],[-1,3,10,21]]){
  const e=new ChampionWarrenResearch('COMBINED',{persistentDelayed:true});
  assert.equal(run(e,values)?.reason,'AWAITING_PERSISTENT_SEPARATION');
 }
});
test('persistence never delays a qualifying original C52/C53 crossing',()=>{
 const e=new ChampionWarrenResearch('COMBINED',{persistentDelayed:true});
 assert.equal(run(e,[-1,10])?.status,'BOOK_REQUIRED');
 const o=obs(1,10);
 assert.equal(e.price(quote(o),o.nowMs+40).lane,'C52_C53');
});
test('immediate Champion keeps priority and original limit',()=>{
 const e=new ChampionWarrenResearch(),o=obs(1,10);
 assert.equal(run(e,[-1,10])?.status,'BOOK_REQUIRED');
 assert.deepEqual(e.price(quote(o),o.nowMs+50),{status:'SHADOW_MATCH',market,lane:'C52_C53',signal:'SCOUT',direction:'UP',offer:.52,executionAuthority:'NONE'});
 assert.equal(e.price(quote(o),o.nowMs+60).status,'NO_CANDIDATE');
 assert.equal(e.observe(obs(2,-11)).status,'DUPLICATE');
});
for(const values of [[-1,3,10],[1,-3,-10]]){
 test('same-direction delayed fallback '+values.join(','),()=>{
  const e=new ChampionWarrenResearch(),o=obs(2,values[2]!);
  assert.equal(run(e,values)?.status,'BOOK_REQUIRED');
  const r=e.price(quote(o),o.nowMs+50);
  assert.equal(r.lane,'WARREN_DELAYED'); assert.equal(r.direction,values[2]!>0?'UP':'DOWN'); assert.equal(r.executionAuthority,'NONE');
  assert.equal(e.observe(obs(3,-values[2]!)).status,'DUPLICATE');
 });
}
test('Warren confirm uses the existing 53-cent ceiling',()=>{
 const e=new ChampionWarrenResearch(),o=obs(2,21);
 assert.equal(run(e,[-1,17,21])?.status,'BOOK_REQUIRED');
 const r=e.price(quote(o,.53),o.nowMs+50);
 assert.equal(r.signal,'CONFIRM');assert.equal(r.lane,'WARREN_DELAYED');
});
for(const [values,overshoot] of [[[-1,10],.5201],[[-1,3,10],.5201],[[-1,17,21],.5301]] as const){
 test('refuse above established cap '+values.join(','),()=>{
  const e=new ChampionWarrenResearch(),o=obs(values.length-1,values.at(-1)!);
  assert.equal(run(e,[...values])?.status,'BOOK_REQUIRED');
  assert.equal(e.price(quote(o,overshoot),o.nowMs+50).status,'PRICE_REJECTED');
 });
}
test('above-cap immediate attempt does not count nor block a later fresh delayed check',()=>{
 const e=new ChampionWarrenResearch(),p=obs(1,10),o=obs(2,12);run(e,[-1,10]);
 assert.equal(e.price(quote(p,.53),p.nowMs+50).status,'PRICE_REJECTED');
 assert.equal(e.observe(o).status,'BOOK_REQUIRED');
 assert.equal(e.price(quote(o),o.nowMs+50).lane,'WARREN_DELAYED');
});
test('wrong market, early request, late receipt and stale reference all fail closed',()=>{
 const o=obs(2,10),q=quote(o);
 for(const [patch,delta] of [[{market:'KXBTC15M-OTHER'},50],[{requestStartedAtMs:o.nowMs-1},50],[{receivedAtMs:o.nowMs+51},50],[{},4901]] as const){
  const e=new ChampionWarrenResearch();run(e,[-1,3,10]);
  assert.equal(e.price({...q,...patch},o.nowMs+delta).status,'BOOK_INVALID');
  assert.equal(e.price(q,o.nowMs+50).status,'NO_CANDIDATE');
 }
});
test('feed gap and market rollover cannot inherit a confirmation',()=>{
 const e=new ChampionWarrenResearch();run(e,[-1,3]);const n=obs(4,10);
 assert.equal(e.observe(n).status,'NO_CANDIDATE');
 assert.equal(e.observe(obs(5,12,{market:'KXBTC15M-NEXT'})).status,'NO_CANDIDATE');
});
test('new market qualifies independently once prior market closes',()=>{
 const e=new ChampionWarrenResearch(),old=obs(1,10);run(e,[-1,10]);
 assert.equal(e.price(quote(old),old.nowMs+50).status,'SHADOW_MATCH');
 const next=(i:number,b:number)=>{
  const a=obs(i,b);
  return {...a,market:'KXBTC15M-NEXT',openMs:a.openMs+900000,closeMs:a.closeMs+900000,
   nowMs:a.nowMs+900000,providerAtMs:a.providerAtMs+900000,receivedAtMs:a.receivedAtMs+900000,marketObservedAtMs:a.marketObservedAtMs+900000};
 };
 e.observe(next(0,-1));const o=next(1,10);
 assert.equal(e.observe(o).status,'BOOK_REQUIRED');
 assert.equal(e.price(quote(o),o.nowMs+50).status,'SHADOW_MATCH');
});
test('missing book reports route and consumes a pending price request',()=>{const e=new ChampionWarrenResearch(),o=obs(2,10); assert.deepEqual(run(e,[-1,3,10])?.candidates,['WARREN_DELAYED']); assert.deepEqual(e.price(null,o.nowMs+50),{status:'BOOK_INVALID',market,lane:'WARREN_DELAYED',reason:'BOOK_MISSING',executionAuthority:'NONE'}); assert.equal(e.price(quote(o),o.nowMs+60).status,'NO_CANDIDATE');});

test('whole-market baseline distinguishes a genuinely added market from an earlier replacement',()=>{
 const evaluate=(values:number[])=>{
  const baseline=new ChampionWarrenResearch('CHAMPION_ONLY'),combined=new ChampionWarrenResearch();
  let baselineFirst:string|undefined,combinedFirst:string|undefined;
  values.forEach((d,i)=>{
   const o=obs(i,d),b=baseline.observe(o),w=combined.observe(o);
   const shared=b.status==='BOOK_REQUIRED'||w.status==='BOOK_REQUIRED'?Object.freeze(quote(o)):null;
   if(b.status==='BOOK_REQUIRED')baselineFirst??=baseline.price(shared,o.nowMs+50).lane;
   if(w.status==='BOOK_REQUIRED')combinedFirst??=combined.price(shared,o.nowMs+50).lane;
  });
  return {baselineFirst,combinedFirst};
 };
 assert.deepEqual(evaluate([-1,3,10,12]),{baselineFirst:undefined,combinedFirst:'WARREN_DELAYED'});
 assert.deepEqual(evaluate([-1,3,10,-11]),{baselineFirst:'C52_C53',combinedFirst:'WARREN_DELAYED'});
 assert.deepEqual(evaluate([-1,10,12]),{baselineFirst:'C52_C53',combinedFirst:'C52_C53'});
});
