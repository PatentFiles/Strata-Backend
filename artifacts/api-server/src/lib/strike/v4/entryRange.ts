import type { ArmQuery, OwnerArmFence } from "../../strata/ownerArmContext";
import { digest, STRIKE } from "./spec";

/** Append the owner's price selection in the same transaction as the START
 * claim. A new ARM gets a fresh epoch. The record never authorizes an order,
 * increases sizing or changes the bot, account, policy or financial ledger. */
export async function recordStrikeEntryRange(db: ArmQuery, fence: OwnerArmFence, range: "ONE_TO_FIFTEEN") {
  if (range !== "ONE_TO_FIFTEEN" || fence.phase !== "STARTING") throw Error("strike_entry_range_invalid");
  const payload = { requestId: fence.requestId, ownerId: fence.ownerId, epoch: fence.epoch,
    accountId: fence.accountId, strategyId: STRIKE.id, range };
  const result = await db.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    SELECT 'strike-range:' || a.id || ':' || a.owner_control_epoch::text, a.id, 'STRIKE_ENTRY_RANGE', $5::jsonb, $6
    FROM public.v13_production_account a JOIN private.strata_owner_bot_selection s
      ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.owner_control_epoch=$3::bigint AND s.bot_id=$4
    RETURNING id`, [fence.accountId, fence.ownerId, fence.epoch, STRIKE.id, JSON.stringify(payload), digest(payload)]);
  if (result.rows.length !== 1) throw Error("strike_entry_range_selection_changed");
}

// The primary-key lookup runs in the existing account snapshot query. Restarts
// and concurrent API processes read the same range. Saved sizing stays local.
export const strikeRangeJoin = `LEFT JOIN public.v13_production_observation sr
  ON sr.id='strike-range:' || a.id || ':' || a.owner_control_epoch::text
  AND sr.account_id=a.id AND sr.kind='STRIKE_ENTRY_RANGE'`;
