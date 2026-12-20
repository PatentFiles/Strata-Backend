/** STRIKE live execution stays disabled unless every activation gate is present.
 * Isolated tests may authorize a disposable lifecycle. Production remains off. */
const SHA = /^[a-f0-9]{40}$/;
const DISPOSABLE = /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/;

export function strikeIsolatedExecution(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "test" || env.STRATA_STRIKE_V4_ISOLATED_EXECUTION !== "true") return false;
  if (env.STRATA_STRIKE_V4_MEMORY_CUSTODY === "true") return true;
  const url = env.V13_DISPOSABLE_DATABASE_URL ?? env.DATABASE_URL ?? "";
  return DISPOSABLE.test(url) && url === (env.DATABASE_URL ?? url);
}

export function strikeLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const sha = env.RAILWAY_GIT_COMMIT_SHA ?? "";
  return env.NODE_ENV === "production"
    && env.STRATA_STRIKE_V4_LIVE_ENABLED === "true"
    && SHA.test(sha)
    && env.STRATA_STRIKE_V4_LIVE_SHA === sha
    && typeof env.STRATA_STRIKE_V4_OWNER_ALLOWLIST === "string"
    && env.STRATA_STRIKE_V4_OWNER_ALLOWLIST.split(",").some(id => /^[a-f0-9-]{36}$/i.test(id.trim()));
}

export function strikeOwnerAllowed(ownerId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (strikeIsolatedExecution(env)) return true;
  if (!strikeLiveEnabled(env)) return false;
  return (env.STRATA_STRIKE_V4_OWNER_ALLOWLIST ?? "").split(",").map(id => id.trim()).includes(ownerId);
}

export function strikeExecutionAuthorized(env: NodeJS.ProcessEnv = process.env): boolean {
  return strikeIsolatedExecution(env) || strikeLiveEnabled(env);
}
