import test from "node:test";
import assert from "node:assert/strict";
import {STANDARD_PROPORTIONAL_PRESET,TEST_TWENTY_PERCENT_PRESET,FIXED_FIFTEEN_DOLLAR_PRESET,FIXED_FIFTEEN_NO_LOSS_CAP_PRESET,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET, CASH_ALL_IN_NO_LOSS_CAP_PRESET,makeCashAllInAllocationPreset} from "./sharedPresets";
import {resolveStrictPresetStake} from "./strictPresetStake";

const standard=STANDARD_PROPORTIONAL_PRESET;
function select(capitalBudgetCents:number, stakeCents:number, preset=standard){
  return resolveStrictPresetStake(preset,{
    presetId:preset.id,presetRevision:preset.revision,capitalBudgetCents,
  },capitalBudgetCents,stakeCents);
}

test("6% C52/C53 keeps exact stake, all-in, daily and total risk ratios",()=>{
  const samples=[
    {capital:2500,stake:150,allIn:200,daily:500,total:1500},
    {capital:50_000,stake:3000,allIn:4000,daily:10_000,total:30_000},
    {capital:2_500_000,stake:150_000,allIn:200_000,daily:500_000,total:1_500_000},
    {capital:41_666_667,stake:2_500_000,allIn:3_333_333,daily:8_333_333,total:25_000_000},
  ];
  for(const t of samples){
    const d=select(t.capital,t.stake);
    assert.equal(d.ok,true,JSON.stringify(t));
    if(!d.ok)continue;
    assert.deepEqual([
      d.limits.maxEntryStakeCents,d.limits.maxEntryAllInCents,
      d.limits.maxDailyLossCents,d.limits.maxTotalLossCents,
    ],[t.stake,t.allIn,t.daily,t.total]);
  }
});

test("separate 12% and 80% named presets require their own version",()=>{
  const twelve={...standard,id:"twelve-percent",revision:2,maxEntryStakeCents:300,
    maxEntryAllInCents:400,maxDailyLossCents:500,maxTotalLossCents:1500};
  const eighty={...standard,id:"eighty-percent",revision:5,maxEntryStakeCents:2000,
    maxEntryAllInCents:2250,maxDailyLossCents:2250,maxTotalLossCents:2500};
  assert.equal(select(2500,300,twelve).ok,true);
  assert.equal(select(2500,2000,eighty).ok,true);
  assert.equal(select(2500,2000,standard).ok,false);
  const wrong=resolveStrictPresetStake(twelve,{
    presetId:twelve.id,presetRevision:1,capitalBudgetCents:2500,
  },2500,300);
  assert.deepEqual(wrong,{ok:false,reason:"selected_risk_preset_revision_changed"});
});

test("stale cash, unapproved budget, mismatch, and hard $25k ceiling fail closed",()=>{
  const overCash=resolveStrictPresetStake(standard,{
    presetId:standard.id,presetRevision:standard.revision,capitalBudgetCents:2501,
  },2500,150);
  assert.equal(overCash.ok,false);
  const mismatch=select(2500,2000);
  assert.deepEqual(mismatch,{ok:false,reason:"stake_must_match_selected_proportional_preset"});
  const tiny=select(2000,120);
  assert.equal(tiny.ok,false);
  const cap=select(50_000_000,3_000_000);
  assert.equal(cap.ok,false);
  assert.equal(select(2500,150).ok,true);
});

test("explicit 20% test preset uses $25 cash for $5 stake and derives all limits",()=>{
 const d=select(2500,500,TEST_TWENTY_PERCENT_PRESET);
 assert.equal(d.ok,true,JSON.stringify(d));
 if(d.ok)assert.deepEqual([d.limits.capitalLimitCents,d.limits.maxEntryStakeCents,
  d.limits.maxEntryAllInCents,d.limits.maxDailyLossCents,d.limits.maxTotalLossCents,
  d.limits.maxQuoteAgeMs,d.limits.maxFeeEvidenceAgeMs],
  [2500,500,625,1000,1500,5000,15000]);
 assert.equal(select(2500,500,standard).ok,false,"6% must not silently turn into 20%");
 assert.equal(select(2500,500,TEST_TWENTY_PERCENT_PRESET).ok,true);
 const insufficient=resolveStrictPresetStake(TEST_TWENTY_PERCENT_PRESET,
  {presetId:TEST_TWENTY_PERCENT_PRESET.id,
   presetRevision:TEST_TWENTY_PERCENT_PRESET.revision,capitalBudgetCents:2500},2499,500);
 assert.equal(insufficient.ok,false);
});
test("large stakes require proportionally funded, explicitly chosen capital budget",()=>{
 const six=select(41_666_667,2_500_000,standard);
 const twenty=select(12_500_000,2_500_000,TEST_TWENTY_PERCENT_PRESET);
 for(const result of [six,twenty]){
  assert.equal(result.ok,true,JSON.stringify(result));
  if(result.ok)assert.equal(result.limits.maxEntryStakeCents,2_500_000);
 }
 assert.equal(select(2500,2_500_000,TEST_TWENTY_PERCENT_PRESET).ok,false);
 assert.equal(select(12_500_005,2_500_001,TEST_TWENTY_PERCENT_PRESET).ok,false);
});

test("fixed $15 entry and $45 daily ceiling never proportionally scale or reset cumulative limit",()=>{
 for(const capital of [4500,10000,50000]){
  const result=select(capital,1500,FIXED_FIFTEEN_DOLLAR_PRESET);
  assert.equal(result.ok,true,JSON.stringify(result));
  if(!result.ok)continue;
  assert.deepEqual([result.limits.capitalLimitCents,result.limits.maxEntryStakeCents,
   result.limits.maxEntryAllInCents,result.limits.maxDailyLossCents,result.limits.maxTotalLossCents],
   [capital,1500,1500,4500,1500]);
 }
 for(const capital of [1500,4499])assert.equal(select(capital,1500,FIXED_FIFTEEN_DOLLAR_PRESET).ok,false);
 assert.equal(select(10000,1501,FIXED_FIFTEEN_DOLLAR_PRESET).ok,false);
 const notFunded=resolveStrictPresetStake(FIXED_FIFTEEN_DOLLAR_PRESET,
  {presetId:FIXED_FIFTEEN_DOLLAR_PRESET.id,presetRevision:1,capitalBudgetCents:10000},9999,1500);
 assert.equal(notFunded.ok,false);
 const wrongVersion=resolveStrictPresetStake(FIXED_FIFTEEN_DOLLAR_PRESET,
  {presetId:FIXED_FIFTEEN_DOLLAR_PRESET.id,presetRevision:0,capitalBudgetCents:10000},10000,1500);
 assert.equal(wrongVersion.ok,false);
});

test("no-loss-cap opt-in never scales $15 entry with capital and refuses other preset revision",()=>{
 for(const cap of [1500,2500,10000,50000]){
   const result=select(cap,1500,FIXED_FIFTEEN_NO_LOSS_CAP_PRESET);
   assert.equal(result.ok,true,JSON.stringify(result));
   if(!result.ok)continue;
   assert.deepEqual([result.limits.capitalLimitCents,result.limits.maxEntryAllInCents,
     result.limits.maxDailyLossCents,result.limits.maxTotalLossCents],[cap,1500,cap,cap]);
 }
 assert.equal(select(1499,1500,FIXED_FIFTEEN_NO_LOSS_CAP_PRESET).ok,false);
 assert.equal(select(2500,1501,FIXED_FIFTEEN_NO_LOSS_CAP_PRESET).ok,false);
});


test("the $5 reference ratios apply exactly from $5 through $25,000 without daily or lifetime cutoff",()=>{
 const examples=[
   [500,2500,625],[10000,50000,12500],[99000,495000,123750],
   [2500000,12500000,3125000],
 ];
 for(const [stake,capital,allIn] of examples){
   const d=select(capital!,stake!,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET);
   assert.equal(d.ok,true,JSON.stringify({stake,capital,allIn,d}));
   if(!d.ok)continue;
   assert.deepEqual([d.stakeCents,d.limits.capitalLimitCents,
     d.limits.maxEntryAllInCents,d.limits.maxDailyLossCents,d.limits.maxTotalLossCents],
     [stake,capital,allIn,capital,capital]);
 }
 const oneCent=select(495005,99001,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET);
 assert.equal(oneCent.ok,true);
 if(oneCent.ok)assert.equal(oneCent.limits.maxEntryAllInCents,123751);
 assert.deepEqual(select(494999,99000,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET),
   {ok:false,reason:"proportional_no_loss_ratio_mismatch"});
 assert.equal(select(12500000,2500001,PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET).ok,false);
 const missingCash=resolveStrictPresetStake(PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET,
   {presetId:PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:495000},
   494999,99000);
 assert.equal(missingCash.ok,false);
});

test("all-in selected $5, $100, $990 and $25k each require NO cash multiplier",()=>{
 for(const stake of [500,10000,99000,2500000]){
  const decision=resolveStrictPresetStake(CASH_ALL_IN_NO_LOSS_CAP_PRESET,
    {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:stake},
    stake,stake);
  assert.equal(decision.ok,true,JSON.stringify({stake,decision}));
  if(!decision.ok)continue;
  assert.deepEqual([decision.stakeCents,decision.limits.capitalLimitCents,
    decision.limits.maxEntryStakeCents,decision.limits.maxEntryAllInCents,
    decision.limits.maxDailyLossCents,decision.limits.maxTotalLossCents],
    [stake,stake,stake,stake,stake,stake]);
  assert.equal(resolveStrictPresetStake(CASH_ALL_IN_NO_LOSS_CAP_PRESET,
    {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:stake},
    stake-1,stake).ok,false,"Cannot spend more than actual bot cash");
  assert.deepEqual(resolveStrictPresetStake(CASH_ALL_IN_NO_LOSS_CAP_PRESET,
    {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:stake*5},
    stake*5,stake),{ok:false,reason:"cash_all_in_allocation_or_budget_mismatch"},
    "Legacy 5x capital requirement must NOT be accepted as this policy");
 }
 for(const invalid of [0,499,2500001]){
  const d=resolveStrictPresetStake(CASH_ALL_IN_NO_LOSS_CAP_PRESET,
   {presetId:CASH_ALL_IN_NO_LOSS_CAP_PRESET.id,presetRevision:1,capitalBudgetCents:invalid},
   3000000,invalid);
  assert.equal(d.ok,false);
 }
});

test("cash allocation risk is part of selected stake, not an extra bankroll multiple",()=>{
 for(const [budget,pct,expected] of [
  [500,100,500],[2000,6,120],[10000,6,600],[10000,20,2000],
  [10000,100,10000],[100000,6,6000],[800000,20,160000],
  [800000,100,800000],[2500000,100,2500000],[500,1,5],
 ]){
  const p=makeCashAllInAllocationPreset(pct);
  const good=resolveStrictPresetStake(p,{
   presetId:p.id,presetRevision:1,capitalBudgetCents:budget},
   budget,expected);
  assert.equal(good.ok,true,JSON.stringify({budget,pct,good}));
  if(good.ok)assert.deepEqual([good.stakeCents,good.limits.capitalLimitCents,
    good.limits.maxEntryStakeCents,good.limits.maxEntryAllInCents,
    good.limits.maxDailyLossCents,good.limits.maxTotalLossCents],
    [expected,budget,expected,expected,budget,budget]);
  assert.equal(resolveStrictPresetStake(p,{presetId:p.id,presetRevision:1,
    capitalBudgetCents:budget},budget-1,expected).ok,false);
  assert.equal(resolveStrictPresetStake(p,{presetId:p.id,presetRevision:1,
    capitalBudgetCents:budget},budget,expected+1).ok,false);
  assert.equal(resolveStrictPresetStake(p,{presetId:p.id,presetRevision:0,
    capitalBudgetCents:budget},budget,expected).ok,false);
 }
});
