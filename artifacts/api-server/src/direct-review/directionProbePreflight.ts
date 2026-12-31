import type { Pool, PoolConfig } from "pg";
import type { IssuerScope } from "./config";
import { stagedService } from "./stagedService";
import { verifyDirectionCatalog } from "./directionProbeProfile";

const refused = () => Error("private_direction_connection_refused");

// Only a separately provisioned, non-serving check may open this connection.
// The login has no access to the owner, price or held-amount writers.
export function planDirectionProbe(env: NodeJS.ProcessEnv, mode: string | undefined,
  legacy: PoolConfig, scope: IssuerScope) {
  const sha = env.STRATA_DIRECTION_PROBE_SHA;
  const password = env.STRATA_DIRECTION_PROBE_PASSWORD;
  if (sha === undefined && password === undefined) return null;
  const b = scope.binding;
  if (mode !== "--service-preflight" || env.NODE_ENV !== "production" ||
      !scope.runMode || !Object.isFrozen(scope) || !Object.isFrozen(b) ||
      b.mode !== "OWNER_ONLY" || b.projectId !== stagedService.projectId ||
      b.serviceId !== stagedService.serviceId || b.environmentId !== stagedService.environmentId ||
      b.authIssuer !== stagedService.authIssuer || !/^[a-f0-9]{64}$/.test(b.issuerSourceDigest) ||
      !sha || !/^[a-f0-9]{40}$/.test(sha) || sha !== b.issuerRevision ||
      env.RAILWAY_GIT_BRANCH !== "main" || sha !== env.RAILWAY_GIT_COMMIT_SHA ||
      sha !== env.STRATA_DIRECT_OWNER_RUN_SHA || sha !== env.STRATA_DIRECT_HELD_CASH_SHA ||
      sha !== env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA ||
      env.STRATA_DIRECT_HELD_CASH_ENABLED !== "true" || env.STRATA_DIRECT_OWNER_REVIEW_ENABLED !== "true" ||
      env.STRATA_OFFLINE_ORDERS_DISABLED !== "true" ||
      ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"]
        .some(k => env[k] !== "false") ||
      !password?.trim() || typeof legacy.password !== "string" || !legacy.password.trim() ||
      password === legacy.password || !legacy.host || legacy.host !== "db."+new URL(stagedService.authIssuer).hostname ||
      legacy.user !== "strata_direct_review_service" || legacy.port !== 5432 ||
      legacy.database !== "postgres" || legacy.connectionString !== undefined ||
      !legacy.ssl || typeof legacy.ssl !== "object" || legacy.ssl.rejectUnauthorized !== true ||
      legacy.ssl.servername !== legacy.host || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
      Object.keys(env).some(k => /^(PG[A-Z_]+|STRATA_FLEX_OWNER_.*|DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|KALSHI_.*)$/.test(k)))
    throw refused();
  return {
    user: "strata_direction_probe", host: legacy.host, database: "postgres", port: 5432,
    password, ssl: { rejectUnauthorized: true, servername: legacy.host }, max: 1,
    application_name: "strata-direction-profile", options: "-c search_path=pg_catalog -c row_security=on -c default_transaction_read_only=on",
    connectionTimeoutMillis: 4000, idleTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 6000,
  } satisfies PoolConfig;
}

// No arguments from the owner. No call to any issuer or comparison function.
export async function readDirectionProfile(pool: Pool) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY");
    await c.query("SET LOCAL search_path=pg_catalog; SET LOCAL lock_timeout='1500ms'; SET LOCAL statement_timeout='5s'");
    await verifyDirectionCatalog(c);
    await c.query("ROLLBACK");
    return Object.freeze({
      event: "private_direction_profile_verified", executionAuthority: "NONE",
      ownerDecisionRecorded: false, workerStarted: false, tradingAuthorized: false,
      directionRunReady: false,
    } as const);
  } finally {
    // This one-shot connection is never lent to an owner request, even on success.
    c.release(true);
  }
}
