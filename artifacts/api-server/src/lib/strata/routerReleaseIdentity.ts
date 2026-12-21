import { entryPolicyRuntimeState } from "./configuredStake";
import { deployedGitSha } from "./deployedGitSha";
import { REVIEWED_RELEASE } from "./reviewedRelease";

const POLICY_KEYS = [
  "entryPolicyRuntimeApproved",
  "entryPolicyLiveBlocked",
  "entryPolicyBlockReason",
  "entryPolicyRuntimeEnvName",
  "entryPolicyRuntimeExpectedValue",
  "entryPolicyRuntimeConfiguredState",
  "entryPolicyRuntimeConfiguredValue",
  "entryPolicyRuntimeConfiguredLength",
  "entryPolicyRuntimeHasLeadingOrTrailingWhitespace",
  "entryPolicyRuntimeDiagnosticReason",
] as const;

function championOrigin(value: string | undefined): string {
  if (!value) throw Error("champion_origin_missing");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw Error("champion_origin_invalid");
  }
  return url.origin;
}

/** Router health and reviewed-release SHAs must agree. C52 entry-policy
 * approval lives on the Champion process, so the Router must not report its
 * own missing approval env as the C52 runtime gate. */
export async function routerReviewedRelease(
  origin: string | undefined,
  send: typeof fetch = fetch,
  sha: string | null = deployedGitSha(),
): Promise<Record<string, unknown>> {
  const target = championOrigin(origin);
  const response = await send(target + "/api/strata/release", {
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { accept: "application/json" },
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok || body.repository !== REVIEWED_RELEASE.repository || body.commit !== REVIEWED_RELEASE.commit) {
    throw Error("champion_release_unverified");
  }
  if (typeof body.entryPolicyRuntimeApproved !== "boolean" || typeof body.entryPolicyLiveBlocked !== "boolean") {
    throw Error("champion_release_unverified");
  }
  const policy: Record<string, unknown> = {};
  for (const key of POLICY_KEYS) policy[key] = body[key] ?? null;
  return {
    ...REVIEWED_RELEASE,
    championId: body.championId,
    parameterHash: body.parameterHash,
    entryPolicyVersion: body.entryPolicyVersion,
    ...policy,
    deployedGitSha: sha,
  };
}

export function localReviewedRelease(): Record<string, unknown> {
  return {
    ...REVIEWED_RELEASE,
    ...entryPolicyRuntimeState(),
    deployedGitSha: deployedGitSha(),
  };
}
