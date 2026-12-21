/** STRIKE live execution stays disabled unless every activation gate is present.
 * Isolated tests may authorize a disposable lifecycle. Production requires the
 * explicit STRATA_STRIKE_V4_LIVE_ENABLED flag; START remains an owner action. */
const DISPOSABLE = /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/;

export function strikeIsolatedExecution(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV !== "test" || env.STRATA_STRIKE_V4_ISOLATED_EXECUTION !== "true") return false;
  if (env.STRATA_STRIKE_V4_MEMORY_CUSTODY === "true") return true;
  const url = env.V13_DISPOSABLE_DATABASE_URL ?? env.DATABASE_URL ?? "";
  return DISPOSABLE.test(url) && url === (env.DATABASE_URL ?? url);
}

export function strikeLiveEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  // Public self-service: no owner UUID allowlist and no deployment SHA pin.
  // Real-money activation still requires the explicit platform live flag.
  return env.NODE_ENV === "production" && env.STRATA_STRIKE_V4_LIVE_ENABLED === "true";
}

export function strikeOwnerAllowed(_ownerId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return strikeIsolatedExecution(env) || strikeLiveEnabled(env);
}

export function strikeExecutionAuthorized(env: NodeJS.ProcessEnv = process.env): boolean {
  return strikeIsolatedExecution(env) || strikeLiveEnabled(env);
}
