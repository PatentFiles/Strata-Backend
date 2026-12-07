import { V13_MAX_ENTRY_STAKE_CENTS } from "../v13LiveMoneyRisk";
import {
  scaleSharedRiskPreset, FIXED_FIFTEEN_DOLLAR_PRESET_ID, FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID, PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID, type SharedPreset, type ScaledPolicyLimits,
} from "./sharedPresets";

/**
 * Fixed-ratio mode: the authenticated owner chooses one named risk template
 * and an authorized capital budget. The server, never the browser, derives
 * stake and all policy ceilings using exact integer-cent arithmetic.
 * Manual entries cannot raise the chosen preset's stake allocation.
 */
export type StrictPresetSelection = {
  presetId: string;
  presetRevision: number;
  capitalBudgetCents: number;
};
export type StrictPresetDecision =
  | {ok:true;limits:ScaledPolicyLimits;stakeCents:number;selection:StrictPresetSelection}
  | {ok:false;reason:string};

export function resolveStrictPresetStake(
  preset:SharedPreset, selection:StrictPresetSelection, verifiedCashCents:number,
  requestedStakeCents:number,
):StrictPresetDecision {
  if (selection.presetId !== preset.id ||
      !Number.isSafeInteger(selection.presetRevision) ||
      selection.presetRevision !== preset.revision) {
    return {ok:false,reason:"selected_risk_preset_revision_changed"};
  }
  if (!Number.isSafeInteger(verifiedCashCents) || verifiedCashCents < 0 ||
      !Number.isSafeInteger(selection.capitalBudgetCents) ||
      selection.capitalBudgetCents < 150 ||
      selection.capitalBudgetCents > verifiedCashCents) {
    return {ok:false,reason:"risk_capital_budget_exceeds_fresh_cash"};
  }
  // Fixed-dollar mode never applies ratio scaling. The selected capital
  // ceiling must independently cover the $45 daily risk authorization and
  // remain fully funded; the cumulative $15 limit remains independent.
  if(preset.id===FIXED_FIFTEEN_DOLLAR_PRESET_ID||preset.id===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID){
    const cap=selection.capitalBudgetCents;
    if(cap<(preset.id===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID?preset.maxEntryAllInCents:preset.maxDailyLossCents) || cap<preset.maxEntryAllInCents ||
       requestedStakeCents!==preset.maxEntryStakeCents)
      return {ok:false,reason:"fixed_dollar_limit_or_stake_mismatch"};
    return {ok:true,limits:{
      capitalLimitCents:cap,maxEntryStakeCents:preset.maxEntryStakeCents,
      maxEntryAllInCents:preset.maxEntryAllInCents,
      maxDailyLossCents:preset.id===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID?cap:preset.maxDailyLossCents,
      maxTotalLossCents:preset.id===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID?cap:preset.maxTotalLossCents,
      maxQuoteAgeMs:preset.maxQuoteAgeMs,
      maxFeeEvidenceAgeMs:preset.maxFeeEvidenceAgeMs,
    },stakeCents:requestedStakeCents,selection};
  }
  // The 20% no-loss mode uses the *identical* integer-cent scaling algorithm
  // as the $5 starter. Only its daily and lifetime cutoff semantics differ.
  if(preset.id===PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID &&
     (preset.capitalLimitCents!==2500 || preset.maxEntryStakeCents!==500 ||
      preset.maxEntryAllInCents!==625 ||
      selection.capitalBudgetCents!==requestedStakeCents*5))
    return {ok:false,reason:"proportional_no_loss_ratio_mismatch"};
  const result=scaleSharedRiskPreset(preset,selection.capitalBudgetCents);
  if(!result.ok)return {ok:false,reason:result.reason};
  const stake=result.limits.maxEntryStakeCents;
  if (stake<150 || stake>V13_MAX_ENTRY_STAKE_CENTS) {
    return {ok:false,reason:"selected_preset_stake_outside_live_range"};
  }
  if (!Number.isSafeInteger(requestedStakeCents) ||
      requestedStakeCents !== stake) {
    return {ok:false,reason:"stake_must_match_selected_proportional_preset"};
  }
  if (result.limits.maxEntryAllInCents > verifiedCashCents ||
      result.limits.capitalLimitCents > verifiedCashCents) {
    return {ok:false,reason:"preset_all_in_risk_exceeds_available_cash"};
  }
  return {ok:true,limits:result.limits,stakeCents:stake,selection};
}
