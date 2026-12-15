import test from 'node:test';import assert from 'node:assert/strict';
import {V13_CHAMPION_PARAMETER_SET} from "@workspace/v13-strategy";
import {assertChampionSourceReference} from "./v13-production/sourceReference";
import {DIRECT_ENTRY_CASH_RISK_VERSION,cashRiskModelFingerprint,cashRiskFeeFingerprint,planCashBoundEntry,validEntryCashRisk,samePinnedCashModel,entryFillFeeUpperMicros} from './v13EntryCashRisk';
import {prepareDirectPrecisionBounds} from './directPrecisionCashBounds';
import {DIRECT_ROUNDING_EVIDENCE_VERSION,type DirectAccountRoundingEvidence} from './strata/directAccountRoundingEvidence';
import {repriceVerifiedEntryFee} from './entryCashFeeRepricing';
import {digest} from './v13-production/types';
import type {V13VerifiedFeeEvidence} from './v13LiveMoneyEntryPreflight';
const evidence=():DirectAccountRoundingEvidence=>({version:DIRECT_ROUNDING_EVIDENCE_VERSION,accountId:'12345678-1234-1234-1234-123456789abc',subaccount:1,exchangeIndex:2,executionCredentialFingerprint:'a'.repeat(64),verificationCredentialFingerprint:'b'.repeat(64),documentationPolicyDigest:'c'.repeat(64),scopeGeneration:1,authorityIssuedAtMs:1000,authorityExpiresAtMs:100000,observedAtMs:2000,expiresAtMs:17000,balanceResponseDigest:'d'.repeat(64),keyMetadataDigest:'e'.repeat(64)});
const grid={structure:'deci_cent' as const,ranges:[{start:'0.0000',end:'1.0000',step:'0.0001'}]};
function fixture(price=.52,side:'YES'|'NO'='YES',contracts=9):V13VerifiedFeeEvidence{
 const model={version:DIRECT_ENTRY_CASH_RISK_VERSION,roundingEvidence:evidence(),marketTicker:'KXBTC15M-TEST-000',side,
 policyHash:'a'.repeat(64),artifactDigest:'b'.repeat(64),feeMetadataDigest:'c'.repeat(64),seriesDigest:'d'.repeat(64),gridDigest:digest(grid)};
 const b=prepareDirectPrecisionBounds(Array.from({length:9999},(_,i)=>i+1),side)!(price)!;
 const cashRisk={...model,gridEvidence:structuredClone(grid),modelFingerprint:cashRiskModelFingerprint(model),entryCashDebitPerContractMicros:b.cash,entryTradeFeePerContractMicros:b.trade,exitLossPerContractMicros:b.exit};
 const fee={policyVersion:'test',sourceUrl:'test',formulaVersion:'test',verifiedAtMs:2000,fingerprint:'',contracts,limitPrice:price,cashRisk,reservedEntryFeeCents:Math.ceil(b.trade*contracts/10000),reservedExitFeeCents:Math.ceil(b.exit*contracts/10000)};
 fee.fingerprint=cashRiskFeeFingerprint(fee);return fee;
}
function plan(fee:V13VerifiedFeeEvidence,budgetCents=625,levels=[{priceDollars:fee.limitPrice.toFixed(4),availableContracts:'100'}],stake=500){return planCashBoundEntry({signal:'SCOUT',direction:fee.cashRisk!.side==='YES'?'UP':'DOWN',referenceOffer:.60,maxStakeCents:stake,bestAskDollars:levels[0]!.priceDollars,askLevels:levels,fee,budgetCents});}
test('conditional direct model requests9/11 without changing gross or risk limits',()=>{
 for(const side of ['YES','NO'] as const)for(const [price,count,allin] of [[.52,9,511],[.43,11,526]]){const fee=fixture(price,side,count),original=structuredClone(fee);assert.ok(validEntryCashRisk(fee));const r=plan(fee);assert.ok(r.ok);if(!r.ok)continue;assert.equal(r.plan.contracts,count);assert.equal(r.cashRisk.version,DIRECT_ENTRY_CASH_RISK_VERSION);assert.equal(r.cashRisk.plannedAllInCents,allin);assert.ok(r.plan.worstCaseGrossCents<=500);assert.deepEqual(fee,original);}
});
test('cash bound varies by selected limit and maximizes count over real depth',()=>{
 const fee=fixture(.43);const r=plan(fee,625,[{priceDollars:'0.4300',availableContracts:'1'},{priceDollars:'0.5200',availableContracts:'100'}]);assert.ok(r.ok);if(!r.ok)return;assert.equal(r.plan.contracts,9);assert.equal(r.plan.limitPrice,.52);assert.equal(r.feeEvidence.cashRisk!.entryCashDebitPerContractMicros,540000);
});
test('a high-price original basis does not reject an affordable lower-price candidate',()=>{
 const r=plan(fixture(.52),50,[{priceDollars:'0.4300',availableContracts:'100'}]);assert.ok(r.ok);if(r.ok){assert.equal(r.plan.contracts,1);assert.equal(r.cashRisk.plannedAllInCents,48);}
});
test('risk and shallow depth can still reduce size; no target top-up',()=>{
 const r=plan(fixture(),200);assert.ok(r.ok&&r.plan.contracts===3);
 const s=plan(fixture(),625,[{priceDollars:'0.5200',availableContracts:'2.99'}]);assert.ok(s.ok&&s.plan.contracts===2);
 const h=plan(fixture(),625,[{priceDollars:'0.5200',availableContracts:'100'}],100);assert.ok(h.ok&&h.plan.contracts===1);
});
test('missing/wrong evidence, modified grid, under-reserved basis rejected',()=>{
 for(const mutate of [(f:any)=>delete f.cashRisk.roundingEvidence,(f:any)=>f.cashRisk.roundingEvidence.subaccount=0,(f:any)=>f.cashRisk.gridEvidence.ranges[0].step='0.0100',(f:any)=>f.cashRisk.entryCashDebitPerContractMicros=10000]){
 const fee=fixture();mutate(fee);fee.cashRisk!.modelFingerprint=cashRiskModelFingerprint(fee.cashRisk!);fee.fingerprint=cashRiskFeeFingerprint(fee);assert.equal(plan(fee).ok,false);}
});
test('new observation preserves pin but account/key/authority change does not',()=>{
 const a=fixture(),b=fixture(.49);b.cashRisk!.roundingEvidence!.observedAtMs=3000;b.cashRisk!.roundingEvidence!.expiresAtMs=18000;b.cashRisk!.roundingEvidence!.balanceResponseDigest='f'.repeat(64);b.cashRisk!.modelFingerprint=cashRiskModelFingerprint(b.cashRisk!);b.fingerprint=cashRiskFeeFingerprint(b);assert.equal(samePinnedCashModel(a,b),true);
 const c=fixture(.49);c.cashRisk!.roundingEvidence!.scopeGeneration=2;c.cashRisk!.modelFingerprint=cashRiskModelFingerprint(c.cashRisk!);c.fingerprint=cashRiskFeeFingerprint(c);assert.equal(samePinnedCashModel(a,c),false);
 assert.equal(samePinnedCashModel(fixture(.43),fixture(.52)),false);
});
test('repricing preserves independent authority times and computes exact changed price bounds',()=>{
 const old=fixture(.43);const fresh=repriceVerifiedEntryFee(old,grid,9,.52)!;assert.ok(fresh);assert.equal(fresh.cashRisk!.entryCashDebitPerContractMicros,540000);assert.deepEqual(fresh.cashRisk!.roundingEvidence,old.cashRisk!.roundingEvidence);assert.equal(fresh.verifiedAtMs,old.verifiedAtMs);
});
test('actual fill checker follows pinned quantum, not a new default',()=>{
 const fee=fixture();assert.equal(entryFillFeeUpperMicros(fee,1n,520000),200n);assert.equal(entryFillFeeUpperMicros(fee,900n,520000),157300n);assert.equal(entryFillFeeUpperMicros(fee,901n,520000),null);
});

test('same-price fresh cash under-reservation cannot pass pinned comparison',()=>{
 const pinned=fixture(),fresh=fixture();fresh.cashRisk!.entryCashDebitPerContractMicros=530000;fresh.fingerprint=cashRiskFeeFingerprint(fresh);assert.ok(validEntryCashRisk(fresh));assert.equal(samePinnedCashModel(pinned,fresh),false);
});

test('lower-price fresh or pinned direct under-reservation fails exact grid recomputation',()=>{
 const pinned=fixture(),fresh=fixture(.49);fresh.cashRisk!.entryCashDebitPerContractMicros=10000;fresh.fingerprint=cashRiskFeeFingerprint(fresh);assert.ok(validEntryCashRisk(fresh));assert.equal(samePinnedCashModel(pinned,fresh),false);
 const bad=fixture();bad.cashRisk!.entryCashDebitPerContractMicros=530000;bad.fingerprint=cashRiskFeeFingerprint(bad);assert.equal(samePinnedCashModel(bad,fixture(.49)),false);
});
test('direct planner matches independent maximal-count search across prices, depth and budgets',()=>{
 const fee=fixture(.1),limits=[.1,.43,.52];
 const b=prepareDirectPrecisionBounds(Array.from({length:9999},(_,i)=>i+1),'YES')!;
 for(const firstDepth of [0.5,2,20])for(const budget of [50,200,625]){
 const levels=limits.map((p,i)=>({priceDollars:p.toFixed(4),availableContracts:String(i===0?firstDepth:5)}));
 let expected=0,depth=0;
 for(let i=0;i<limits.length;i++){depth+=Number(levels[i]!.availableContracts);const p=limits[i]!,v=b(p)!;
 for(let n=1;n<=Math.floor(depth);n++)if(n*p<=5+1e-12&&Math.ceil(v.cash*n/10000)+Math.ceil(v.exit*n/10000)<=budget)expected=Math.max(expected,n);
 }
 const actual=plan(fee,budget,levels);assert.equal(actual.ok?actual.plan.contracts:0,expected);
 }
});

test('qualified NO reference uses exact direct-precision bound or falls back to the affordable 48-cent plan',()=>{
 const input={signal:'SCOUT' as const,direction:'DOWN' as const,referenceOffer:.49,maxStakeCents:500,bestAskDollars:'0.4800',
  askLevels:[{priceDollars:'0.4800',availableContracts:'3.00'},{priceDollars:'0.4900',availableContracts:'0.01'}],
  fee:fixture(.48,'NO',3),budgetCents:625};
 const baseline=planCashBoundEntry(input),wide=planCashBoundEntry({...input,retainQualifiedReference:true});
 assert.ok(baseline.ok&&wide.ok);assert.equal(baseline.plan.limitPrice,.48);assert.equal(wide.plan.limitPrice,.49);
 assert.equal(wide.plan.contracts,3);assert.ok(wide.cashRisk.plannedAllInCents>baseline.cashRisk.plannedAllInCents);
 const narrow=planCashBoundEntry({...input,retainQualifiedReference:true,budgetCents:baseline.cashRisk.plannedAllInCents});
 assert.ok(narrow.ok);assert.equal(narrow.plan.contracts,3);assert.equal(narrow.plan.limitPrice,.48);
});

test("fixed Direct FINAL separates the signal offer from the pinned limit and debit",async()=>{
 const {pinnedEntryDepthAvailable}=await import('./v13EntryCashRisk');
 for(const [side,referenceOffer,limit,count,allIn] of [
   ["YES",.52,.52,27,1458],["NO",.49,.46,31,1488],
 ] as const){
   const fee=fixture(limit,side,count),ask=limit.toFixed(4);
   const askLevels=[{priceDollars:ask,availableContracts:"100"}];
   const r=planCashBoundEntry({signal:"SCOUT",direction:side==="NO"?"DOWN":"UP",referenceOffer,
     maxStakeCents:1500,budgetCents:1500,bestAskDollars:ask,askLevels,fee,
     retainQualifiedReference:true,holdPolicyHash:fee.cashRisk!.policyHash});
   assert.ok(r.ok);if(!r.ok)continue;
   assert.equal(r.plan.limitPrice,limit);assert.equal(r.plan.contracts,count);
   assert.equal(r.cashRisk.plannedAllInCents,allIn);assert.equal(r.cashRisk.reservedExitFeeCents,0);
   assert.equal(pinnedEntryDepthAvailable(ask,askLevels,count,r.cashRisk.limitMicros),true);
   const worse=(limit+.01).toFixed(4);
   assert.equal(pinnedEntryDepthAvailable(worse,[{priceDollars:worse,availableContracts:"100"}],
     count,r.cashRisk.limitMicros),false);
   assert.equal(samePinnedCashModel(r.feeEvidence,fixture(limit+.01,side,count)),false);
 }
});

const ceilingLevels=[{priceDollars:"0.4500",availableContracts:"100.00"},
 {priceDollars:"0.4600",availableContracts:"100.00"}];
function ceilingInput(direction:"UP"|"DOWN",referenceOffer:number) {
 const fee=fixture(.45,direction==="DOWN"?"NO":"YES",31);
 return {fee,direction,signal:"SCOUT" as const,referenceOffer,feeEvidence:fee,
  askLevels:structuredClone(ceilingLevels),bestAskDollars:"0.4500",maxStakeCents:1500,budgetCents:1500,
  retainQualifiedReference:true,holdPolicyHash:fee.cashRisk!.policyHash};
}
test("single IOC keeps the immutable offer while sizing for the exact worst-case debit",()=>{
 for(const [direction,offer,count,allIn] of [["DOWN",.49,29,1479],["UP",.52,27,1458]] as const){
  const input=ceilingInput(direction,offer),saved=structuredClone(input);
  const original=planCashBoundEntry(input);
  const next=planCashBoundEntry({...input,sealQualifiedCeiling:true});
  assert.ok(original.ok&&next.ok);
  assert.deepEqual([original.plan.contracts,original.plan.limitPrice,original.cashRisk.plannedAllInCents],[31,.46,1488]);
  assert.deepEqual([next.plan.contracts,next.plan.limitPrice,next.cashRisk.plannedAllInCents],[count,offer,allIn]);
  assert.equal(next.plan.expectedGrossCents,count*45);assert.equal(next.plan.worstCaseGrossCents,Math.round(count*offer*100));
  assert.equal(next.feeEvidence.verifiedAtMs,input.fee.verifiedAtMs);
  assert.equal(next.cashRisk.holdPolicyHash,input.holdPolicyHash);assert.equal(next.cashRisk.reservedExitFeeCents,0);
  assert.deepEqual(input,saved);
  for(const cents of [45,46,47,48,49,50,51,52,53]){
   const fresh=repriceVerifiedEntryFee(input.fee,grid,count,cents/100)!;
   assert.equal(samePinnedCashModel(next.feeEvidence,fresh),cents<=Math.round(offer*100));
   assert.equal(samePinnedCashModel(original.feeEvidence,fresh),cents<=46);
  }
 }
});
test("single IOC counts only real eligible depth and requires the approved model",()=>{
 const input={...ceilingInput("DOWN",.49),sealQualifiedCeiling:true};
 const tiny=[{priceDollars:"0.4500",availableContracts:"0.99"},{priceDollars:"0.5000",availableContracts:"100"}];
 assert.equal(planCashBoundEntry({...input,askLevels:tiny}).ok,false);
 const thin=planCashBoundEntry({...input,askLevels:[...tiny,{priceDollars:"0.4800",availableContracts:"1.01"}]});
 assert.ok(thin.ok);assert.deepEqual([thin.plan.limitPrice,thin.plan.contracts,thin.plan.expectedGrossCents],[.49,2,94]);
 for(const patch of [{referenceOffer:.49001},{maxStakeCents:1501},{budgetCents:1501},{budgetCents:50},
  {referenceOffer:.44},{retainQualifiedReference:false},{holdPolicyHash:"b".repeat(64)},
  {askLevels:[...input.askLevels,input.askLevels[0]!]}])assert.equal(planCashBoundEntry({...input,...patch}).ok,false);
 const stale=structuredClone(input);stale.fee.cashRisk!.gridEvidence!.ranges[0]!.step="0.0100";
 assert.equal(planCashBoundEntry(stale).ok,false);
 const restricted=planCashBoundEntry({...input,budgetCents:101});
 assert.ok(restricted.ok);assert.equal(restricted.plan.contracts,1);
 assert.equal(planCashBoundEntry({...input,referenceOffer:.62}).ok,false);
});
test("single IOC fee bound covers mixed prices, minimum fragments and incomplete fills",()=>{
 for(const [direction,reference] of [["DOWN",.49],["UP",.52]] as const){
  const result=planCashBoundEntry({...ceilingInput(direction,reference),sealQualifiedCeiling:true});
  assert.ok(result.ok);
  const maxHundredths=result.plan.contracts*100;
  const limitTick=Math.round(reference*10000);
  const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
  for(const chunks of [[1],[3,99,1,7,120,53],[100,1,299,7,1301]]){
   let debit=0n,units=0;
   const prices=[limitTick,4500,4700,limitTick-100,Math.min(limitTick,5000),4800];
   for(let i=0;units<maxHundredths;i++){
    const size=Math.min(chunks[i%chunks.length]!,maxHundredths-units);
    const p=BigInt(prices[i%prices.length]!),q=BigInt(size);
    const trade=ceil(7n*q*p*(10000n-p),1000000n);
    const amount=ceil(q*p+trade,100n)*100n;
    const feeUpper=entryFillFeeUpperMicros(result.feeEvidence,q,Number(p)*100);
    assert.ok(feeUpper!==null&&amount<=q*p+feeUpper);
    debit+=amount;units+=size;
    assert.ok(debit<=BigInt(result.cashRisk.entryCashDebitMicros));
    assert.ok(debit<=15000000n);
   }
  }
  assert.equal(entryFillFeeUpperMicros(result.feeEvidence,1n,limitTick*100+100),null);
 }
});

test("single IOC fails closed at the exact Champion caps without borrowing legacy headroom",()=>{
 const p=V13_CHAMPION_PARAMETER_SET.parameters;
 assert.deepEqual([p.scoutMaxOffer,p.confirmMaxOffer],[.52,.53]);
 for(const [signal,offer,move,count,cash] of [["SCOUT",.52,11,27,1458],["CONFIRM",.53,21,27,1485]] as const){
  const input={...ceilingInput("UP",offer),signal,sealQualifiedCeiling:true};
  const raw={market_ticker:"KXBTC15M-SYNTH",target:100000,btc_price:100000+move,previous_side:"DOWN",
   signal,direction:"UP",velocity:5,up_offer:offer,down_offer:.46,entry_offer:offer};
  assert.equal(assertChampionSourceReference(raw).entrySideOffer,offer);
  const accepted=planCashBoundEntry(input);
  assert.ok(accepted.ok);
  assert.deepEqual([accepted.plan.limitPrice,accepted.plan.contracts,accepted.cashRisk.plannedAllInCents],
   [offer,count,cash]);
  const above=(Math.round(offer*100)+1)/100;
  assert.throws(()=>assertChampionSourceReference({...raw,entry_offer:above,up_offer:above}));
  assert.equal(planCashBoundEntry({...input,referenceOffer:above}).ok,false);
  assert.equal(planCashBoundEntry({...input,referenceOffer:offer+.0001}).ok,false);
  const higher=repriceVerifiedEntryFee(input.fee,grid,count,above)!;
  assert.equal(samePinnedCashModel(accepted.feeEvidence,higher),false);
  const lower=planCashBoundEntry({...input,referenceOffer:.49});
  assert.ok(lower.ok);assert.equal(lower.plan.limitPrice,.49);
  assert.equal(samePinnedCashModel(lower.feeEvidence,repriceVerifiedEntryFee(input.fee,grid,29,.50)!),false);
 }
});
