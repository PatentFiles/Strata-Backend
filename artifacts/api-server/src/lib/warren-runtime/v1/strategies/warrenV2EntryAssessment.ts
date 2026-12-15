import {compareWarrenQuote,WARREN_SETTLEMENT_V2} from "./warrenSettlementV2";
import {WARREN_BOT,WARREN_BOT_HASH} from "./warrenBotIdentity";
import {entryCashProof,pinnedEntryDepthAvailable,validEntryCashRisk} from "../v13EntryCashRisk";
import type {V13LiveMoneyEntryPreflightInput,V13LiveMoneyEntryPreflightResult} from "../v13LiveMoneyEntryPreflight";
import type {DirectEvaluation} from "../v13-production/directEntrySource";
import {canonical,type MarketEvidence} from "../v13-production/types";

type Source=Pick<DirectEvaluation,"bot_strategy_id"|"bot_spec_hash"|"market_ticker"|"market_close_ms"|"direction"|"warren_settlement_v2">;
type Input=Pick<V13LiveMoneyEntryPreflightInput,"nowMs"|"availableCashCents"|"capitalRemainingCents"|"holdPolicyHash"|"policy">;
type Plan=Extract<V13LiveMoneyEntryPreflightResult,{ok:true}>;
const no=(reason:string)=>({ok:false as const,reason,probabilityCalibrated:false as const,orderAuthority:false as const});

/** Counterfactual HOLD assessment after a sealed Warren V1 signal and the
 * existing owner-scoped PREPARE. Never reduce a live reserve, expand V1's
 * quantity, credit rebates or authorize dispatch. Active exits differ. */
export function assessWarrenV2Entry(source:Source,input:Input,preflight:Plan,book:MarketEvidence){
 try{
  const v=source.warren_settlement_v2;
  if(source.bot_strategy_id!==WARREN_BOT||source.bot_spec_hash!==WARREN_BOT_HASH||
     !v||v.probabilityCalibrated!==false||v.orderAuthority!==false||
     v.windowSource!=="KALSHI_1HZ_ACCUMULATOR"||v.modelId!==WARREN_SETTLEMENT_V2.id||
     v.marketTicker!==source.market_ticker||v.closeMs!==source.market_close_ms||
     !Number.isInteger(v.observedClosingSamples)||!Number.isInteger(v.remainingClosingSamples)||
     v.observedClosingSamples<0||v.remainingClosingSamples<1||
     v.observedClosingSamples+v.remainingClosingSamples!==60)return no("unverified_warren_valuation");
  const hold=input.holdPolicyHash;
  if(!hold||hold!==preflight.policyHash||hold!==input.policy.policyHash)return no("hold_policy_required");
  const fee=book.fee,proof=preflight.cashRisk,plan=preflight.plan;
  if(!proof||!preflight.selectedFeeEvidence||!validEntryCashRisk(fee)||
    canonical(fee)!==canonical(preflight.selectedFeeEvidence)||
    fee.fingerprint!==preflight.feeEvidenceFingerprint||fee.cashRisk.policyHash!==hold||
    fee.cashRisk.marketTicker!==v.marketTicker||
    !["UP","DOWN"].includes(source.direction)||fee.cashRisk.side!==(source.direction==="UP"?"YES":"NO")||
    proof.contracts!==plan.contracts||proof.limitMicros!==Math.round(plan.limitPrice*1_000_000)||
    proof.holdPolicyHash!==hold||proof.reservedExitFeeCents!==0||
    proof.plannedAllInCents!==preflight.plannedAllInCents||
    canonical(entryCashProof(fee,plan.contracts,proof.budgetCents,hold))!==canonical(proof)||
    !pinnedEntryDepthAvailable(book.bestAskDollars,book.asks,plan.contracts,proof.limitMicros))
   return no("unverified_warren_entry_cash_proof");
  const unit=entryCashProof(fee,1,proof.budgetCents,hold);
  if(!unit)return no("unverified_warren_entry_cash_proof");
  // Reserve envelopes include worst-case rounding, not just nominal fees.
  const debit=Math.max(unit.reservedEntryCashCents*10000,proof.limitMicros+fee.cashRisk.entryTradeFeePerContractMicros);
  if(debit>=1_000_000)return no("conservative_cost_bound_no_edge");
  const budgets=[input.availableCashCents,proof.budgetCents,input.capitalRemainingCents,input.policy.capitalLimitCents];
  if(budgets.some(n=>!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(n*10000)))
   return no("invalid_warren_budget");
  const result=compareWarrenQuote(v,{marketTicker:v.marketTicker,side:fee.cashRisk.side,
    priceMicros:proof.limitMicros,feesMicros:debit-proof.limitMicros,slippageMicros:0,
    worstCaseDebitMicros:debit,wholeContractsAvailable:plan.contracts,receivedAtMs:book.observedAtMs},
    {spendableMicros:input.availableCashCents*10000,approvedEntryMicros:proof.budgetCents*10000,
     remainingExposureMicros:input.capitalRemainingCents*10000,remainingLossMicros:proof.budgetCents*10000,
     bankrollMicros:Math.min(input.availableCashCents,input.policy.capitalLimitCents)*10000},input.nowMs);
  if(!result.ok)return {...result,probabilityCalibrated:false as const};
  const candidate=result.contracts===0?null:entryCashProof(fee,result.contracts,proof.budgetCents,hold);
  if(result.contracts>0&&(!candidate||candidate.plannedAllInCents*10000>result.budgetMicros))
   return no("warren_candidate_reserve_unverified");
  return {...result,modelId:v.modelId,marketTicker:v.marketTicker,valuationObservedAtMs:v.observedAtMs,
    quoteObservedAtMs:book.observedAtMs,priceMicros:proof.limitMicros,
    originalFeeFingerprint:fee.fingerprint,originalContracts:plan.contracts,
    candidateReserveCents:candidate?.plannedAllInCents??0,
    costBasis:"conservative_gross_plus_fee_rounding_bound" as const};
 }catch{return no("warren_assessment_unavailable");}
}
