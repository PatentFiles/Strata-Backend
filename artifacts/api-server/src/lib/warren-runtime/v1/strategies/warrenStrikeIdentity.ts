import { WARREN_BOT as LEGACY_WARREN_BOT, WARREN_BOT_HASH as LEGACY_WARREN_BOT_HASH } from "./warrenBotIdentity";

/** User-facing Warren Buffett executes this independent STRIKE V4 identity. */
export const STRIKE_WARREN_BOT = "strike-quantitative-v4";
export const STRIKE_WARREN_BOT_HASH = "052de6269548d1cd4f041da469ca3c74f76997dcbeef22456018eb7222f0443e";
export { LEGACY_WARREN_BOT, LEGACY_WARREN_BOT_HASH };

export function isWarrenServiceBot(bot: unknown): boolean {
  return bot === STRIKE_WARREN_BOT || bot === LEGACY_WARREN_BOT;
}

export function warrenCatalogFingerprint(bot: string, championHash: string, championBot: string): string | null {
  if (bot === STRIKE_WARREN_BOT) return STRIKE_WARREN_BOT_HASH;
  if (bot === LEGACY_WARREN_BOT) return LEGACY_WARREN_BOT_HASH;
  if (bot === championBot) return championHash;
  return null;
}
