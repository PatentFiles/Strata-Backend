import {cashAllocationPercentFromPresetId} from "./sharedPresets";

/**
 * Account-scoped, integer-microcash funding proof for the owner's selected
 * all-in stake. Selected stake is the maximum available cash budget and
 * must remain fully backed at every new entry, even when allocation <100%.
 *
 * This is NOT a daily/lifetime loss cutoff and never subtracts historical
 * losses or creates cash. Actual signed spendable Kalshi cash remains the
 * authority. It prevents a $50 stake from continuing as $0.77 tiny trades
 * after a $49.23 loss unless the owner explicitly lowers the selected stake.
 * Legacy approved presets retain their prior behavior until separately
 * reauthorized; no cross-account migration is implicit.
 */
export function selectedAllInCashBudgetFunded(input:{
 presetId:string|null|undefined,
 selectedBudgetCents:number|null,
 cashMicros:bigint|string,
 otherReservedMicros:bigint|string,
}):boolean {
 const percent=cashAllocationPercentFromPresetId(input.presetId);
 if(percent===null)return true;
 if(!Number.isSafeInteger(input.selectedBudgetCents) ||
    input.selectedBudgetCents===null ||
    input.selectedBudgetCents<500 || input.selectedBudgetCents>2500000)
   return false;
 try{
  const cash=BigInt(input.cashMicros);
  const reserved=BigInt(input.otherReservedMicros);
  return cash>=0n && reserved>=0n && reserved<=cash &&
    cash-reserved>=BigInt(input.selectedBudgetCents)*10000n;
 }catch{return false;}
}
