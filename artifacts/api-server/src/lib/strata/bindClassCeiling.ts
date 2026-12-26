import {createHash} from "node:crypto";
import {canonicalV13StrategyParameters, V13_CHAMPION_PARAMETER_SET} from "@workspace/v13-strategy";
import {CLASS_IOC_V2, CLASS_HASH, championCashTerms, matchesClassPolicy, type ClassExecutionCeiling} from "../v13ClassIocTerms";
import {computeV13LiveMoneyPolicyHash, type V13ApprovedLiveMoneyPolicy} from "../v13LiveMoneyRisk";
import {validDirectAccountRoundingEvidence} from "./directAccountRoundingEvidence";
import {controlledRunRules, policyDigest} from "./directRoundingReviewEvidence";
import {directRunPinned} from "./directPrecisionRollout";
import type {V13EntryCashRisk} from "../v13EntryCashRisk";
import type {V13ExecutionSignal} from "../v13ExecutionPlanner";

// Called ONLY on a classified first crossing or verified native zero recross, after the account's locked
// policy, owner, run and cash model are established independently. The source
// remains byte-identical. Returned terms are covered by the intent capability.
export function bindClassCeiling(p: V13ApprovedLiveMoneyPolicy, accountId: string, ownerId: string,
  s: {signal:V13ExecutionSignal;entry_offer:number;strategy_parameter_set_id:string;strategy_parameter_hash:string},
  cash: V13EntryCashRisk | undefined, env: NodeJS.ProcessEnv = process.env): ClassExecutionCeiling | null {
  const sha = env.RAILWAY_GIT_COMMIT_SHA;
  const e = cash?.roundingEvidence;
  if (!sha || !directRunPinned(sha, env) || env.STRATA_DIRECT_CHAMPION_IOC_V2_SHA !== sha ||
      env.STRATA_DIRECT_FIRST_READ_BATCH_SHA !== sha ||
      !accountId || !ownerId || !cash || !validDirectAccountRoundingEvidence(e) ||
      e.authorityExpiresAtMs !== null || e.releaseSha !== sha || e.accountId !== accountId ||
      e.routingRulesDigest !== controlledRunRules || e.documentationPolicyDigest !== policyDigest ||
      !p.policyHash || cash.policyHash !== p.policyHash ||
      p.policyHash !== computeV13LiveMoneyPolicyHash(p)) return null;
  const params = V13_CHAMPION_PARAMETER_SET.parameters;
  if (createHash("sha256").update(canonicalV13StrategyParameters(params)).digest("hex") !== CLASS_HASH) return null;
  const scoutMicros = 520000, confirmMicros = 530000;
  const executionCeilingMicros = s.signal === "SCOUT" ? Math.min(scoutMicros, params.scoutMaxOffer * 1e6)
    : s.signal === "CONFIRM" ? Math.min(confirmMicros, params.confirmMaxOffer * 1e6) : 0;
  const c: ClassExecutionCeiling = {
    ...(championCashTerms(p.maxEntryStakeCents,p.capitalLimitCents,p.maxEntryAllInCents)?{approvedCashCents:p.maxEntryStakeCents}:{}),
    version: CLASS_IOC_V2, signal: s.signal, observedOffer: s.entry_offer, executionCeilingMicros,
    scoutMicros, confirmMicros, parameterSetId:s.strategy_parameter_set_id, parameterHash:s.strategy_parameter_hash,
    accountId, ownerId, policyId:p.id, policyHash:p.policyHash, releaseSha:sha,
    runId:e.runId, controlEpoch:e.controlEpoch, generation:e.scopeGeneration,
    rulesDigest:e.routingRulesDigest, ownerDecisionDigest:e.ownerDecisionDigest, cashModel:cash.modelFingerprint,
  };
  return matchesClassPolicy(c,p) ? Object.freeze(c) : null;
}
