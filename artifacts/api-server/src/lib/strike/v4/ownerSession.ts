import type { Pool } from "@workspace/db";
import type { PersonalSessionControl } from "../../strata/personalExecutionSupervisor";
import { strikeExecutionAuthorized } from "./activation";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";

type Started = { ownerId: string; accountId: string; stoppingEntries: boolean };

const started = new Map<string, Started>();
let loop: Promise<void> | null = null;

export function strikeScheduledAccounts() {
  return [...started.values()];
}

export function strikeEntriesBlocked(accountId: string) {
  return [...started.values()].some(row => row.accountId === accountId && row.stoppingEntries);
}

function key(owner: string, account: string) {
  return `${owner}:${account}`;
}

async function selectedStrike(pool: Pool, owner: string, account: string) {
  const rows = (await pool.query(`SELECT s.bot_id, a.execution_enabled, a.kill_switch, a.blocked_reason
    FROM public.v13_production_account a
    LEFT JOIN private.strata_owner_bot_selection s
      ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid LIMIT 2`, [account, owner])).rows;
  return rows.length === 1 ? rows[0] : null;
}

async function loadWorker() {
  return import("./worker");
}

async function stopLoadedWorker() {
  const worker = await loadWorker();
  worker.stopStrikeWorker("strike-owner-session");
}

async function ensureLoop(pool: Pool, env: NodeJS.ProcessEnv) {
  if (loop || !strikeExecutionAuthorized(env)) return;
  // Keep construction of the shared owner controls inert. The production host
  // pulls vault exchange reads and fee modules that must not load until START.
  const [{ createProductionStrikeHost }, worker] = await Promise.all([
    import("./productionHost"),
    loadWorker(),
  ]);
  const boot = worker.startStrikeWorker("strike-owner-session", env);
  if (!boot.started && boot.reason !== "STRIKE_WORKER_ALREADY_RUNNING") return;
  loop = worker.runStrikeWorkerLoop(createProductionStrikeHost(env), { env, intervalMs: 1_000 })
    .then(() => undefined)
    .finally(() => { loop = null; });
}

/** Owner START schedules only the upgraded Warren engine. Boot and reconnect
 * never start a stopped account. */
export function createStrikeOwnerSession(pool: Pool, env: NodeJS.ProcessEnv = process.env): PersonalSessionControl {
  return {
    isScheduled(owner, account) {
      return started.has(key(owner, account));
    },
    async start(input) {
      if (input.action !== "START") return { ok: false, reason: "bot_runtime_action_invalid", workerStarted: false };
      const row = await selectedStrike(pool, input.userId, input.accountId);
      if (!row) return { ok: false, reason: "strike_account_scope_unverified", workerStarted: false };
      if (row.bot_id !== STRIKE_WARREN_BOT) return { ok: false, reason: "strike_selection_required", workerStarted: false };
      if (!strikeExecutionAuthorized(env)) return { ok: false, reason: "STRIKE_LIVE_DISABLED", workerStarted: false };
      if (row.kill_switch === true || row.execution_enabled !== true || row.blocked_reason) {
        return { ok: false, reason: "strike_account_not_ready", workerStarted: false };
      }
      const leased = await pool.query(`UPDATE private.kalshi_account_worker_lease
        SET state='owned', arm_requested=true, account_kill=false, released_at=NULL, heartbeat_at=clock_timestamp()
        WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND account_kill=false`, [input.accountId, input.userId]);
      if (leased.rowCount !== 1) return { ok: false, reason: "strike_lease_unavailable", workerStarted: false };
      started.set(key(input.userId, input.accountId), { ownerId: input.userId, accountId: input.accountId, stoppingEntries: false });
      await ensureLoop(pool, env);
      const worker = await loadWorker();
      if (!worker.strikeWorkerState()?.running) {
        started.delete(key(input.userId, input.accountId));
        return { ok: false, reason: "STRIKE_WORKER_UNAVAILABLE", workerStarted: false };
      }
      return { ok: true, reason: "strike_worker_scheduled", workerStarted: true };
    },
    async stop(input) {
      const current = started.get(key(input.userId, input.accountId));
      if (!current) return { workerStopped: true, managingExposure: false };
      await pool.query(`UPDATE private.kalshi_account_worker_lease
        SET arm_requested=false, heartbeat_at=clock_timestamp(),
            state=CASE WHEN $3='KILL' THEN 'killed' ELSE state END,
            account_kill=CASE WHEN $3='KILL' THEN true ELSE account_kill END
        WHERE execution_account_id=$1 AND owner_user_id=$2::uuid`, [input.accountId, input.userId, input.action ?? "STOP"]).catch(() => undefined);
      if (input.action === "KILL") {
        started.delete(key(input.userId, input.accountId));
      } else {
        // STOP blocks new entries. The cycle still manages an open position.
        current.stoppingEntries = true;
        const exposure = (await pool.query(`SELECT
          (SELECT count(*)::int FROM v13_production_position WHERE account_id=$1 AND quantity_hundredths<>0) AS positions,
          (SELECT count(*)::int FROM v13_production_intent WHERE account_id=$1 AND terminal IS NOT TRUE) AS intents`,
        [input.accountId])).rows[0];
        if (Number(exposure?.positions) === 0 && Number(exposure?.intents) === 0) started.delete(key(input.userId, input.accountId));
      }
      if (![...started.values()].length) await stopLoadedWorker();
      // Entry scheduling stops immediately. Exposure management may continue.
      return { workerStopped: true, managingExposure: started.has(key(input.userId, input.accountId)) };
    },
    async stopOwner(owner, action = "STOP") {
      const accounts = [...started.values()].filter(row => row.ownerId === owner);
      const results = await Promise.all(accounts.map(row => this.stop({ userId: owner, accountId: row.accountId, action })));
      return { workerStopped: results.every(row => row.workerStopped), managingExposure: results.some(row => row.managingExposure) };
    },
    async quiesce() {
      started.clear();
      await stopLoadedWorker();
      return { stopped: true, managingExposure: false };
    },
  };
}

/** Resume only accounts whose durable lease still shows an owner START.
 * Stopped, disarmed, or killed accounts stay stopped across process restart. */
export async function recoverStartedStrikeSessions(pool: Pool, env: NodeJS.ProcessEnv = process.env) {
  if (!strikeExecutionAuthorized(env)) return { resumed: 0 };
  const rows = (await pool.query(`SELECT a.id, a.owner_user_id::text AS owner_user_id
    FROM public.v13_production_account a
    JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
    WHERE s.bot_id=$1 AND w.state='owned' AND w.arm_requested=true AND w.account_kill=false
      AND a.execution_enabled=true AND a.kill_switch=false`, [STRIKE_WARREN_BOT])).rows;
  for (const row of rows) {
    started.set(key(String(row.owner_user_id), String(row.id)), {
      ownerId: String(row.owner_user_id), accountId: String(row.id), stoppingEntries: false,
    });
  }
  if (rows.length) await ensureLoop(pool, env);
  return { resumed: rows.length };
}
