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
  entryDelayMs: 3000,
  bookMaxAgeMs: 1000,
  minRemainingMs: 20_000,
  maxEntriesPerMarket: 4,
  executionAuthority: "EXACT_OWNER_RELEASE_REQUIRED" as const,
});
export const WARREN_V5_PARAMETER_HASH = digest(WARREN_V5_RULES);
