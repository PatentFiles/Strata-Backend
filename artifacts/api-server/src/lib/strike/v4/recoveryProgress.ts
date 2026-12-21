import type { Pool } from "@workspace/db";
import { digest } from "./spec";
import { recoveryBackoffMs } from "./recovery";

export type RecoveryProgress = {
  intentId: string;
  clientOrderId: string;
  attempts: number;
  lastLookupAtMs: number | null;
  nextRetryAtMs: number | null;
  lastResult: string;
  lookupResult: string;
  classification: string;
};

const memory = new Map<string, RecoveryProgress>();

function key(accountId: string, intentId: string) {
  return `${accountId}:${intentId}`;
}

export function readMemoryRecoveryProgress(accountId: string, intentId: string) {
  return memory.get(key(accountId, intentId)) ?? null;
}

export function writeMemoryRecoveryProgress(accountId: string, progress: RecoveryProgress) {
  memory.set(key(accountId, progress.intentId), progress);
  return progress;
}

export function clearMemoryRecoveryProgress(accountId?: string) {
  if (!accountId) {
    memory.clear();
    return;
  }
  for (const item of [...memory.keys()]) if (item.startsWith(`${accountId}:`)) memory.delete(item);
}

export async function loadRecoveryProgress(pool: Pool, accountId: string, intentId: string): Promise<RecoveryProgress | null> {
  const cached = readMemoryRecoveryProgress(accountId, intentId);
  if (cached) return cached;
  try {
    const row = (await pool.query(
      "SELECT payload FROM v13_production_observation WHERE id=$1 AND account_id=$2",
      [`strike-recovery-progress-${intentId}`, accountId],
    )).rows[0];
    const payload = row?.payload && typeof row.payload === "object" ? row.payload as RecoveryProgress : null;
    if (payload?.intentId === intentId) return writeMemoryRecoveryProgress(accountId, payload);
  } catch {
    // Isolated fixtures may evaluate before observation storage is available.
  }
  return null;
}

export async function saveRecoveryProgress(pool: Pool, accountId: string, progress: RecoveryProgress) {
  writeMemoryRecoveryProgress(accountId, progress);
  const payload = { ...progress, ordersSubmitted: 0, cashChanged: false };
  try {
    await pool.query(`INSERT INTO v13_production_observation(id, account_id, kind, payload, digest, observed_at)
      VALUES($1,$2,'STRIKE_RECOVERY_PROGRESS',$3::jsonb,$4,now())
      ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload, digest=EXCLUDED.digest, observed_at=now()`,
    [`strike-recovery-progress-${progress.intentId}`, accountId, JSON.stringify(payload), digest(payload)]);
  } catch {
    // Progress remains in memory if the observation write is unavailable.
  }
  return progress;
}

export function nextRecoveryProgress(previous: RecoveryProgress | null, input: {
  intentId: string; clientOrderId: string; nowMs: number; result: string; lookupResult: string; classification: string;
}): RecoveryProgress {
  const attempts = (previous?.attempts ?? 0) + 1;
  return {
    intentId: input.intentId,
    clientOrderId: input.clientOrderId,
    attempts,
    lastLookupAtMs: input.nowMs,
    nextRetryAtMs: input.nowMs + recoveryBackoffMs(attempts),
    lastResult: input.result,
    lookupResult: input.lookupResult,
    classification: input.classification,
  };
}

export function recoveryRetryDue(progress: RecoveryProgress | null, nowMs: number) {
  return !progress?.nextRetryAtMs || nowMs >= progress.nextRetryAtMs;
}
