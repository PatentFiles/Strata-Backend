import type {PoolConfig} from "pg";
import {isUser, policyDigest, retainedDiagnostic} from "../lib/strata/directRoundingReviewEvidence";

export const login = "strata_direct_review_service";
export const writer = "strata_direct_review_writer";
const fail = (): never => { throw Error("direct_review_configuration_refused"); };
type Build = {revision: string | null; dirty: boolean | null; tree?:string|null; provenance?:string; sourceSha256: string};

export function configuration(env: NodeJS.ProcessEnv, build: Build | null, mode: string | undefined) {
  // No socket, pool or identity lookup unless explicitly invoked. Preflight
  // never opens a listener, even if the enable switch is set.
  if (mode !== "--preflight" && mode!=="--service-preflight" && !(["--serve","--serve-managed"].includes(mode??"") && env.STRATA_DIRECT_OWNER_REVIEW_ENABLED === "true"))
    return fail();
  if (env.NODE_ENV !== "production" || !build || build.dirty === true ||
      !build.revision || !/^[a-f0-9]{40}$/.test(build.revision) ||
      build.revision !== env.RAILWAY_GIT_COMMIT_SHA || !/^[a-f0-9]{64}$/.test(build.sourceSha256) ||
      !isUser(env.RAILWAY_PROJECT_ID) || !isUser(env.RAILWAY_ENVIRONMENT_ID) || !isUser(env.RAILWAY_SERVICE_ID) ||
      !isUser(env.STRATA_DIRECT_REVIEW_CUSTODY_ID)) return fail();
  if((mode==='--service-preflight'||mode==='--serve-managed')&&(env.RAILWAY_GIT_BRANCH!=='main'||build.dirty!==false||build.provenance!=='git-at-build'||!/^[a-f0-9]{40}$/.test(build.tree??'')))return fail();
  // Never share the app, worker, wallet or administrative DB environment.
  if (["DATABASE_URL","V13_DISPOSABLE_DATABASE_URL","SUPABASE_SERVICE_ROLE_KEY","PGPASSWORD",
    "KALSHI_PRIVATE_KEY","KALSHI_API_KEY_ID"].some(k=>env[k] !== undefined) ||
    ["LIVE_EXECUTION_ENABLED","V13_PRODUCTION_EXECUTION_ENABLED","FORWARD_TEST_PRODUCTION_WORKER_ENABLED"]
      .some(k=>env[k] !== undefined && env[k] !== "false")) return fail();
  const origin = env.STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN;
  if (!origin || !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin)) return fail();
  // One direct Supabase connection, no pooler role substitution, DSN query
  // overrides, fallback password, ambient host or unauthenticated TLS.
  const host = "db." + new URL(origin).hostname;
  const password = env.STRATA_DIRECT_REVIEW_DB_PASSWORD;
  if (!password || !password.trim() || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return fail();
  const db: PoolConfig = {user:login,password,host,port:5432,database:"postgres",max:3,
    ssl:{rejectUnauthorized:true,servername:host},application_name:"strata-direct-review",
    options:"-c search_path=pg_catalog",connectionTimeoutMillis:4000,idleTimeoutMillis:5000,
    statement_timeout:5000,query_timeout:6500};
  const runMode = env.STRATA_DIRECT_OWNER_RUN_SHA !== undefined;
  if (runMode && env.STRATA_DIRECT_OWNER_RUN_SHA !== build.revision) return fail();
  if (env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA!==undefined &&
      (!runMode||env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA!==build.revision||
       build.dirty!==false||build.provenance!=="git-at-build"||!/^[a-f0-9]{40}$/.test(build.tree??"")))return fail();
  const binding = Object.freeze({
    mode:"OWNER_ONLY" as const,projectId:env.RAILWAY_PROJECT_ID, environmentId:env.RAILWAY_ENVIRONMENT_ID,
    serviceId:env.RAILWAY_SERVICE_ID, issuerRevision:build.revision,
    issuerSourceDigest:build.sourceSha256, authIssuer:origin+"/auth/v1",
    diagnostic:retainedDiagnostic, documentationPolicyDigest:policyDigest,
  });
  const port = Number(env.PORT ?? "8080");
  if (!Number.isSafeInteger(port) || port<1 || port>65535) return fail();
  return {db,port,origin,scope:Object.freeze({custodyId:env.STRATA_DIRECT_REVIEW_CUSTODY_ID,binding,runMode})};
}
export type IssuerScope = ReturnType<typeof configuration>["scope"];
