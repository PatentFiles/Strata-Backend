import type { Pool } from "@workspace/db";
import { WARREN_V5_RULES, WARREN_V5_PARAMETER_HASH } from "./spec";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";
import { CHAMPION_RUNTIME_BOT } from "../../strata/ownedRuntimeScope";

/**
 * Owner-scoped, read-only V5 readiness. A report is NEVER a trade permit.
 * Counts are original live decision observations, not simulated trades,
 * independent finalized outcomes or an approved probability model.
 */
export const V5_READINESS_VERSION = "WARREN_V5_READINESS_V1" as const;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const count = (n: unknown) => {
  const v = Number(n);
  return Number.isSafeInteger(v) && v >= 0 ? v : 0;
};
type Query = Pick<Pool, "query">;
export type V5OwnerReadiness = Readonly<{
  version: typeof V5_READINESS_VERSION;
  accountId: string;
  activeSelection: string;
  originalIndependentMarkets: number;
  targetIndependentMarkets: number;
  independentMarketsRemaining: number;
  lastOriginalAt: string | null;
  originalObservationRecentlyRecorded: boolean;
  hasV5Schema: boolean;
  hasOwnerModelRelease: boolean;
  modelReleaseAdmitted: boolean;
  v5LiveOrdersEnabled: false;
  v5ArmReady: false;
  v5StartReady: false;
  v4RemainsSelected: boolean;
  submittedOrders: 0;
  financialWrites: 0;
  reasons: readonly string[];
}>;

/** Query the original owner-bound, source-timestamped rows from the existing
 * production history. A valid 120s market is ONE observation, regardless of
 * whether it produced PASS or BLOCKED decisions.
 */
export async function readV5OwnerReadiness(
  db: Query,
  owner: string,
  nowMs: number = Date.now(),
): Promise<V5OwnerReadiness> {
  if (!UUID.test(owner) || !Number.isSafeInteger(nowMs) || nowMs <= 0)
    throw Error("v5_readiness_owner_invalid");
  const selected = await db.query(
    "SELECT a.id,s.bot_id AS selected_bot FROM public.v13_production_account a "+
    "LEFT JOIN private.strata_owner_bot_selection s ON "+
    "s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id "+
    "WHERE a.owner_user_id=$1::uuid AND a.subaccount=1 AND a.exchange_index=2 LIMIT 2",
    [owner]);
  if (selected.rows.length !== 1 || typeof selected.rows[0]?.id !== "string")
    throw Error("v5_readiness_account_unverified");
  const account = selected.rows[0].id;
  const bot = String(selected.rows[0].selected_bot ?? CHAMPION_RUNTIME_BOT);
  const recorded = await db.query(
    "SELECT COUNT(DISTINCT market_ticker)::int AS market_count, "+
    "MAX(observed_at) AS last_observed "+
    "FROM private.strata_live_decision_log_v1 "+
    "WHERE execution_account_id=$1 AND owner_user_id=$2::uuid "+
    "AND strategy_version IN ('4.1.0','5.0.0-data') AND stage='OBSERVATION' "+
    "AND outcome IN ('PASS','BLOCKED') "+
    "AND market_ticker LIKE 'KXBTC15M-%' AND facts ? 'yesProbability' "+
    "AND CASE WHEN (facts->>'remainingMs') ~ '^[0-9]+$' "+
    "THEN (facts->>'remainingMs')::bigint ELSE NULL END "+
    "BETWEEN 115000 AND 125000",
    [account,owner]);
  const originalMarkets = count(recorded.rows[0]?.market_count);
  const lastValue = recorded.rows[0]?.last_observed;
  const lastMs = lastValue ? Date.parse(String(lastValue)) : Number.NaN;
  const lastOriginalAt = Number.isSafeInteger(lastMs) ?
    new Date(lastMs).toISOString() : null;
  const schema = await db.query(
    "SELECT to_regclass('private.strata_warren_v5_live_source') IS NOT NULL AS source_ready, "+
    "to_regclass('private.strata_warren_v5_model_release') IS NOT NULL AS model_ready, "+
    "EXISTS(SELECT 1 FROM information_schema.columns "+
    "WHERE table_schema='public' AND table_name='v13_production_intent' "+
    "AND column_name='v5_source_id') AS intent_ready");
  const ready = schema.rows.length === 1 &&
    schema.rows[0]?.source_ready === true &&
    schema.rows[0]?.model_ready === true &&
    schema.rows[0]?.intent_ready === true;
  let hasRelease = false;
  let admitted = false;
  if (ready) {
    const releases = await db.query(
      "SELECT admitted,expires_at,qualification_report "+
      "FROM private.strata_warren_v5_model_release "+
      "WHERE execution_account_id=$1 AND owner_user_id=$2::uuid "+
      "AND bot_parameter_hash=$3 "+
      "ORDER BY authorized_at DESC LIMIT 1",
      [account,owner,WARREN_V5_PARAMETER_HASH]);
    hasRelease = releases.rows.length === 1;
    const row = releases.rows[0];
    const expiryMs = row?.expires_at ? Date.parse(String(row.expires_at)) : Number.NaN;
    const report = row?.qualification_report;
    admitted = hasRelease && row.admitted === true && expiryMs > nowMs &&
      typeof report === "object" && report !== null && !Array.isArray(report) &&
      (report as Record<string,unknown>).admitted === true;
  }
  const reasons: string[] = [];
  if (!ready) reasons.push("V5_PRODUCTION_SCHEMA_NOT_APPLIED");
  if (originalMarkets < WARREN_V5_RULES.minIndependentSettledMarkets)
    reasons.push("V5_ORIGINAL_MARKET_SAMPLE_INSUFFICIENT");
  if (!admitted) reasons.push("V5_SIGNED_MODEL_RELEASE_NOT_QUALIFIED");
  // These are VERIFIED facts of the CURRENT code. A deployed future V5
  // runtime must replace them with verified signed readiness evidence.
  reasons.push("V5_LIVE_OWNER_ARM_START_NOT_CONNECTED",
    "V5_PRODUCTION_ORDER_TRANSPORT_NOT_QUALIFIED");
  return {
    version: V5_READINESS_VERSION,
    accountId: account, activeSelection: bot,
    originalIndependentMarkets: originalMarkets,
    targetIndependentMarkets: WARREN_V5_RULES.minIndependentSettledMarkets,
    independentMarketsRemaining: Math.max(0,
      WARREN_V5_RULES.minIndependentSettledMarkets - originalMarkets),
    lastOriginalAt,
    originalObservationRecentlyRecorded: lastOriginalAt !== null &&
      lastMs <= nowMs && nowMs-lastMs < 30*60_000,
    hasV5Schema: ready,
    hasOwnerModelRelease: hasRelease,
    modelReleaseAdmitted: admitted,
    v5LiveOrdersEnabled: false,
    v5ArmReady: false,
    v5StartReady: false,
    v4RemainsSelected: bot === STRIKE_WARREN_BOT,
    submittedOrders: 0,
    financialWrites: 0,
    reasons,
  };
}
