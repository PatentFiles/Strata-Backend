import {inspectionBudget,type CommittedInspection} from "./strata/committedRecrossInspection";
import {championBudget,matchesClassTerms,type ClassExecutionCeiling} from "./v13ClassIocTerms";
import {prepareVerifiedEntryFeeRepricing,validEntryFeePriceGrid} from "./entryCashFeeRepricing";
import {digest} from "./v13-production/types";
import {V13_CHAMPION_PARAMETER_SET} from "@workspace/v13-strategy";
import {planV13IocEntry,type V13IocEntryPlan,type V13DepthLevel,type V13ExecutionSignal,type V13ExecutionDirection} from './v13ExecutionPlanner';
import type {V13VerifiedFeeEvidence} from './v13LiveMoneyEntryPreflight';
import {directAccountRoundingIdentity,validDirectAccountRoundingEvidence,type DirectAccountRoundingEvidence} from './strata/directAccountRoundingEvidence';
export const DIRECT_ENTRY_CASH_RISK_VERSION='DIRECT_CENTICENT_FRAGMENTS_V1' as const;
export const ENTRY_CASH_RISK_VERSION='NON_DIRECT_CENT_FRAGMENTS_V1' as const;
export type V13EntryCashRisk={version:typeof ENTRY_CASH_RISK_VERSION|typeof DIRECT_ENTRY_CASH_RISK_VERSION;roundingEvidence?:DirectAccountRoundingEvidence;marketTicker:string;side:'YES'|'NO';
 gridEvidence?:{structure:'deci_cent'|'tapered_deci_cent';ranges:Array<{start:string;end:string;step:string}>};
 modelFingerprint:string;gridDigest:string;policyHash:string;artifactDigest:string;feeMetadataDigest:string;seriesDigest:string;entryCashDebitPerContractMicros:number;
 entryTradeFeePerContractMicros:number;exitLossPerContractMicros:number};
export type V13EntryCashProof={version:typeof ENTRY_CASH_RISK_VERSION|typeof DIRECT_ENTRY_CASH_RISK_VERSION;contracts:number;limitMicros:number;
 modelFingerprint:string;feeFingerprint:string;budgetCents:number;holdPolicyHash?:string;entryCashDebitMicros:string;
 entryTradeFeeMicros:string;exitLossMicros:string;reservedEntryCashCents:number;reservedExitFeeCents:number;plannedAllInCents:number};
export function cashRiskModelFingerprint(r:Omit<V13EntryCashRisk,'modelFingerprint'|'entryCashDebitPerContractMicros'|'entryTradeFeePerContractMicros'|'exitLossPerContractMicros'>):string {
 return digest({version:r.version,marketTicker:r.marketTicker,side:r.side,policyHash:r.policyHash,artifactDigest:r.artifactDigest,
  feeMetadataDigest:r.feeMetadataDigest,seriesDigest:r.seriesDigest,gridDigest:r.gridDigest,
  ...(r.version===DIRECT_ENTRY_CASH_RISK_VERSION?{roundingEvidence:directAccountRoundingIdentity(r.roundingEvidence)}:{})});
}
export function cashRiskFeeFingerprint(fee:Pick<V13VerifiedFeeEvidence,'contracts'|'limitPrice'|'cashRisk'>):string {
 const r=fee.cashRisk!;return digest({modelFingerprint:r.modelFingerprint,contracts:fee.contracts,limitPrice:fee.limitPrice,
  entryCashDebitPerContractMicros:r.entryCashDebitPerContractMicros,entryTradeFeePerContractMicros:r.entryTradeFeePerContractMicros,exitLossPerContractMicros:r.exitLossPerContractMicros});
}
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
/** Pure checks for the existing multiplier-one, non-direct cent-grid model.
 * These are not an approval or provider signature. Real market readers mint the
 * envelope only after the exact-market source/grid checks and existing helpers. */
export function validEntryCashRisk(fee:V13VerifiedFeeEvidence):fee is V13VerifiedFeeEvidence&{cashRisk:V13EntryCashRisk}{
 const r=fee.cashRisk;
 if(!r||![ENTRY_CASH_RISK_VERSION,DIRECT_ENTRY_CASH_RISK_VERSION].includes(r.version)||!/^KXBTC15M-[A-Za-z0-9-]+$/.test(r.marketTicker)||
  !['YES','NO'].includes(r.side)||![r.modelFingerprint,r.gridDigest,r.policyHash,r.artifactDigest,r.feeMetadataDigest,r.seriesDigest].every(hash)||
  r.modelFingerprint!==cashRiskModelFingerprint(r)||fee.fingerprint!==cashRiskFeeFingerprint(fee)||
  !Number.isSafeInteger(fee.reservedEntryFeeCents)||fee.reservedEntryFeeCents<0||!Number.isSafeInteger(fee.reservedExitFeeCents)||fee.reservedExitFeeCents<0||
  (r.version===ENTRY_CASH_RISK_VERSION
   ?r.entryCashDebitPerContractMicros!==1_000_000||r.roundingEvidence!==undefined
   :!validDirectAccountRoundingEvidence(r.roundingEvidence)||!r.gridEvidence||
    !Number.isSafeInteger(r.entryCashDebitPerContractMicros)||r.entryCashDebitPerContractMicros<10_000||
    r.entryCashDebitPerContractMicros>1_000_000||r.entryCashDebitPerContractMicros%10_000!==0)||
  !Number.isSafeInteger(fee.contracts)||fee.contracts<1||fee.contracts>999_999_999||
  !Number.isFinite(fee.limitPrice)||fee.limitPrice<=0||fee.limitPrice>=1||
  Math.abs(fee.limitPrice*10000-Math.round(fee.limitPrice*10000))>1e-8||
  !Number.isSafeInteger(r.entryTradeFeePerContractMicros)||r.entryTradeFeePerContractMicros<100||r.entryTradeFeePerContractMicros>17500||r.entryTradeFeePerContractMicros%100!==0||
  !Number.isSafeInteger(r.exitLossPerContractMicros)||r.exitLossPerContractMicros<100||r.exitLossPerContractMicros>999900||r.exitLossPerContractMicros%100!==0)return false;
 return BigInt(fee.reservedEntryFeeCents)===ceil(BigInt(r.entryTradeFeePerContractMicros)*BigInt(fee.contracts),10000n)&&
  BigInt(fee.reservedExitFeeCents)===ceil(BigInt(r.exitLossPerContractMicros)*BigInt(fee.contracts),10000n);
}
export function entryCashProof(fee:V13VerifiedFeeEvidence,contracts:number,budgetCents:number,holdPolicyHash?:string):V13EntryCashProof|null{
 if(!Number.isSafeInteger(fee.reservedEntryFeeCents)||fee.reservedEntryFeeCents<0||
  !Number.isSafeInteger(fee.reservedExitFeeCents)||fee.reservedExitFeeCents<0||!validEntryCashRisk(fee)||
  !Number.isSafeInteger(contracts)||contracts<1||contracts>fee.contracts||
  !Number.isSafeInteger(budgetCents)||budgetCents<1)return null;
 const r=fee.cashRisk;
 // A HOLD proof pins the same policy digest as the verified fee basis. The
 // caller must separately prove the persisted, owner-scoped HOLD receipt.
 // Never change the fee model or infer a tighter entry rounding envelope.
 if(holdPolicyHash!==undefined&&(!hash(holdPolicyHash)||holdPolicyHash!==r.policyHash))return null;
 const n=BigInt(contracts),cash=BigInt(r.entryCashDebitPerContractMicros)*n,
  trade=BigInt(r.entryTradeFeePerContractMicros)*n,exit=holdPolicyHash===undefined?BigInt(r.exitLossPerContractMicros)*n:0n;
 const cashCents=Number(ceil(cash,10000n)),exitCents=Number(ceil(exit,10000n));
 if(!Number.isSafeInteger(cashCents+exitCents))return null;
 return {version:r.version,contracts,limitMicros:Math.round(fee.limitPrice*1_000_000),
  modelFingerprint:r.modelFingerprint,feeFingerprint:fee.fingerprint,budgetCents,
  ...(holdPolicyHash!==undefined?{holdPolicyHash}:{}),
  entryCashDebitMicros:String(cash),entryTradeFeeMicros:String(trade),exitLossMicros:String(exit),
  reservedEntryCashCents:cashCents,reservedExitFeeCents:exitCents,plannedAllInCents:cashCents+exitCents};
}
/** A legacy planner ceiling is never a qualification. Reject an offer
 * outside the pinned Champion band instead of clipping an invalid source
 * into a new decision. The account policy must match this same set/hash. */
export function directChampionCeiling(signal:V13ExecutionSignal,offer:number):number|null {
 const champion=V13_CHAMPION_PARAMETER_SET.parameters;
 const cap=signal==="SCOUT"?champion.scoutMaxOffer:signal==="CONFIRM"?champion.confirmMaxOffer:null;
 return cap!==null&&Number.isFinite(cap)&&Number.isFinite(offer)&&offer>0&&offer<=cap?offer:null;
}
type CashInput={signal:V13ExecutionSignal;direction:V13ExecutionDirection;referenceOffer:number;
 maxStakeCents:number;bestAskDollars:string|null;askLevels:V13DepthLevel[];fee:V13VerifiedFeeEvidence;budgetCents:number;retainQualifiedReference?:boolean;holdPolicyHash?:string;sealQualifiedCeiling?:boolean;executionCeiling?:ClassExecutionCeiling};
export function planCashBoundEntry(input:CashInput) {
 return planWithSealedLimit(input,championBudget(input.executionCeiling));
}

// A separate non-executing entry point can inspect the same calculation.
// It never returns a plan, order, or permission to the public planner.
export function inspectRecrossCash(w:CommittedInspection,input:CashInput) {
 const limit=inspectionBudget(w,input.executionCeiling);
 if(!input.sealQualifiedCeiling||input.maxStakeCents!==limit||input.budgetCents!==limit||
    input.fee.cashRisk?.artifactDigest!==w.fee||input.holdPolicyHash!==w.policy)
   throw Error('recross_inspection_budget');
 const result=planWithSealedLimit(input,limit);
 if(!result.ok||result.cashRisk.budgetCents!==limit||result.cashRisk.plannedAllInCents>limit||
    result.cashRisk.reservedExitFeeCents!==0)throw Error("recross_inspection_plan");
 return {executionAuthority:false as const,proof:result.cashRisk,fee:result.feeEvidence};
}

function planWithSealedLimit(input:CashInput, sealedLimitCents:number):
 {ok:true;plan:V13IocEntryPlan;cashRisk:V13EntryCashProof;feeEvidence:V13VerifiedFeeEvidence}|{ok:false;reason:string}{
 const {fee,budgetCents,holdPolicyHash,executionCeiling:c}=input;
 if(c!==undefined&&(!input.sealQualifiedCeiling||!matchesClassTerms(c,input.signal,input.referenceOffer)||
   c.policyHash!==holdPolicyHash||c.cashModel!==fee.cashRisk?.modelFingerprint))
   return {ok:false,reason:"direct_class_scope_unproven"};
 const unit=entryCashProof(fee,1,Math.max(1,budgetCents),holdPolicyHash);
 if(!unit)return {ok:false,reason:'cash_risk_unproven'};
 if(fee.cashRisk!.side!==(input.direction==='UP'?'YES':'NO'))return {ok:false,reason:'cash_risk_side_mismatch'};
 if(!Number.isSafeInteger(budgetCents)||budgetCents<1)return {ok:false,reason:'no_whole_contract_affordable'};
 const grid=fee.cashRisk!.gridEvidence;
 const selectedTerms=grid!==undefined;
 const reprice=selectedTerms?prepareVerifiedEntryFeeRepricing(fee,grid):null;
 if(selectedTerms&&!reprice)return {ok:false,reason:'cash_risk_grid_unproven'};
 const cash=BigInt(fee.cashRisk!.entryCashDebitPerContractMicros),exit=holdPolicyHash===undefined?BigInt(fee.cashRisk!.exitLossPerContractMicros):0n,per=cash+exit;
 let max=Math.min(999999999,Number(BigInt(budgetCents)*10000n/per));
 if(!selectedTerms)max=Math.min(max,fee.contracts);
 while(max>0&&ceil(cash*BigInt(max),10000n)+ceil(exit*BigInt(max),10000n)>BigInt(budgetCents))max--;
 if(max<1&&fee.cashRisk!.version!==DIRECT_ENTRY_CASH_RISK_VERSION)return {ok:false,reason:'no_whole_contract_affordable'};
 const direct=fee.cashRisk!.version===DIRECT_ENTRY_CASH_RISK_VERSION;
 // The depth walk still uses only real asks. Its budget and terms are
 // computed at the single immutable signal ceiling, even if no seller
 // currently quotes that exact tick. Never add a synthetic depth level.
 if(input.sealQualifiedCeiling===true){
  const ceiling=c===undefined?directChampionCeiling(input.signal,input.referenceOffer):c.executionCeilingMicros/1e6;
  if(ceiling===null||!direct||!reprice||!input.retainQualifiedReference||!holdPolicyHash||holdPolicyHash!==fee.cashRisk!.policyHash||
     !Number.isSafeInteger(input.maxStakeCents)||input.maxStakeCents!==sealedLimitCents||budgetCents>sealedLimitCents||
     !Number.isFinite(ceiling)||ceiling<=0||ceiling>=1||!Array.isArray(input.askLevels)||
     !input.askLevels.length||input.askLevels.length>1000)
    return {ok:false,reason:'direct_ceiling_scope_unproven'};
  const ticks=Math.round(ceiling*10000),unitFee=reprice(1,ceiling);
  if(!unitFee?.cashRisk||ticks<1||Math.abs(ceiling*10000-ticks)>1e-8)
    return {ok:false,reason:'direct_ceiling_grid_unproven'};
  // The verified Direct grid uses the prefix maximum of rounded joint
  // debit per 0.01-contract fragment over ALL ticks <= ceiling. This
  // covers arbitrary mixes, splits and partial fills, without rebates.
  const per=BigInt(unitFee.cashRisk.entryCashDebitPerContractMicros);
  const affordable=Math.min(Math.floor(input.maxStakeCents*100/ticks),
     Number(BigInt(budgetCents)*10000n/per));
  if(affordable<1)return {ok:false,reason:'no_whole_contract_affordable'};
  const depth=planV13IocEntry({...input,maxContracts:affordable});
  if(!depth.ok)return depth;
  const contracts=depth.plan.contracts;
  if(!input.bestAskDollars||!pinnedEntryDepthAvailable(input.bestAskDollars,input.askLevels,contracts,ticks*100))
    return {ok:false,reason:'depth_unavailable_or_invalid'};
  let hundredths=0n;
  for(const level of input.askLevels){
   const price=Number(level.priceDollars);
   if(price>ceiling)continue;
   if(!reprice(1,price))return {ok:false,reason:'direct_ceiling_grid_unproven'};
   hundredths+=BigInt(Math.round(Number(level.availableContracts)*100));
  }
  const selected=reprice(contracts,ceiling);
  const proof=selected&&entryCashProof(selected,contracts,budgetCents,holdPolicyHash);
  const gross=Math.ceil(contracts*ticks/100);
  if(!selected||!proof||!samePinnedCashModel(selected,fee)||proof.reservedExitFeeCents!==0||
    proof.plannedAllInCents>budgetCents||gross>input.maxStakeCents||depth.plan.maximumPrice!==ceiling)
    return {ok:false,reason:'direct_ceiling_risk_unproven'};
  return {ok:true,plan:{...depth.plan,limitPrice:ceiling,visibleContractsAtLimit:Number(hundredths/100n),
     worstCaseGrossCents:gross,worstCaseEntryCashDebitCents:proof.reservedEntryCashCents},
     cashRisk:proof,feeEvidence:selected};
 }
 const plan=planV13IocEntry({...input,...(direct?{maxContractsAtLimit:(price:string)=>{
  const selected=reprice?.(1,Number(price));if(!selected?.cashRisk)return null;
  const c=BigInt(selected.cashRisk.entryCashDebitPerContractMicros),e=holdPolicyHash===undefined?BigInt(selected.cashRisk.exitLossPerContractMicros):0n;
  let n=BigInt(budgetCents)*10000n/(c+e);if(n>999999999n)n=999999999n;
  while(n>0n&&ceil(c*n,10000n)+ceil(e*n,10000n)>BigInt(budgetCents))n--;
  return Number(n);
 }}:{maxContracts:max})});
 if(!plan.ok)return plan;
 // Only the same freshly verified exact grid can mint different PREPARE
 // terms. Never borrow a lower-price fee proof or alter an existing intent.
 let selectedFee=selectedTerms?reprice!(plan.plan.contracts,plan.plan.limitPrice):fee;
 if(!selectedFee||Math.abs(plan.plan.limitPrice-selectedFee.limitPrice)>1e-8)return {ok:false,reason:'fee_evidence_invalid_or_stale'};
 let proof=entryCashProof(selectedFee,plan.plan.contracts,budgetCents,holdPolicyHash);
 if(!proof||proof.plannedAllInCents>budgetCents)return {ok:false,reason:'cash_risk_unaffordable'};
 // For a direct live ENTRY only, keep at most one cent of movement room
 // inside the original qualified reference. The quantity is settled by the
 // normal planner first, and the raised maximum needs fresh exact fee, grid,
 // visible depth, and worst-case funds. No existing request is ever repriced.
 let selectedPlan=plan.plan;
 const referenceTicks=Math.round(input.referenceOffer*10000);
 const chosenTicks=Math.round(selectedPlan.limitPrice*10000);
 const bufferTicks=input.retainQualifiedReference===true&&reprice&&
   Math.abs(input.referenceOffer*10000-referenceTicks)<1e-8
  ?input.askLevels.reduce((selected,level)=>{
    if(!/^0\.[0-9]{4}$/.test(level.priceDollars))return selected;
    const ticks=Number(level.priceDollars.slice(2));
    return ticks>selected&&ticks<=chosenTicks+100&&ticks<=referenceTicks&&
      ticks/10000<=selectedPlan.maximumPrice?ticks:selected;
   },chosenTicks):chosenTicks;
 // A larger initial price improvement can still retain one cent, but only
 // at a level actually visible in this PREPARE book.
 if(bufferTicks>chosenTicks&&reprice){
  const limit=bufferTicks/10000,limitMicros=bufferTicks*100;
  const grossCents=Math.ceil(selectedPlan.contracts*bufferTicks/100);
  if(grossCents<=input.maxStakeCents&&input.bestAskDollars&&
     pinnedEntryDepthAvailable(input.bestAskDollars,input.askLevels,selectedPlan.contracts,limitMicros)){
   const bufferedFee=reprice(selectedPlan.contracts,limit);
   const bufferedProof=bufferedFee&&entryCashProof(bufferedFee,selectedPlan.contracts,budgetCents,holdPolicyHash);
   if(bufferedFee&&bufferedProof&&bufferedProof.plannedAllInCents<=budgetCents&&samePinnedCashModel(bufferedFee,selectedFee)){
    selectedFee=bufferedFee;proof=bufferedProof;
    selectedPlan={...selectedPlan,limitPrice:limit,worstCaseGrossCents:grossCents,
     visibleContractsAtLimit:Math.floor(input.askLevels.filter(level=>Number(level.priceDollars)<=limit)
      .reduce((sum,level)=>sum+Math.round(Number(level.availableContracts)*100),0)/100)};
   }
  }
 }
 return {ok:true,plan:{...selectedPlan,worstCaseEntryCashDebitCents:proof.reservedEntryCashCents},cashRisk:proof,feeEvidence:selectedFee};
}

/** New-version final check: immutable model/grid identity, not reoptimization.
 * The ORIGINAL limit-price terms and reservation remain authoritative. */
export function samePinnedCashModel(pinned:V13VerifiedFeeEvidence,fresh:V13VerifiedFeeEvidence):boolean{
 if(!validEntryCashRisk(pinned)||!validEntryCashRisk(fresh))return false;
 const a=pinned.cashRisk,b=fresh.cashRisk;
 if(a.version===DIRECT_ENTRY_CASH_RISK_VERSION&&
  (!validEntryFeePriceGrid(pinned,a.gridEvidence)||!validEntryFeePriceGrid(fresh,b.gridEvidence)))return false;
 return pinned.policyVersion===fresh.policyVersion&&pinned.sourceUrl===fresh.sourceUrl&&pinned.formulaVersion===fresh.formulaVersion&&
  a.modelFingerprint===b.modelFingerprint&&a.marketTicker===b.marketTicker&&a.side===b.side&&a.gridDigest===b.gridDigest&&
  a.version===b.version&&
  (a.version===DIRECT_ENTRY_CASH_RISK_VERSION?
   (fresh.limitPrice===pinned.limitPrice?b.entryCashDebitPerContractMicros===a.entryCashDebitPerContractMicros:
    b.entryCashDebitPerContractMicros<=a.entryCashDebitPerContractMicros):
   a.entryCashDebitPerContractMicros===b.entryCashDebitPerContractMicros)&&a.exitLossPerContractMicros===b.exitLossPerContractMicros&&
  fresh.limitPrice<=pinned.limitPrice+1e-12&&b.entryTradeFeePerContractMicros<=a.entryTradeFeePerContractMicros&&
  (fresh.limitPrice!==pinned.limitPrice||b.entryTradeFeePerContractMicros===a.entryTradeFeePerContractMicros);
}
export function pinnedEntryDepthAvailable(bestAsk:string,levels:V13DepthLevel[],contracts:number,limitMicros:number):boolean{
 if(!Number.isSafeInteger(contracts)||contracts<1||!Number.isSafeInteger(limitMicros)||limitMicros<100||limitMicros>999900||limitMicros%100!==0||
  !Array.isArray(levels)||!levels.length||levels.length>1000)return false;
 const price=(v:string)=>/^0\.[0-9]{4}$/.test(v)?Number(v.slice(2))*100:null;
 const ask=price(bestAsk);if(ask===null||ask<=0||ask>limitMicros)return false;
 let available=0n,min=1_000_000;const seen=new Set<number>();
 for(const l of levels){
  const p=price(l.priceDollars),m=/^(0|[1-9][0-9]{0,8})(?:\.([0-9]{1,2}))?$/.exec(l.availableContracts);
  if(p===null||p<=0||p>=1_000_000||!m||seen.has(p))return false;seen.add(p);
  const q=BigInt(m[1]!)*100n+BigInt((m[2]??'').padEnd(2,'0')||'0');
  if(q<=0n)return false;min=Math.min(min,p);if(p<=limitMicros)available+=q;
 }
 return min===ask&&available>=BigInt(contracts)*100n;
}
/** Actual one-fill joint gross/fee upward cent alignment, without
 * rebate credit. The cumulative joint cash bound is a second independent check. */
export function entryFillFeeUpperMicros(fee:V13VerifiedFeeEvidence,quantityHundredths:bigint,priceMicros:number):bigint|null{
 if(!validEntryCashRisk(fee)||quantityHundredths<1n||quantityHundredths>BigInt(fee.contracts)*100n||
  !Number.isSafeInteger(priceMicros)||priceMicros<=0||priceMicros>Math.round(fee.limitPrice*1_000_000))return null;
 const p=BigInt(priceMicros);
 const exactTrade=ceil(7n*quantityHundredths*p*(1_000_000n-p),10_000_000_000n);
 const envelopeTrade=ceil(BigInt(fee.cashRisk.entryTradeFeePerContractMicros)*quantityHundredths,100n);
 if(exactTrade>envelopeTrade)return null;
 const grossNumerator=quantityHundredths*p;
 if(grossNumerator%100n!==0n)return null;
 const gross=grossNumerator/100n;
 // A cent lattice contains the centicent lattice; this never assumes member
 // class or credits a rebate. Aligned amounts get no invented extra cent.
 const quantum=fee.cashRisk.version===DIRECT_ENTRY_CASH_RISK_VERSION?100n:10000n;
 return ceil(gross+exactTrade,quantum)*quantum-gross;
}
