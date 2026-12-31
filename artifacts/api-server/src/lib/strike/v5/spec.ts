import { REBOUND } from "./confirmedRebound";
import { digest } from "../../warren-value/v3/spec";

/**
 * Independently versioned Warren strategy. Selection and model eligibility
 * are NEVER inherited from the separately deployed V4 owner bot.
 */
export const WARREN_V5_BOT_ID = "strike-quantitative-v5" as const;
export const WARREN_V5_VERSION = "5.0.0" as const;
export const WARREN_V5_RULES = Object.freeze({
  schema: "STRATA_WARREN_V5_RELEASE_1" as const,
  botId: WARREN_V5_BOT_ID,
  version: WARREN_V5_VERSION,
  marketSeries: "KXBTC15M",
  allowedModes: ["IOC", "POST_ONLY_GTC"] as const,
  minHoldoutMarkets: 80,
  minIndependentSettledMarkets: 400,
  requiredActualFilledMarkets: 100,
  maxCalibrationECE: 0.065,
  fundedRule: REBOUND,
  fundedMode: "YES_IOC_ONCE_HOLD_TO_SETTLEMENT",
  entryDelayMs: REBOUND.entryDelayMs,
  bookMaxAgeMs: 1000,
  minRemainingMs: 20_000,
  maxEntriesPerMarket: 4,
  executionAuthority: "EXACT_OWNER_RELEASE_REQUIRED" as const,
});
export const WARREN_V5_PARAMETER_HASH = digest(WARREN_V5_RULES);


/** Independent read-only V5 data collector. This is NOT a variant or alias
 * of the funded V5 bot: owner must make a NEW selection after qualification.
 */
export const WARREN_V5_DATA_BOT_ID = "strike-quantitative-v5-data" as const;
export const WARREN_V5_DATA_RULES = Object.freeze({
  schema: "WARREN_V5_ORIGINAL_LIVE_DATA_COLLECTION_1" as const,
  botId: WARREN_V5_DATA_BOT_ID,
  version: "5.0.0-data" as const,
  source: "EXISTING_BRTI_PUBLISHER",
  venue: "KALSHI_KXBTC15M_PUBLIC",
  oneMarketAtATime: true,
  scheduledEvaluationMs: 2_000,
  noTrading: true as const,
  noCredentials: true as const,
  noFinancialWrites: true as const,
});
export const WARREN_V5_DATA_PARAMETER_HASH = digest(WARREN_V5_DATA_RULES);

// A separate selection, review signature and parameter digest. These ceilings
// constrain the trial even if the owner later approves a larger account policy.
export const V5_TRIAL_ID = "strike-quantitative-v5-trial" as const;
export const TRIAL_LIMITS = Object.freeze({
  perOrderMicros:"15000000", totalLossMicros:"15000000", completedMarkets:100,
  profitReplenishesLossBudget:false,
});
export const V5_TRIAL_HASH=digest({bot:V5_TRIAL_ID,base:WARREN_V5_PARAMETER_HASH,limits:TRIAL_LIMITS});
export const TRIAL_CONSENT="I_ACCEPT_V5_REAL_MONEY_TRIAL_15_USD_CAP_AND_CUMULATIVE_LOSS_LIMIT_V1";
