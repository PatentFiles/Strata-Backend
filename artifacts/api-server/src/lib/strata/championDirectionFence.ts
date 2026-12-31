import type { ArmQuery } from "./ownerArmContext";
import { V13_CHAMPION_PARAMETER_SET } from "@workspace/v13-strategy";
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
}
