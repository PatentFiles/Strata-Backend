import { strikeExecutionAuthorized, strikeOwnerAllowed } from "./activation";
import { STRIKE } from "./spec";

export const STRIKE_SELECT_CONFIRM = "I_SELECT_STRIKE_V4_FOR_MY_OWN_STOPPED_ACCOUNT";

type Query = { query(sql: string, args?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };

export async function readStrikeSelection(db: Query, ownerId: string, accountId: string) {
  try {
    const rows = (await db.query(`SELECT owner_user_id, execution_account_id, strategy_id, release_sha
      FROM private.strata_owner_strike_selection WHERE owner_user_id=$1::uuid AND execution_account_id=$2`,
    [ownerId, accountId])).rows;
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

/** Selection is implemented and refused until activation authorization exists. */
export async function selectStrikeStrategy(db: Query, input: {
  ownerId: string; accountId: string; confirmation: string; releaseSha: string;
  stopped: boolean; flat: boolean; reservedMicros: string; unresolved: number;
}, env: NodeJS.ProcessEnv = process.env) {
  if (input.confirmation !== STRIKE_SELECT_CONFIRM) {
    return { ok: false as const, reason: "confirmation_required", selectionChanged: false as const, workerStarted: false as const };
  }
  if (!strikeExecutionAuthorized(env) || !strikeOwnerAllowed(input.ownerId, env)) {
    return { ok: false as const, reason: "STRIKE_LIVE_QUALIFICATION_INCOMPLETE", selectionChanged: false as const, workerStarted: false as const, ordersSubmitted: false as const };
  }
  if (!input.stopped || !input.flat || input.reservedMicros !== "0" || input.unresolved !== 0) {
    return { ok: false as const, reason: "account_not_stopped_flat", selectionChanged: false as const, workerStarted: false as const };
  }
  await db.query(`INSERT INTO private.strata_owner_strike_selection(owner_user_id, execution_account_id, strategy_id, release_sha)
    VALUES($1::uuid,$2,$3,$4)
    ON CONFLICT (execution_account_id) DO UPDATE SET strategy_id=EXCLUDED.strategy_id, release_sha=EXCLUDED.release_sha, selected_at=now()`,
  [input.ownerId, input.accountId, STRIKE.id, input.releaseSha]);
  return { ok: true as const, selectionChanged: true as const, workerStarted: false as const, strategyId: STRIKE.id };
}
