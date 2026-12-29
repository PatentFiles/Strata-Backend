import { createHash } from "node:crypto";
import type {V13ApprovedLiveMoneyPolicy} from "./v13LiveMoneyRisk";

export function computeV13LiveMoneyPolicyHash(
  policy: V13ApprovedLiveMoneyPolicy,
): string {
  const canonical = JSON.stringify({
    id: policy.id,
    version: policy.version,
    supersedesPolicyId: policy.supersedesPolicyId,
    state: policy.state,
    strategyVersion: policy.strategyVersion,
    strategyParameterSetId: policy.strategyParameterSetId,
    strategyParameterHash: policy.strategyParameterHash,
    // Preserve historical policy hashes byte-for-byte; v2 is explicitly bound.
    ...(policy.entryPolicyVersion == null ? {} : { entryPolicyVersion: policy.entryPolicyVersion }),
    championSelectionReviewId: policy.championSelectionReviewId,
    championSelectionEvidenceHash: policy.championSelectionEvidenceHash,
    championSelectedBy: policy.championSelectedBy,
    championSelectedAt: policy.championSelectedAt?.toISOString() ?? null,
    capitalLimitCents: policy.capitalLimitCents,
    maxEntryStakeCents: policy.maxEntryStakeCents,
    maxEntryAllInCents: policy.maxEntryAllInCents,
    maxOpenPositions: policy.maxOpenPositions,
    maxDailyLossCents: policy.maxDailyLossCents,
    maxTotalLossCents: policy.maxTotalLossCents,
    maxQuoteAgeMs: policy.maxQuoteAgeMs,
    maxFeeEvidenceAgeMs: policy.maxFeeEvidenceAgeMs,
    feePolicyVersion: policy.feePolicyVersion,
    feeSourceUrl: policy.feeSourceUrl,
    feeFormulaVersion: policy.feeFormulaVersion,
    requireFullDepth: policy.requireFullDepth,
    entryTimeInForce: policy.entryTimeInForce,
    entryLimitSource: policy.entryLimitSource,
    ...(policy.championDirectionMode==null && policy.championDirectionRevision==null ? {} : {
      championDirectionMode:policy.championDirectionMode,championDirectionRevision:policy.championDirectionRevision,
    }),
    createdBy: policy.createdBy,
    approvedBy: policy.approvedBy,
    approvedAt: policy.approvedAt?.toISOString() ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function decodePolicy(row: Record<string, unknown>): V13ApprovedLiveMoneyPolicy {
  const decoded: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) decoded[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
  for (const k of ["approvedAt", "championSelectedAt"]) if (decoded[k]) decoded[k] = new Date(decoded[k] as string);
  return decoded as V13ApprovedLiveMoneyPolicy;
}
