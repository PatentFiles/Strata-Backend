import {sha256} from "../lib/strata/directRoundingReviewEvidence";

export const APPROVE_DIRECT = "I_INDEPENDENTLY_APPROVE_DIRECT_ACCOUNT_ROUNDING_UNDER_REVIEWED_DOCUMENTATION_V1";
export const CONFIRM_DIRECT = "I_REVIEWED_THE_DIRECT_ACCOUNT_AND_ROUNDING_DOCUMENTATION_V1";

// Only a server-derived, rechecked scope is eligible. Keep the original V1
// decision serialization shared with the disposable transaction rehearsal.
export function directDecision(evidence: object, previewDigest: string, generation: number,
  issued: number, expires: number, evidenceDeadline: number,
  confirmation: typeof APPROVE_DIRECT | typeof CONFIRM_DIRECT = CONFIRM_DIRECT) {
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
      !Number.isSafeInteger(evidenceDeadline) || expires > evidenceDeadline || issued >= expires ||
      expires-issued > 2*60*60*1000 || !Number.isSafeInteger(generation) || generation<1) return null;
  const record = JSON.stringify({
    kind:"DIRECT_ACCOUNT_REVIEW_V1",evidence,confirmation,
    generation,issuedAtMs:issued,expiresAtMs:expires,previewDigest,
  });
  return {record,digest:sha256(record)};
}
