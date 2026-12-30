import type { ArmQuery } from "./ownerArmContext";
import { canonical, digest, requireProof } from "../v13-production/types";
import {
  ORIGINAL,
  REVERSED,
  stageStoppedChoice,
  recheckStoppedChoice,
  type OwnerSnapshot,
  type DirectionReview,
} from "../v13-production/championDirection";

const deny = "direction_confirmation_not_bound";
const hex = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

// Bind the private comparison to the original clocks through evidence_digest.
// No tokens or provider bodies are stored. Ordinary V1 receipts stay intact.
export function directionEvidenceV2(locked: OwnerSnapshot, review: DirectionReview, inner: string) {
  return digest([
    "STOPPED_DIRECTION_CONFIRMATION_V2",
    inner,
    locked.sessionHash,
    locked.sessionExpires,
    locked.signedFlatAt,
    review.reviewedAt,
    review.expiresAt,
    review.binding,
  ]);
}

/**
 * Internal only. The authenticated API calls this under the account lock and
 * its existing AAL2 RLS context, before committing a stopped direction choice.
 * A preference, an existing class approval and this input each confer zero
 * execution authority. Never use one in place of a run decision.
 */
export async function readConfirmedDirectionInput(
  tx: ArmQuery,
  locked: OwnerSnapshot,
  review: DirectionReview,
  proof: Readonly<{ historyDigest: string; snapshotDigest: string }>,
  now: number,
  version: 1 | 2 = 1,
) {
  const s = locked,
    mode = review.preview.terms.next;
  requireProof(mode === REVERSED || mode === ORIGINAL, deny);
  requireProof(hex(proof.historyDigest) && hex(proof.snapshotDigest), deny);
  const original = stageStoppedChoice(
    { ...s, signedFlatAt: review.signedFlatAt },
    mode,
    review.reviewedAt,
  );
  requireProof(canonical(original) === canonical(review), deny);
  const decision = recheckStoppedChoice(
    review,
    s,
    { next: mode, acknowledged: true, binding: review.binding },
    now,
  );
  const inner = digest({ decision, history: proof.historyDigest, snapshot: proof.snapshotDigest });
  const receipt = version === 2 ? directionEvidenceV2(locked, review, inner) : inner;
  const row = await tx.query(
    `
    SELECT c.review_id,c.evidence_digest,c.direction_revision,c.mode,r.scoped_review,
           c.execution_authority, floor(extract(epoch FROM c.confirmed_at)*1000)::bigint::text confirmed
    FROM private.strata_champion_direction_choice c
    JOIN private.strata_champion_direction_review r
      USING (review_id,execution_account_id,owner_user_id,direction_revision,mode)
    JOIN public.v13_production_account a ON a.id=c.execution_account_id
      AND a.owner_user_id=c.owner_user_id AND a.policy_id=$6 AND a.key_fingerprint=$7
      AND a.owner_control_epoch=$8::bigint AND a.reserved_micros=0 AND a.blocked_reason IS NULL
      AND a.cash_precision_verified AND a.commissioned AND a.cash_micros=$9::bigint
      AND ((a.kill_switch AND NOT a.execution_enabled AND $10='STOPPED_DISABLED')
        OR (NOT a.kill_switch AND a.execution_enabled AND $10='STOPPED_ELIGIBLE'))
    JOIN public.strata_configured_stake st ON st.execution_account_id=a.id
      AND st.configured_stake_cents=$4 AND st.revision=$5 AND st.risk_capital_cents=$4
      AND st.risk_preset_revision=1 AND st.risk_preset_id='strata-cash-all-in-no-loss-v1'
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.execution_account_id=a.id
      AND p.state='APPROVED' AND p.policy_hash=$11
    JOIN private.strata_current_class_v2 cr ON cr.policy_id=p.id AND cr.decision=$12
    JOIN private.kalshi_account_worker_lease l ON l.execution_account_id=a.id
      AND l.owner_user_id=c.owner_user_id AND l.credential_fingerprint=a.key_fingerprint
      AND l.state='released' AND NOT l.arm_requested AND NOT l.account_kill
    WHERE c.execution_account_id=$1 AND c.owner_user_id=$2::uuid AND r.session_digest=$3
      AND c.review_id=$13 AND c.execution_authority IS FALSE
      AND r.created_at<=c.confirmed_at AND c.confirmed_at<r.expires_at
      AND r.expires_at>clock_timestamp() AND c.confirmed_at<=clock_timestamp()
      AND clock_timestamp() BETWEEN to_timestamp($14::double precision/1000)
        AND to_timestamp($14::double precision/1000)+interval '5 seconds'
      AND NOT EXISTS(SELECT FROM private.strata_champion_direction_choice newer
         WHERE newer.execution_account_id=c.execution_account_id
           AND newer.direction_revision>c.direction_revision)
      AND NOT EXISTS(SELECT FROM private.strata_owner_arm_attempt x
         WHERE x.execution_account_id=c.execution_account_id AND
          (x.control_epoch>a.owner_control_epoch OR (x.control_epoch=a.owner_control_epoch
             AND x.state IN ('PREPARING','READY','STARTING','STARTED'))))`,
    [
      s.accountId,
      s.ownerId,
      s.sessionHash,
      s.stakeCents,
      s.stakeRevision,
      s.policyId,
      s.credentialFingerprint,
      s.controlEpoch,
      String(s.availableMicros),
      s.stoppedState,
      s.policyHash,
      s.classDecision,
      review.binding,
      s.signedFlatAt,
    ],
  );
  const v = row.rows[0];
  requireProof(
    row.rows.length === 1 &&
      v &&
      v.execution_authority === false &&
      v.mode === (mode === ORIGINAL ? "ORIGINAL" : "REVERSED") &&
      v.direction_revision === decision.terms.revision &&
      v.review_id === review.binding &&
      v.evidence_digest === receipt &&
      canonical(v.scoped_review) === canonical(review) &&
      Number.isSafeInteger(Number(v.confirmed)) &&
      Number(v.confirmed) >= review.reviewedAt &&
      Number(v.confirmed) < review.expiresAt,
    deny,
  );
  const request = Object.freeze({
    kind: "STOPPED_CHAMPION_DIRECTION_INPUT_V1" as const,
    owner: s.ownerId,
    account: s.accountId,
    release: s.releaseSha,
    epoch: s.controlEpoch,
    credential: s.credentialFingerprint,
    selectionRevision: s.selectionRevision,
    policyId: s.policyId,
    predecessor: s.policyHash,
    classDecision: s.classDecision,
    stakeRevision: s.stakeRevision,
    allInCents: s.stakeCents,
    mode,
    directionRevision: decision.terms.revision,
    reviewId: review.binding,
    confirmation: receipt,
    executionAuthority: "NONE" as const,
  });
  return Object.freeze({ request, commitment: digest(request) });
}
