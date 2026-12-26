import test from 'node:test';import assert from 'node:assert/strict';
import {V13_CHAMPION_PARAMETER_SET,V13_CHAMPION_PARAMETER_HASH,V13_ENTRY_POLICY_VERSION} from "@workspace/v13-strategy";
import {DIRECT_ENTRY_CASH_RISK_VERSION,cashRiskModelFingerprint,cashRiskFeeFingerprint} from './v13EntryCashRisk';
import {prepareDirectPrecisionBounds} from './directPrecisionCashBounds';
import {DIRECT_ROUNDING_EVIDENCE_VERSION,type DirectAccountRoundingEvidence} from './strata/directAccountRoundingEvidence';
import {digest} from './v13-production/types';
import type {V13VerifiedFeeEvidence} from './v13LiveMoneyEntryPreflight';
const evidence=():DirectAccountRoundingEvidence=>({version:DIRECT_ROUNDING_EVIDENCE_VERSION,accountId:'12345678-1234-1234-1234-123456789abc',subaccount:1,exchangeIndex:2,executionCredentialFingerprint:'a'.repeat(64),verificationCredentialFingerprint:'b'.repeat(64),documentationPolicyDigest:'c'.repeat(64),scopeGeneration:1,authorityIssuedAtMs:1000,authorityExpiresAtMs:100000,observedAtMs:2000,expiresAtMs:17000,balanceResponseDigest:'d'.repeat(64),keyMetadataDigest:'e'.repeat(64)});
const grid={structure:'deci_cent' as const,ranges:[{start:'0.0000',end:'1.0000',step:'0.0001'}]};
function fixture(price=.52,side:'YES'|'NO'='YES',contracts=9,policyHash='a'.repeat(64)):V13VerifiedFeeEvidence{
 const model={version:DIRECT_ENTRY_CASH_RISK_VERSION,roundingEvidence:evidence(),marketTicker:'KXBTC15M-TEST-000',side,
 policyHash,artifactDigest:'b'.repeat(64),feeMetadataDigest:'c'.repeat(64),seriesDigest:'d'.repeat(64),gridDigest:digest(grid)};
 const b=prepareDirectPrecisionBounds(Array.from({length:9999},(_,i)=>i+1),side)!(price)!;
 const cashRisk={...model,gridEvidence:structuredClone(grid),modelFingerprint:cashRiskModelFingerprint(model),entryCashDebitPerContractMicros:b.cash,entryTradeFeePerContractMicros:b.trade,exitLossPerContractMicros:b.exit};
 const fee={policyVersion:'test',sourceUrl:'test',formulaVersion:'test',verifiedAtMs:2000,fingerprint:'',contracts,limitPrice:price,cashRisk,reservedEntryFeeCents:Math.ceil(b.trade*contracts/10000),reservedExitFeeCents:Math.ceil(b.exit*contracts/10000)};
 fee.fingerprint=cashRiskFeeFingerprint(fee);return fee;
}

import { CLASS_IOC_V2, type ClassExecutionCeiling } from './v13ClassIocTerms';
import { preflightV13LiveMoneyEntry } from "./v13LiveMoneyEntryPreflight";
import {
  computeV13LiveMoneyPolicyHash,
  type V13ApprovedLiveMoneyPolicy,
} from "./v13LiveMoneyRisk";

const policy = (): V13ApprovedLiveMoneyPolicy => {
  const p: V13ApprovedLiveMoneyPolicy = {
    id: "v13-live-1",
    version: 1,
    supersedesPolicyId: null,
    state: "APPROVED",
    strategyVersion: "V1.3",
    strategyParameterSetId: V13_CHAMPION_PARAMETER_SET.id,
    strategyParameterHash: V13_CHAMPION_PARAMETER_HASH,
    championSelectionReviewId: "final-champion-review-2026-10-07",
    championSelectionEvidenceHash: "a".repeat(64),
    championSelectedBy: "operator",
    championSelectedAt: new Date("2026-10-07T02:55:00.000Z"),
    capitalLimitCents: 2_000_000,
    maxEntryStakeCents: 500_000,
    maxEntryAllInCents: 510_000,
    maxOpenPositions: 1,
    maxDailyLossCents: 2_000_000,
    maxTotalLossCents: 2_000_000,
    maxQuoteAgeMs: 1_000,
    maxFeeEvidenceAgeMs: 15_000,
    feePolicyVersion: "standing-fee-policy-v1",
    feeSourceUrl: "https://fee-source.invalid/schedule",
    feeFormulaVersion: "quadratic-fee-v1",
    requireFullDepth: true,
    entryTimeInForce: "IOC",
    entryLimitSource: "SIGNAL_REFERENCE_OFFER",
    policyHash: null,
    createdBy: "operator",
    approvedBy: "operator",
    approvedAt: new Date("2026-10-07T03:00:00.000Z"),
  };
  p.policyHash = computeV13LiveMoneyPolicyHash(p);
  return p;
};


function sealed(x:number,signal:'SCOUT'|'CONFIRM',legacy=false){
 const p=policy(), ownerId=p.createdBy,accountId=evidence().accountId;
 Object.assign(p,{id:'class-v2-'+'1'.repeat(40)+'-'+'2'.repeat(64),version:3,supersedesPolicyId:'prior',
   entryLimitSource:CLASS_IOC_V2,entryPolicyVersion:V13_ENTRY_POLICY_VERSION,capitalLimitCents:legacy?4500:x,
   maxEntryStakeCents:x,maxEntryAllInCents:x,maxDailyLossCents:legacy?4500:x,maxTotalLossCents:legacy?4500:x,
   feePolicyVersion:'test',feeSourceUrl:'test',feeFormulaVersion:'test',maxFeeEvidenceAgeMs:5000});
 const policyHash=p.policyHash=computeV13LiveMoneyPolicyHash(p);
 const fee=fixture(.45,'YES',31,policyHash),cap=signal==='SCOUT'?520000:530000;
 const executionCeiling:ClassExecutionCeiling={version:CLASS_IOC_V2,signal,observedOffer:cap/1e6,
   executionCeilingMicros:cap,scoutMicros:520000,confirmMicros:530000,
   parameterSetId:p.strategyParameterSetId,parameterHash:p.strategyParameterHash,
   ownerId,accountId,policyId:p.id,policyHash,releaseSha:'1'.repeat(40),runId:'fixture',
   controlEpoch:'1',generation:1,rulesDigest:'a'.repeat(64),ownerDecisionDigest:'b'.repeat(64),
   cashModel:fee.cashRisk!.modelFingerprint,...(legacy?{}:{approvedCashCents:x})};
 return {policy:p,strategyParameterSetId:p.strategyParameterSetId,strategyParameterHash:p.strategyParameterHash,
   signal,direction:'UP' as const,referenceOffer:cap/1e6,bestAskDollars:'0.4500',
   askLevels:[{priceDollars:'0.4500',availableContracts:'100.00'}],quoteAgeMs:10,nowMs:2050,
   feeEvidence:fee,availableCashCents:x,capitalRemainingCents:p.capitalLimitCents,openPositions:0,
   realizedDailyLossCents:0,realizedTotalLossCents:0,configuredStakeCents:x,noLossCap:true,
   requireCashRisk:true,holdPolicyHash:policyHash,retainQualifiedReference:true,sealQualifiedCeiling:true,executionCeiling};
}
test('C52/53 preflight respects exact owner amounts including fees and holds to settlement',()=>{
 for(const signal of ['SCOUT','CONFIRM'] as const){
   assert.ok(preflightV13LiveMoneyEntry(sealed(1500,signal,true)).ok);
   let last=0;
   for(const x of [500,1500,2000,2500,3000,3333]){
     const input=sealed(x,signal),r=preflightV13LiveMoneyEntry(input);
     assert.ok(r.ok,JSON.stringify(r));
     assert.ok(r.plan.contracts>last);last=r.plan.contracts;
     assert.equal(r.plan.limitPrice,input.referenceOffer);
     assert.equal(r.cashRisk?.reservedExitFeeCents,0);
     assert.ok(r.plannedAllInCents<=x&&r.cashRisk?.budgetCents===x);
     for(const bad of [{configuredStakeCents:x-1},{availableCashCents:x-1},{capitalRemainingCents:x-1},
       {executionCeiling:undefined},{holdPolicyHash:undefined},{noLossCap:false},{requireCashRisk:false},
       {executionCeiling:{...input.executionCeiling,approvedCashCents:x+1}},{referenceOffer:input.referenceOffer+.01},
       {quoteAgeMs:5001},{nowMs:7001},{openPositions:1}]){
       assert.equal(preflightV13LiveMoneyEntry({...input,...bad}).ok,false,JSON.stringify(bad));
     }
   }
 }
});
