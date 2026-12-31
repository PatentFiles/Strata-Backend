import type { Pool } from "@workspace/db";
import { deployedGitSha } from "../../strata/deployedGitSha";
import { liveV5Enabled, releaseQuery, verifiedRelease } from "./modelRelease";
import {trialRisk} from "./trialRisk";
import {fixedReceipt} from "./fixedRelease";
import { FIXED_ID,FIXED_HASH,V5_TRIAL_ID,V5_TRIAL_HASH,WARREN_V5_BOT_ID, WARREN_V5_RULES, WARREN_V5_PARAMETER_HASH } from "./spec";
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
  fixedReleaseVerified: boolean;
  reversalRisk: Awaited<ReturnType<typeof trialRisk>> | null;
  trialReleaseVerified: boolean;
  trialRisk: Awaited<ReturnType<typeof trialRisk>> | null;
  v5LiveOrdersEnabled: boolean;
  v5ArmReady: boolean;
  v5StartReady: boolean;
  v4RemainsSelected: boolean;
  submittedOrders: 0;
  financialWrites: 0;
  reasons: readonly string[];
}>;

/** Query the original owner-bound, source-timestamped rows from the existing
 * production history. A valid one-second reversal window is ONE observation, regardless of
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
    "SELECT a.id,s.bot_id AS selected_bot,s.policy_hash,s.bot_fingerprint,s.release_sha,a.fee_artifact_digest,a.execution_enabled,a.kill_switch,a.blocked_reason, "+
    "EXISTS(SELECT 1 FROM private.kalshi_account_worker_lease w WHERE w.execution_account_id=a.id "+
    "AND w.owner_user_id=a.owner_user_id AND w.state='owned' AND w.arm_requested AND NOT w.account_kill "+
    "AND w.heartbeat_at>clock_timestamp()-interval '15 seconds') AS lease_active FROM public.v13_production_account a "+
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
    "AND strategy_version IN ('5.0.0-data') AND stage='OBSERVATION' "+
    "AND outcome IN ('PASS','BLOCKED') "+
    "AND market_ticker LIKE 'KXBTC15M-%' AND facts ? 'yesProbability' "+
    "AND CASE WHEN (facts->>'remainingMs') ~ '^[0-9]+$' "+
    "THEN (facts->>'remainingMs')::bigint ELSE NULL END "+
    "BETWEEN 58001 AND 59000",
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
  const trial=bot===V5_TRIAL_ID;
  const fixed=bot===FIXED_ID;
  const hash=fixed?FIXED_HASH:trial?V5_TRIAL_HASH:WARREN_V5_PARAMETER_HASH;
  const budget=ready&&(fixed||trial)?await trialRisk(db,account,owner,fixed).catch(()=>null):null;
  let hasRelease = false;
  let admitted = false;
  if (ready) {
    const releaseSha=deployedGitSha();
    const releases=await db.query(releaseQuery,[account,owner,hash,releaseSha]);
    hasRelease=releases.rows.length===1;
    const scope={releaseSha,accountId:account,ownerId:owner,
      policyHash:String(selected.rows[0].policy_hash)};
    const receipt=fixed?fixedReceipt(releases.rows[0],scope,nowMs):verifiedRelease(releases.rows[0],scope,nowMs,trial);
    admitted=!!receipt&&(!(fixed||trial)||receipt.manifest.feeScheduleDigest===selected.rows[0].fee_artifact_digest);
  }
  const reasons: string[] = [];
  if (!ready) reasons.push("V5_PRODUCTION_SCHEMA_NOT_APPLIED");
  if (!fixed && originalMarkets < WARREN_V5_RULES.minIndependentSettledMarkets)
    reasons.push("V5_ORIGINAL_MARKET_SAMPLE_INSUFFICIENT");
  if (!admitted) reasons.push(fixed?"FIXED_REVERSAL_SIGNED_RELEASE_REQUIRED":trial?"V5_SIGNED_TRIAL_RELEASE_REQUIRED":"V5_SIGNED_MODEL_RELEASE_NOT_QUALIFIED");
  const canEnter=!(fixed||trial)||!!budget&&budget.remainingMicros!=="0";
  if(!canEnter) reasons.push(fixed?"FIXED_REVERSAL_BUDGET_UNAVAILABLE":"V5_TRIAL_BUDGET_UNAVAILABLE");
  const a=selected.rows[0];
  const exact=(fixed||trial||bot===WARREN_V5_BOT_ID) && a.bot_fingerprint===hash &&
    a.release_sha===deployedGitSha();
  if(!exact)reasons.push("V5_EXACT_OWNER_SELECTION_REQUIRED");
  if(!liveV5Enabled())reasons.push("V5_FUNDED_TRANSPORT_DISABLED");
  const qualified=exact && canEnter && admitted && liveV5Enabled() && !a.blocked_reason;
  return {
    version: V5_READINESS_VERSION,
    accountId: account, activeSelection: bot,
    originalIndependentMarkets: originalMarkets,
    targetIndependentMarkets: fixed?0:WARREN_V5_RULES.minIndependentSettledMarkets,
    independentMarketsRemaining: fixed?0:Math.max(0,
      WARREN_V5_RULES.minIndependentSettledMarkets - originalMarkets),
    lastOriginalAt,
    originalObservationRecentlyRecorded: lastOriginalAt !== null &&
      lastMs <= nowMs && nowMs-lastMs < 30*60_000,
    hasV5Schema: ready,
    hasOwnerModelRelease: !fixed && hasRelease,
    fixedReleaseVerified: fixed && admitted,
    reversalRisk: fixed?budget:null,
    modelReleaseAdmitted: !fixed && !trial && admitted,
    trialReleaseVerified: trial && admitted,
    trialRisk: trial?budget:null,
    v5LiveOrdersEnabled: qualified && a.execution_enabled===true && a.kill_switch===false && a.lease_active===true,
    v5ArmReady: qualified,
    v5StartReady: qualified && a.execution_enabled===true && a.kill_switch===false,
    v4RemainsSelected: bot === STRIKE_WARREN_BOT,
    submittedOrders: 0,
    financialWrites: 0,
    reasons,
  };
}
