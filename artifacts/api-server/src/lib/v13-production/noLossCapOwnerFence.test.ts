import assert from "node:assert/strict";
import test from "node:test";
import {ProductionExecutor} from "./executor";
import {computeV13LiveMoneyPolicyHash,type V13ApprovedLiveMoneyPolicy} from "../v13LiveMoneyRisk";
import {FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID} from "../strata/sharedPresets";
const base={
 id:"no-loss-test",version:3,supersedesPolicyId:"previous",state:"APPROVED",
 strategyVersion:"V1.3",strategyParameterSetId:"champion",strategyParameterHash:"a".repeat(64),
 championSelectionReviewId:"review",championSelectionEvidenceHash:"a".repeat(64),
 championSelectedBy:"owner",championSelectedAt:new Date("2026-12-01T00:00:00Z"),
 capitalLimitCents:2500,maxEntryStakeCents:1500,maxEntryAllInCents:1500,
 maxOpenPositions:1,maxDailyLossCents:2500,maxTotalLossCents:2500,
 maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:15000,
 feePolicyVersion:"owner_attested_historical_terms_v1",feeSourceUrl:"immutable",
 feeFormulaVersion:"standard",requireFullDepth:true,entryTimeInForce:"IOC",
 entryLimitSource:"SIGNAL_REFERENCE_OFFER",policyHash:null,
 createdBy:"owner",approvedBy:"owner",approvedAt:new Date("2026-12-01T00:00:00Z"),
} satisfies V13ApprovedLiveMoneyPolicy;
const approved={...base,policyHash:computeV13LiveMoneyPolicyHash(base)};
const stake={cents:1500,revision:2,presetId:FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID,presetRevision:1,capitalCents:2500};
const gate=(ProductionExecutor.prototype as unknown as
 {isNoLossCapStake:(s:typeof stake,p:V13ApprovedLiveMoneyPolicy)=>boolean}).isNoLossCapStake;
test("only exact approved owner policy permits no-loss execution",()=>{
 const self={accountOwnerUserId:"owner",exchange:{mode:"LIVE"}};
 assert.equal(gate.call(self,stake,approved),true);
 assert.equal(gate.call(self,{...stake,presetId:"strata-fixed-15-dollar-v1"},approved),false);
 for(const invalid of [{...stake,presetRevision:0},{...stake,capitalCents:2499},{...stake,cents:1501}])
  assert.throws(()=>gate.call(self,invalid,approved),/no_loss_cap_owner_policy_mismatch/);
 assert.throws(()=>gate.call({accountOwnerUserId:null,exchange:{mode:"LIVE"}},stake,approved),/no_loss_cap_owner_policy_mismatch/);
 assert.throws(()=>gate.call({accountOwnerUserId:"owner",exchange:{mode:"PAPER"}},stake,approved),/no_loss_cap_owner_policy_mismatch/);
 assert.throws(()=>gate.call(self,stake,{...approved,maxEntryAllInCents:1501}),/no_loss_cap_owner_policy_mismatch/);
});


test("owner guard checks all 20% examples and refuses 1-cent stake or reserve expansion",()=>{
 const self={accountOwnerUserId:"owner",exchange:{mode:"LIVE"}};
 for(const [amount,capital,allIn] of [
   [500,2500,625],[10000,50000,12500],
   [99000,495000,123750],[2500000,12500000,3125000],
 ]){
   const limits={...base,capitalLimitCents:capital,maxEntryStakeCents:amount,maxEntryAllInCents:allIn,
     maxDailyLossCents:capital,maxTotalLossCents:capital};
   const policy={...limits,policyHash:computeV13LiveMoneyPolicyHash(limits)};
   const selected={...stake,cents:amount,capitalCents:capital,presetId:PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID};
   assert.equal(gate.call(self,selected,policy),true);
   assert.throws(()=>gate.call(self,{...selected,cents:amount+1},policy),/no_loss_cap_owner_policy_mismatch/);
   assert.throws(()=>gate.call(self,{...selected,capitalCents:capital+1},policy),/no_loss_cap_owner_policy_mismatch/);
   assert.throws(()=>gate.call(self,selected,{...policy,maxEntryAllInCents:allIn+1}),/no_loss_cap_owner_policy_mismatch/);
   assert.equal(gate.call(self,{...selected,presetId:"strata-test-c52c53-20pct-v1"},policy),false);
 }
});
