import { V13_MAX_ENTRY_STAKE_CENTS } from "../v13LiveMoneyRisk";

export interface SharedPreset {
  id: string;
  name: string;
  description: string;
  creatorUserId: string;
  creatorDisplayName: string | null;
  capitalLimitCents: number;
  maxEntryStakeCents: number;
  maxEntryAllInCents: number;
  maxDailyLossCents: number;
  maxTotalLossCents: number;
  maxQuoteAgeMs: number;
  maxFeeEvidenceAgeMs: number;
  minimumExitMicros: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface PolicyDraft {
  ownerUserId: string;
  executionAccountId: string | null;
  state: "DRAFT";
  capitalLimitCents: number;
  maxEntryStakeCents: number;
  maxEntryAllInCents: number;
  maxDailyLossCents: number;
  maxTotalLossCents: number;
  maxQuoteAgeMs: number;
  maxFeeEvidenceAgeMs: number;
  minimumExitMicros: number | null;
  maxOpenPositions: 1;
  approved: false;
  armed: false;
  started: false;
}

const FORBIDDEN = [
  "configuredStakeCents", "cash", "positions", "orders", "fills", "settlements",
  "pnl", "realizedPnl", "dailyLoss", "totalLoss", "credential", "privateKey",
  "executionAccountId", "workerRunning", "armed", "killSwitch", "ownerUserId",
];

export function presetFieldError(input: Record<string, unknown>): string | null {
  for (const key of FORBIDDEN) {
    if (key in input) return "preset_contains_account_state";
  }
  const name = input.name;
  if (typeof name !== "string" || name.trim().length < 1 || name.trim().length > 80) return "preset_name_invalid";
  const numbers: Array<[string, number, number]> = [
    ["capitalLimitCents", 1, 2_000_000_000],
    ["maxEntryStakeCents", 1, V13_MAX_ENTRY_STAKE_CENTS],
    ["maxEntryAllInCents", 1, 2_000_000_000],
    ["maxDailyLossCents", 1, 2_000_000_000],
    ["maxTotalLossCents", 1, 2_000_000_000],
    ["maxQuoteAgeMs", 1, 15_000],
    ["maxFeeEvidenceAgeMs", 1, 15_000],
    ["minimumExitMicros", 1, 999_999],
  ];
  const values = new Map<string, number>();
  for (const [key, min, max] of numbers) {
    const value = input[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) return `${key}_invalid`;
    values.set(key, value);
  }
  const capital = values.get("capitalLimitCents")!;
  const stake = values.get("maxEntryStakeCents")!;
  const allIn = values.get("maxEntryAllInCents")!;
  const daily = values.get("maxDailyLossCents")!;
  const total = values.get("maxTotalLossCents")!;
  if (allIn < stake || allIn > capital || daily > capital || total > capital) return "preset_limits_inconsistent";
  if (input.maxOpenPositions !== undefined && input.maxOpenPositions !== 1) return "max_open_positions_fixed";
  return null;
}

export function canEditPreset(preset: SharedPreset, actorUserId: string): boolean {
  return preset.creatorUserId === actorUserId;
}

/** Copies configuration into the caller's draft. It does not approve, arm, start, or change the preset. */
export function applyPresetToDraft(actorUserId: string, preset: SharedPreset, executionAccountId: string | null): PolicyDraft {
  return {
    ownerUserId: actorUserId,
    executionAccountId,
    state: "DRAFT",
    capitalLimitCents: preset.capitalLimitCents,
    maxEntryStakeCents: preset.maxEntryStakeCents,
    maxEntryAllInCents: preset.maxEntryAllInCents,
    maxDailyLossCents: preset.maxDailyLossCents,
    maxTotalLossCents: preset.maxTotalLossCents,
    maxQuoteAgeMs: preset.maxQuoteAgeMs,
    maxFeeEvidenceAgeMs: preset.maxFeeEvidenceAgeMs,
    minimumExitMicros: preset.minimumExitMicros,
    maxOpenPositions: 1,
    approved: false,
    armed: false,
    started: false,
  };
}

/**
 * Immutable, non-authoritative Strata starter template. Dollar values are
 * BASELINE RATIOS only, not funded cash and never an approved policy.
 * A minimum exit floor has to be reviewed separately by every owner.
 */
export const STANDARD_PROPORTIONAL_PRESET_ID = "strata-standard-c52c53-v1";

export const STANDARD_PROPORTIONAL_PRESET: SharedPreset = {
  id: STANDARD_PROPORTIONAL_PRESET_ID,
  name: "Standard C52/C53 — 6% entry",
  description: "Scales $25 reference capital: 6% stake, 8% fee-inclusive, 20% daily and 60% cumulative loss ceilings. Review-only, not an approval.",
  creatorUserId: "SYSTEM",
  creatorDisplayName: "Strata",
  capitalLimitCents: 2500,
  maxEntryStakeCents: 150,
  maxEntryAllInCents: 200,
  maxDailyLossCents: 500,
  maxTotalLossCents: 1500,
  maxQuoteAgeMs: 5000,
  maxFeeEvidenceAgeMs: 15000,
  minimumExitMicros: 0, // NO EXIT FLOOR IS APPROVED BY THIS TEMPLATE.
  revision: 1,
  createdAt: "2026-10-14T00:00:00Z",
  updatedAt: "2026-10-14T00:00:00Z",
};

/**
 * Deliberately higher-risk owner-selected test preset. At verified $25 capital
 * it permits $5 gross entry (20%), $6.25 fee-inclusive, $10 daily, $15 total.
 * It is NOT selected/approved automatically; same strict backend enforcement.
 */
export const TEST_TWENTY_PERCENT_PRESET_ID = "strata-test-c52c53-20pct-v1";
export const TEST_TWENTY_PERCENT_PRESET: SharedPreset = {
  ...STANDARD_PROPORTIONAL_PRESET,
  id: TEST_TWENTY_PERCENT_PRESET_ID,
  name: "Live Start — 20% Allocation",
  description: "Explicit opt-in. $25 capital: $5 entry, $6.25 fee-inclusive, $10 daily / $15 total loss. Larger potential losses; no automatic activation.",
  maxEntryStakeCents: 500,
  maxEntryAllInCents: 625,
  maxDailyLossCents: 1000,
  maxTotalLossCents: 1500,
  revision: 1,
};
/**
 * Explicit high-risk owner selection: one entry may consume the ENTIRE funded
 * budget. Fee-inclusive spending remains capped at available cash; this is
 * NOT leverage and will not guarantee filling the displayed gross stake.
 * Default onboarding continues to select the safer existing 20% or 6% preset.
 */
export const FULL_BALANCE_ALL_IN_PRESET_ID="strata-full-cash-all-in-v1";
export const FULL_BALANCE_ALL_IN_PRESET:SharedPreset={
 ...STANDARD_PROPORTIONAL_PRESET,
 id:FULL_BALANCE_ALL_IN_PRESET_ID,
 name:"Full cash - 100% all-in (high risk)",
 description:"Explicit opt-in: permits up to 100% of verified cash for ONE fee-inclusive entry. Fees and reservations count toward the cap. A full loss can exhaust the account; no borrowed funds or automatic trading.",
 maxEntryStakeCents:2500,
 maxEntryAllInCents:2500,
 maxDailyLossCents:2500,
 maxTotalLossCents:2500,
 revision:1,
};
/**
 * Account-neutral, owner-opt-in FIXED DOLLAR policy. Unlike ratio presets,
 * its ceilings never scale with the owner's available balance. A $100 capital
 * selection is only a proposed account risk ceiling, not a cash transfer.
 * An existing cumulative $15 limit is deliberately preserved; changing
 * it requires a separate explicit versioned policy decision.
 */
export const FIXED_FIFTEEN_DOLLAR_PRESET_ID = "strata-fixed-15-dollar-v1";
export const FIXED_FIFTEEN_DOLLAR_PRESET: SharedPreset = {
  ...STANDARD_PROPORTIONAL_PRESET,
  id: FIXED_FIFTEEN_DOLLAR_PRESET_ID,
  name: "Fixed $15 all-in entry (no percentage allocation)",
  description: "Exactly $15 maximum fee-inclusive debit per entry, $45 daily loss limit, and $15 cumulative limit (only where the current approved limit already equals $15). Select and approve a separate funded capital ceiling; other cumulative limits require separate explicit review. The smaller limit applies.",
  capitalLimitCents: 10_000,
  maxEntryStakeCents: 1_500,
  maxEntryAllInCents: 1_500,
  maxDailyLossCents: 4_500,
  maxTotalLossCents: 1_500,
  revision: 1,
};

/** Explicit owner opt-in: no automatic account mutation or lifetime cap. */
export const FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID = "strata-fixed-15-no-loss-cap-v1";
export const FIXED_FIFTEEN_NO_LOSS_CAP_PRESET:SharedPreset={
 ...FIXED_FIFTEEN_DOLLAR_PRESET,
 id:FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID,
 name:"Fixed $15 all-in, no loss cutoff",
 description:"Opt-in $15 fee-inclusive entry, with no daily or lifetime loss limit. This does not increase actual exchange cash or erase any loss history. Other risk checks remain mandatory.",
 maxDailyLossCents:4500,maxTotalLossCents:4500,revision:1,
};
/**
 * Explicitly owner-selected alternative to the original $5 / $25 (20%) preset.
 * Every stake retains identical percentages and the existing fee-inclusive
 * risk reserve. No change is made to the original preset or other accounts.
 * Historical realized losses are never a cash deposit or a negative balance.
 *
 * The legacy schema requires positive loss columns; this special mode stores
 * the owner's approved capital as a compatibility value for both. The
 * order-authorization gate uses the persisted preset identity, not that number.
 */
export const PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID = "strata-20pct-no-loss-cap-v1";
export const PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET:SharedPreset={
  ...TEST_TWENTY_PERCENT_PRESET,
  id:PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID,
  name:"$5 baseline ratio — 20% stake, no daily/lifetime loss cutoff",
  description:"$5 stake per $25 allocated cash, $6.25 fee-inclusive entry ceiling. Scales with every explicitly approved $5–$25,000 stake, requires five times stake in verified capital, and has no historical-loss admission cutoff. No leverage, trading activation, or cash credit.",
  maxDailyLossCents:2500,
  maxTotalLossCents:2500,
  revision:1,
};
/**
 * Owner-consented all-in stake. This is NOT the obsolete 5x-capital or
 * additional 25% fee allowance: if the owner selects $5, no entry may reserve
 * or debit more than $5 in total, including both entry and protective-exit
 * cost reserves. Actual executable gross is calculated from orderbook prices
 * and the approved exact fee schedule, rounded DOWN to whole contracts.
 *
 * The positive capital/loss columns are compatibility values exactly equal
 * to selected stake. They do not represent a deposit, fixed lifetime wallet
 * limit, or restoration of historical losses. Actual signed cash remains
 * authoritative. No other preset or existing owner is silently modified.
 */
export const CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID="strata-cash-all-in-no-loss-v1";
export const CASH_ALL_IN_NO_LOSS_CAP_PRESET:SharedPreset={
 ...FULL_BALANCE_ALL_IN_PRESET,
 id:CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID,
 name:"My all-in stake (fees included, no loss-history cutoff)",
 description:"Choose $5 to $25,000 per entry. The maximum total cash consumed by a trade, including entry and protective-exit reserves, equals that amount. No 5x required capital, no extra 25% fee allowance, no daily or lifetime realized-loss admission block. Every order is bounded by actual verified bot cash and market liquidity.",
 capitalLimitCents:2500,
 maxEntryStakeCents:2500,
 maxEntryAllInCents:2500,
 maxDailyLossCents:2500,
 maxTotalLossCents:2500,
 revision:1,
};
/**
 * The selected stake is the wallet budget; allocation is a percentage of
 * that selected stake, not an account percentage or extra capital multiplier.
 * Trade ceiling INCLUDING all fees and protective-exit reserves is
 * floor(selectedStakeCents * allocationPercent / 100).
 * The old policy's daily/lifetime columns remain archival compatibility
 * data; no loss-history gate is applied for these owner-approved presets.
 */
export const CASH_ALL_IN_ALLOCATION_PREFIX="strata-cash-all-in-allocation-";
export function cashAllocationPercentFromPresetId(id:string|null|undefined):number|null{
 if(id===CASH_ALL_IN_NO_LOSS_CAP_PRESET_ID)return 100;
 const match=typeof id==="string"?
  /^strata-cash-all-in-allocation-([0-9]{1,3})pct-v1$/.exec(id):null;
 if(!match)return null;
 const n=Number(match[1]);
 return Number.isInteger(n)&&n>=1&&n<=100?n:null;
}
export function makeCashAllInAllocationPreset(percent:number):SharedPreset {
 if(!Number.isInteger(percent)||percent<1||percent>100)
  throw new RangeError("allocation_percent_outside_1_to_100");
 const allocated=Math.floor(2500*percent/100);
 return {...CASH_ALL_IN_NO_LOSS_CAP_PRESET,
  id:CASH_ALL_IN_ALLOCATION_PREFIX+percent+"pct-v1",
  name:percent+"% of selected stake (all trading costs included)",
  description:percent+"% of the selected stake is the TOTAL per-trade cash exposure, including all fees and protective-exit reserves. No 5x capital or historical-loss cutoff.",
  maxEntryStakeCents:allocated,maxEntryAllInCents:allocated,
  revision:1};
}
export const CASH_ALL_IN_ALLOCATION_PRESETS=Array.from({length:100},(_,i)=>
 makeCashAllInAllocationPreset(i+1));
export function isNoHistoricalLossLimitPresetId(id:string|null|undefined):boolean {
  return id===FIXED_FIFTEEN_NO_LOSS_CAP_PRESET_ID ||
    id===PROPORTIONAL_TWENTY_NO_LOSS_CAP_PRESET_ID ||
    cashAllocationPercentFromPresetId(id)!==null;
}
export interface ScaledPolicyLimits {
  capitalLimitCents: number;
  maxEntryStakeCents: number;
  maxEntryAllInCents: number;
  maxDailyLossCents: number;
  maxTotalLossCents: number;
  maxQuoteAgeMs: number;
  maxFeeEvidenceAgeMs: number;
}

/**
 * Compute a preview using *integer* arithmetic; every monetary bound rounds
 * DOWN to a cent, so rounding can never grant more risk than the named preset.
 * Timing and 1-position limits stay fixed. This does not set the live stake,
 * alter any approved policy, or establish that one Kalshi contract is affordable.
 */
export function scaleSharedRiskPreset(
  preset: SharedPreset,
  selectedCapitalCents: number,
): { ok: true; limits: ScaledPolicyLimits; minimumExitMicros: number | null } |
   { ok: false; reason: string } {
  if (!Number.isSafeInteger(selectedCapitalCents) ||
      selectedCapitalCents < 1 || selectedCapitalCents > 2_000_000_000) {
    return { ok: false, reason: "selected_capital_invalid" };
  }
  if (presetFieldError({
    ...preset,
    minimumExitMicros: preset.minimumExitMicros > 0 ? preset.minimumExitMicros : 1,
  }) !== null) {
    return { ok: false, reason: "preset_limits_invalid" };
  }
  const ratio = (referenceCents: number): number =>
    Number((BigInt(referenceCents) * BigInt(selectedCapitalCents)) /
      BigInt(preset.capitalLimitCents));
  const limits: ScaledPolicyLimits = {
    capitalLimitCents: selectedCapitalCents,
    maxEntryStakeCents: ratio(preset.maxEntryStakeCents),
    maxEntryAllInCents: ratio(preset.maxEntryAllInCents),
    maxDailyLossCents: ratio(preset.maxDailyLossCents),
    maxTotalLossCents: ratio(preset.maxTotalLossCents),
    maxQuoteAgeMs: preset.maxQuoteAgeMs,
    maxFeeEvidenceAgeMs: preset.maxFeeEvidenceAgeMs,
  };
  if (limits.maxEntryStakeCents < 1 || limits.maxEntryAllInCents < 1 ||
      limits.maxDailyLossCents < 1 || limits.maxTotalLossCents < 1 ||
      limits.maxEntryStakeCents > V13_MAX_ENTRY_STAKE_CENTS ||
      limits.maxEntryStakeCents > limits.maxEntryAllInCents ||
      limits.maxEntryAllInCents > selectedCapitalCents) {
    return { ok: false, reason: "scaled_limits_outside_valid_range" };
  }
  return {
    ok: true,
    limits,
    minimumExitMicros: preset.minimumExitMicros > 0 ? preset.minimumExitMicros : null,
  };
}
