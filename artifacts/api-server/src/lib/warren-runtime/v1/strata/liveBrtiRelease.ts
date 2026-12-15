/**
 * Live Kalshi BRTI source release pin.
 *
 * The dashboard reference is always read-only. Replacing the *execution*
 * source is a separate exact-release decision, explicitly enabled only on the
 * production service after the verified deployment. A malformed true flag
 * fails closed: never silently substitute an unrelated BTC provider.
 */
const SHA = /^[a-f0-9]{40}$/;

export type LiveBrtiMode = "legacy" | "kalshi_authenticated_5hz";

export function liveBrtiMode(
  deployedSha: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): LiveBrtiMode {
  if (env.STRATA_LIVE_BRTI_ENABLED !== "true") return "legacy";
  if (!SHA.test(deployedSha) ||
      env.NODE_ENV !== "production" ||
      env.RAILWAY_GIT_COMMIT_SHA !== deployedSha ||
      env.STRATA_LIVE_BRTI_SHA !== deployedSha ||
      env.STRATA_CF_BRTI_SHADOW_ENABLED !== "true" ||
      env.STRATA_CF_BRTI_5HZ_SHADOW_ENABLED !== "true") {
    throw new Error("brti_execution_release_not_qualified");
  }
  return "kalshi_authenticated_5hz";
}
