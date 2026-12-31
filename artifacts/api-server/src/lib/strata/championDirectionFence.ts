import type { ArmQuery } from "./ownerArmContext";
import { approvedFromRow } from "./approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";
import { V13_CHAMPION_PARAMETER_HASH, V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
/** Caller holds the account lock. A pending reversal must never launch the
 * original strategy, including when a request was delayed on another process.
 * This check only refuses. It cannot grant, start or change a run. */
export async function assertChampionDirectionDormant(
  tx: ArmQuery,
  owner: string,
  account: string,
  installed = true,
  reviewedDirection?: "REVERSED",
) {
  if (!installed && process.env.STRATA_CHAMPION_DIRECTION_REVIEW_ENABLED !== "true") {
    if (reviewedDirection !== undefined) throw Error("owner_arm_direction_scope_changed");
    return;
  }
  await tx.query("SELECT set_config('strata.direction_owner',$1,true)", [owner]);
  const { rows } = await tx.query(
    `SELECT c.mode FROM private.strata_champion_direction_choice c
    WHERE c.execution_account_id=$1 AND c.owner_user_id=$2::uuid AND NOT EXISTS(
      SELECT 1 FROM private.strata_owner_bot_selection b
       WHERE b.owner_user_id=c.owner_user_id AND b.execution_account_id=c.execution_account_id
        AND b.bot_id<>$3)
    ORDER BY direction_revision DESC LIMIT 1`,
    [account, owner, V13_CHAMPION_PARAMETER_SET.id],
  );
  // Review ran before the account lock. The latest row can now be Original,
  // absent or hidden by a different bot selection. None can stand in for
  // the reviewed reversal. A match still needs its own run authorization.
  if (reviewedDirection !== undefined &&
      (reviewedDirection !== "REVERSED" || rows.length !== 1 || rows[0]?.mode !== reviewedDirection))
    throw Error("owner_arm_direction_scope_changed");
  if (rows.length > 0 && rows[0]?.mode !== "ORIGINAL")
    throw Error("champion_direction_separate_authority_required");
  if (rows[0]?.mode === "ORIGINAL") await assertOriginalAnchor(tx,owner,account);
}

/**
 * The owner selected Original, but a prior run may still point at a direction
 * policy. Verify the original financial anchor before accepting that fallback.
 * The caller holds the owner account lock. This cannot create a run decision.
 */
export async function assertOriginalAnchor(
  tx: ArmQuery, owner: string, account: string,
  expected?: { policyId: string; policyHash: string },
) {
  const { rows } = await tx.query(
    `SELECT to_jsonb(p) AS policy
     FROM public.v13_production_account a
     JOIN public.v13_live_money_policy p ON p.execution_account_id=a.id AND p.id=a.policy_id
     JOIN private.strata_class_review_v2 v ON v.account_id=a.id AND v.owner_id=a.owner_user_id
       AND v.policy_id=p.id AND v.policy_hash=p.policy_hash AND v.confirmed_at=p.approved_at
     JOIN private.strata_current_class_v2 cr ON cr.policy_id=v.policy_id AND cr.decision=v.decision
     WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND p.state='APPROVED'
       AND p.created_by=$2::uuid::text AND p.approved_by=$2::uuid::text
       AND a.owner_held_policy->>'name'='HOLD_TO_SETTLEMENT_V1'
       AND a.owner_held_policy->>'ownerId'=a.owner_user_id::text
       AND a.owner_held_policy->>'accountId'=a.id
       AND a.owner_held_policy->>'policyId'=p.id
       AND a.owner_held_policy->>'policyHash'=p.policy_hash
       AND p.strategy_parameter_set_id=$3 AND p.strategy_parameter_hash=$4
     FOR SHARE OF p`,
    [account,owner,V13_CHAMPION_PARAMETER_SET.id,V13_CHAMPION_PARAMETER_HASH],
  );
  const row = rows.length === 1 ? rows[0]?.policy : null;
  const p = row && typeof row === "object" && !Array.isArray(row)
    ? approvedFromRow(row as Record<string,unknown>) : null;
  if (!p || !p.policyHash || computeV13LiveMoneyPolicyHash(p) !== p.policyHash ||
      (expected && (expected.policyId !== p.id || expected.policyHash !== p.policyHash)))
    throw Error("owner_arm_direction_scope_changed");
  return p;
}
