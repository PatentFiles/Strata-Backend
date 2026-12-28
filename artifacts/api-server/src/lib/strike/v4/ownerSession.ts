import type { Pool } from "@workspace/db";
import { disarmWorkerLease, type PersonalSessionControl } from "../../strata/personalExecutionSupervisor";
import { strikeExecutionAuthorized } from "./activation";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";
import {approvedStrikeStakeMicros,stakeFloorReached} from "./stakeBudget";
import { unresolvedEconomicExposureSQL } from "../../strata/economicExitDischargeScope";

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
  const rows = (await pool.query(`SELECT s.bot_id, a.execution_enabled, a.kill_switch, a.blocked_reason,
      a.cash_micros::text, a.reserved_micros::text,
      p.max_entry_stake_cents, p.max_entry_all_in_cents
    FROM public.v13_production_account a
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id
      AND p.state='APPROVED'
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
      try {
        const stake = approvedStrikeStakeMicros(row.max_entry_stake_cents,row.max_entry_all_in_cents);
        if (BigInt(String(row.cash_micros))-BigInt(String(row.reserved_micros))<BigInt(stake))
          return {ok:false,reason:"STRIKE_STAKE_EXHAUSTED_CHANGE_STAKE_OR_FUND",workerStarted:false};
      } catch {
        return {ok:false,reason:"STRIKE_STAKE_BUDGET_UNVERIFIED",workerStarted:false};
      }
      if (row.kill_switch === true || row.execution_enabled !== true || row.blocked_reason) {
        return { ok: false, reason: "strike_account_not_ready", workerStarted: false };
      }
      const leased = await pool.query(`UPDATE private.kalshi_account_worker_lease
        SET state='owned', arm_requested=true, account_kill=false, released_at=NULL, heartbeat_at=clock_timestamp()
        WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND account_kill=false`, [input.accountId, input.userId]);
      if (leased.rowCount !== 1) return { ok: false, reason: "strike_lease_unavailable", workerStarted: false };
      started.set(key(input.userId, input.accountId), { ownerId: input.userId, accountId: input.accountId, stoppingEntries: false });
      // START schedules evaluation only. The independent BRTI buffer is retained.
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
      // Same durable lease contract as C52/C53: a flat STOP releases the lease,
      // exposure keeps the owned lease with entries blocked, and KILL kills it.
      const lease = await disarmWorkerLease(pool, input.userId, input.accountId, input.action === "KILL" ? "KILL" : "STOP", new Date().toISOString());
      if (!lease.entriesBlocked) return { workerStopped: false, managingExposure: false };
      if (input.action === "KILL" || !lease.managingExposure) {
        started.delete(key(input.userId, input.accountId));
      } else {
        // STOP blocks new entries. The cycle still manages an open position.
        current.stoppingEntries = true;
      }
      if (![...started.values()].length) await stopLoadedWorker();
      // STOP ends order scheduling. Genuine BRTI history stays in the rolling buffer.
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
      // Quiescence is used for shutdown and must include in-flight database
      // work. Ordinary STOP remains nonblocking: it can be requested by the
      // running cycle itself when the saved stake is exhausted.
      await loop;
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

/** Trusted worker-only account floor. No portfolio write or new order occurs.
 * A prior full signed reconciliation and pending-order recovery remain the
 * authority for cash; STOP is always conservative if the snapshot changes. */
export async function stopStrikeWhenStakeExhausted(pool: Pool,owner: string,account: string): Promise<boolean> {
  const keyId=key(owner,account);
  const scheduled=started.get(keyId);
  if(!scheduled)return false;
  const rows=(await pool.query(`SELECT a.cash_micros::text,a.reserved_micros::text,
        p.max_entry_stake_cents,p.max_entry_all_in_cents,
        (SELECT EXISTS(SELECT 1 FROM public.v13_production_position pos
          WHERE pos.account_id=a.id AND pos.quantity_hundredths>0)) AS held_position,
        (SELECT EXISTS(SELECT 1 FROM public.v13_production_intent i
          WHERE i.account_id=a.id AND i.terminal IS NOT TRUE
          ${unresolvedEconomicExposureSQL("i.account_id","i.client_order_id","i.kind")})) AS unresolved_intent
    FROM public.v13_production_account a
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id AND p.state='APPROVED'
    JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id
      AND s.owner_user_id=a.owner_user_id AND s.bot_id=$3
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id
      AND w.owner_user_id=a.owner_user_id AND w.state='owned' AND w.arm_requested=true
      AND w.account_kill=false
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid AND a.kill_switch=false
    LIMIT 2`,[account,owner,STRIKE_WARREN_BOT])).rows;
  if(rows.length!==1)return false;
  const row=rows[0];
  const stake=approvedStrikeStakeMicros(row.max_entry_stake_cents,row.max_entry_all_in_cents);
  if(!stakeFloorReached({cashMicros:String(row.cash_micros),reservedMicros:String(row.reserved_micros),
     approvedStakeMicros:stake,heldPosition:row.held_position===true,unresolvedIntent:row.unresolved_intent===true}))return false;
  // Block new entries immediately; DISARM/STOP uses existing transactional
  // lease release and will retain exposure management if a race opens risk.
  scheduled.stoppingEntries=true;
  const stopped=await createStrikeOwnerSession(pool).stop({userId:owner,accountId:account,action:'STOP'});
  return stopped.workerStopped===true&&stopped.managingExposure!==true;
}
