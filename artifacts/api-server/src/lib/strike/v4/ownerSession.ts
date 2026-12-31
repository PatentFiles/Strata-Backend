import type { Pool } from "@workspace/db";
import { disarmWorkerLease, type PersonalSessionControl } from "../../strata/personalExecutionSupervisor";
import { strikeExecutionAuthorized } from "./activation";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";
import {approvedStrikeStakeMicros,stakeFloorReached} from "./stakeBudget";
import { unresolvedEconomicExposureSQL } from "../../strata/economicExitDischargeScope";
import { lockStopAccount, readStopExposure } from "../../strata/stopExposure";
import { RELEASE_LEASE_SQL } from "../../strata/accountScopedExecution";
import { strikeStartAllocation, type StartAllocation } from "./startAllocation";
import { ownerArmFence } from "../../strata/ownerArmContext";
import { STRIKE_FILL_HISTORY_HOLD } from "./fillHistoryRecovery";

type Started = { ownerId: string; accountId: string; stoppingEntries: boolean;
  strikeAllocation?: StartAllocation };

const started = new Map<string, Started>();
let loop: Promise<void> | null = null;
let loopStarting: Promise<void> | null = null;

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
      p.policy_hash,p.max_entry_stake_cents, p.max_entry_all_in_cents
    FROM public.v13_production_account a
    JOIN public.v13_live_money_policy p ON p.id=a.policy_id
      AND p.state='APPROVED'
    LEFT JOIN private.strata_owner_bot_selection s
      ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    WHERE a.id=$1 AND a.owner_user_id=$2::uuid LIMIT 2`, [account, owner])).rows;
  return rows.length === 1 ? rows[0] : null;
}

/** STOP is durable until its final signed history read completes, including a
 * flat account. An owned lease with arm_requested=false permits recovery only.
 * The order wire still requires arm_requested=true for every new BUY. */
async function retainStopReconciliation(pool: Pool, owner: string, account: string): Promise<boolean> {
  const tx = await pool.connect();
  try {
    await tx.query("BEGIN");
    await tx.query("SET LOCAL lock_timeout='750ms'");
    await tx.query("SET LOCAL statement_timeout='5s'");
    await lockStopAccount(tx, owner, account);
    const row = (await tx.query(`SELECT w.state,w.account_kill,a.kill_switch
      FROM private.kalshi_account_worker_lease w
      JOIN public.v13_production_account a ON a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id
      WHERE w.execution_account_id=$1 AND w.owner_user_id=$2::uuid FOR UPDATE OF w`,
    [account, owner])).rows[0];
    if (!row || row.account_kill !== false || row.kill_switch !== false ||
        !["owned","released"].includes(row.state)) {
      await tx.query("ROLLBACK");
      return false;
    }
    await tx.query(`UPDATE private.kalshi_account_worker_lease SET state='owned',
      arm_requested=false,released_at=NULL,heartbeat_at=clock_timestamp(),fencing_token=fencing_token+1
      WHERE execution_account_id=$1 AND owner_user_id=$2::uuid`, [account, owner]);
    await tx.query("COMMIT");
    return true;
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { tx.release(); }
}

async function loadWorker() {
  return import("./worker");
}

async function stopLoadedWorker() {
  const worker = await loadWorker();
  worker.stopStrikeWorker("strike-owner-session");
}

async function ensureLoop(_pool: Pool, env: NodeJS.ProcessEnv) {
  if (!strikeExecutionAuthorized(env)) return;
  if (loopStarting) return loopStarting;
  // Serialize concurrent owner STARTs. A just-stopped loop can still be
  // finishing its last read; wait for it before creating the replacement.
  // This runs only during scheduling, never from finalization inside the loop.
  loopStarting = (async () => {
    const worker = await loadWorker();
    if (loop) {
      if (worker.strikeWorkerState()?.running) return;
      await loop;
    }
    const { createProductionStrikeHost } = await import("./productionHost");
    const boot = worker.startStrikeWorker("strike-owner-session", env);
    if (!boot.started && boot.reason !== "STRIKE_WORKER_ALREADY_RUNNING") return;
    loop = worker.runStrikeWorkerLoop(createProductionStrikeHost(env), { env, intervalMs: 1_000 })
      .then(() => undefined)
      .finally(() => { loop = null; });
  })().finally(() => { loopStarting = null; });
  return loopStarting;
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
      if (started.get(key(input.userId, input.accountId))?.stoppingEntries)
        return { ok: false, reason: "strike_stop_reconciliation_pending", workerStarted: false };
      const fence=ownerArmFence(), optIn=strikeStartAllocation();
      if(optIn&&(!fence||fence.phase!=="STARTING"||fence.ownerId!==input.userId||
          fence.accountId!==input.accountId||started.has(key(input.userId,input.accountId))))
        return {ok:false,reason:"strike_allocation_changed",workerStarted:false};
      const row = await selectedStrike(pool, input.userId, input.accountId);
      if (!row) return { ok: false, reason: "strike_account_scope_unverified", workerStarted: false };
      if (row.bot_id !== STRIKE_WARREN_BOT) return { ok: false, reason: "strike_selection_required", workerStarted: false };
      if (!strikeExecutionAuthorized(env)) return { ok: false, reason: "STRIKE_LIVE_DISABLED", workerStarted: false };
      try {
        const stake = approvedStrikeStakeMicros(row.max_entry_stake_cents,row.max_entry_all_in_cents);
        if(optIn&&(row.policy_hash!==optIn.policyHash||BigInt(stake)!==BigInt(optIn.ceilingCents)*10000n))
          return {ok:false,reason:"strike_allocation_changed",workerStarted:false};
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
      started.set(key(input.userId, input.accountId), { ownerId: input.userId, accountId: input.accountId, stoppingEntries: false,
        ...(optIn?{strikeAllocation:optIn}:{}) });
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
      let current = started.get(key(input.userId, input.accountId));
      // A restart may have lost the in-memory session while durable STOP still
      // owns exposure. Always finish the selected STRIKE account’s lease work.
      if (!current) {
        // Safety control cannot depend on entry policy approval still being current.
        const selected = (await pool.query(`SELECT s.bot_id
          FROM public.v13_production_account a
          JOIN private.strata_owner_bot_selection s
            ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
          WHERE a.id=$1 AND a.owner_user_id=$2::uuid`, [input.accountId, input.userId])).rows;
        if (selected.length !== 1 || selected[0].bot_id !== STRIKE_WARREN_BOT)
          return { workerStopped: true, managingExposure: false };
      }
      // KILL remains a full halt. Ordinary STOP retains a recovery-only lease
      // until a fresh signed reconciliation proves completion, even if flat.
      const lease = input.action === "KILL"
        ? await disarmWorkerLease(pool, input.userId, input.accountId, "KILL", new Date().toISOString())
        : { entriesBlocked: await retainStopReconciliation(pool, input.userId, input.accountId),
            managingExposure: true };
      if (!lease.entriesBlocked) return { workerStopped: false, managingExposure: false };
      if (input.action === "KILL" || !lease.managingExposure) {
        started.delete(key(input.userId, input.accountId));
      } else {
        // STOP blocks new entries. The cycle still manages an open position.
        // A new object fences an older completion callback from retiring this
        // newer STOP request after its transaction releases the account lock.
        started.set(key(input.userId, input.accountId), {
          ownerId: input.userId, accountId: input.accountId, stoppingEntries: true,
        });
        await ensureLoop(pool, env);
      }
      if (![...started.values()].length) await stopLoadedWorker();
      // STOP ends order scheduling. Genuine BRTI history stays in the rolling buffer.
      // Entry scheduling stops immediately. Exposure management may continue.
      return { workerStopped: true, managingExposure: started.has(key(input.userId, input.accountId)) };
    },
    async stopOwner(owner, action = "STOP") {
      const durable=(await pool.query(`SELECT a.id FROM public.v13_production_account a
        JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
        JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
        WHERE a.owner_user_id=$1::uuid AND s.bot_id=$2 AND w.state='owned'`,[owner,STRIKE_WARREN_BOT])).rows;
      const ids=new Set([...started.values()].filter(row=>row.ownerId===owner).map(row=>row.accountId));
      for(const row of durable)ids.add(String(row.id));
      const accounts=[...ids].map(accountId=>({accountId}));
      const results = await Promise.all(accounts.map(row => this.stop({ userId: owner, accountId: row.accountId, action })));
      return { workerStopped: results.every(row => row.workerStopped), managingExposure: results.some(row => row.managingExposure) };
    },
    async quiesce() {
      started.clear();
      await loopStarting;
      await stopLoadedWorker();
      // Quiescence is used for shutdown and must include in-flight database
      // work. Ordinary STOP remains nonblocking: it can be requested by the
      // running cycle itself when the saved stake is exhausted.
      await loop;
      return { stopped: true, managingExposure: false };
    },
  };
}

/** Restore owner START and unfinished protective STOP separately. A stopped
 * account can resume reconciliation, but can never regain entry authority. */
export async function recoverStartedStrikeSessions(pool: Pool, env: NodeJS.ProcessEnv = process.env) {
  if (!strikeExecutionAuthorized(env)) return { resumed: 0 };
  const rows = (await pool.query(`SELECT a.id, a.owner_user_id::text AS owner_user_id, w.arm_requested
    FROM public.v13_production_account a
    JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
    WHERE s.bot_id=$1 AND w.account_kill=false AND a.kill_switch=false
      AND ((w.state='owned' AND (w.arm_requested=false OR a.execution_enabled=true))
        OR (w.state='released' AND w.arm_requested=false AND (a.blocked_reason=$2 OR EXISTS (
          -- A former generic STOP could release a flat lease before its signed
          -- history check. Restore only an explicit retained recovery observation.
          SELECT 1 FROM (
            SELECT d.reason_code,d.observed_at FROM private.strata_live_decision_log_v1 d
            WHERE d.execution_account_id=a.id AND d.owner_user_id=a.owner_user_id
            ORDER BY d.observed_at DESC,d.id DESC LIMIT 1
          ) last_decision WHERE last_decision.reason_code='account_reconciliation_pending'
            AND last_decision.observed_at>coalesce(a.reconciled_at,'1970-01-01 UTC'::timestamptz)
        ))))`,
    [STRIKE_WARREN_BOT, STRIKE_FILL_HISTORY_HOLD])).rows;
  for (const row of rows) {
    started.set(key(String(row.owner_user_id), String(row.id)), {
      ownerId: String(row.owner_user_id), accountId: String(row.id), stoppingEntries: row.arm_requested !== true,
    });
  }
  if (rows.length) await ensureLoop(pool, env);
  return { resumed: rows.length };
}

/** Complete only an already requested STOP. Lock ordering matches dispatch:
 * account, then lease, then a fresh exposure read. Releasing a flat lease does
 * not edit balances, positions, saved terms, KILL state or account holds. */
export async function finalizeStoppedStrikeSession(pool: Pool, owner: string, account: string): Promise<boolean> {
  const id = key(owner, account);
  const current = started.get(id);
  if (!current?.stoppingEntries) return false;
  const tx = await pool.connect();
  let released = false;
  try {
    await tx.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await tx.query("SET LOCAL lock_timeout = '750ms'");
    await tx.query("SET LOCAL statement_timeout = '5s'");
    await lockStopAccount(tx, owner, account);
    const row = (await tx.query(`SELECT w.state, w.arm_requested, w.account_kill,
        a.reserved_micros::text, a.blocked_reason, a.kill_switch
      FROM private.kalshi_account_worker_lease w
      JOIN public.v13_production_account a ON a.id=w.execution_account_id AND a.owner_user_id=w.owner_user_id
      WHERE w.execution_account_id=$1 AND w.owner_user_id=$2::uuid FOR UPDATE OF w`, [account, owner])).rows[0];
    if (started.get(id) === current && ["owned", "released"].includes(row?.state) && row.arm_requested === false && row.account_kill === false &&
        row.kill_switch === false && row.blocked_reason === null && row.reserved_micros === "0" &&
        !(await readStopExposure(tx, account))) {
      // Older releases could leave a fill-history hold after releasing STOP.
      // Recovered legacy work retires without reacquiring entry authority.
      released = row.state === "released" ||
        (await tx.query(RELEASE_LEASE_SQL, [account, owner, new Date().toISOString()])).rowCount === 1;
    }
    await tx.query("COMMIT");
  } catch (error) {
    await tx.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
  // Do not erase a newer owner START if it raced the completed transaction.
  if (released && started.get(id) === current) {
    started.delete(id);
    if (!started.size) await stopLoadedWorker();
  }
  return released;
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
  // Entries are disarmed immediately; the recovery-only lease finishes the
  // signed cash check before it releases and unlocks stake editing.
  return stopped.workerStopped===true;
}
