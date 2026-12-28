import type { Pool } from "@workspace/db";
import { disarmWorkerLease, type PersonalSessionControl } from "../../strata/personalExecutionSupervisor";
import { strikeExecutionAuthorized } from "./activation";
import { STRIKE_WARREN_BOT } from "../../strategies/warrenStrikeIdentity";
import {approvedStrikeStakeMicros,stakeFloorReached} from "./stakeBudget";
import { unresolvedEconomicExposureSQL } from "../../strata/economicExitDischargeScope";

type Ready = Awaited<ReturnType<typeof prepareLoop>>;
type Started = { ownerId: string; accountId: string; stoppingEntries: boolean; awaitingStop?: Ready | true; managingExposure?: boolean };
type Opening = { ownerId: string; accountId: string; cancelled: boolean; grantSettled?: Promise<void> };
type StopResult = Awaited<ReturnType<PersonalSessionControl["stop"]>>;

const started = new Map<string, Started>();
// A pending import is neither a scheduled account nor authority to enter.
const loading = new Map<string, Opening>();
const closing = new Map<string, { kill: boolean; result: Promise<StopResult> }>();
// Only in-flight startup reads need cancellation history. No durable recovery
// decision can be inferred from a row fetched before a concurrent STOP.
type RecoveryRead = {
  skip: Set<string>; stop: Set<string>; owners: Set<string>; done: Promise<boolean>;
};
const recovering = new Set<RecoveryRead>();
let draining = false;
let loop: Promise<void> | null = null;

export function strikeScheduledAccounts() {
  // Keep uncertain grants reachable by the control router for another STOP,
  // but never give them to a worker until exposure management is verified.
  return [...started.values()].filter(row => !row.awaitingStop);
}

export function strikeEntriesBlocked(accountId: string) {
  return draining || [...started.values()].some(row => row.accountId === accountId && row.stoppingEntries);
}

function key(owner: string, account: string) {
  return `${owner}:${account}`;
}

async function selectedStrike(pool: Pool, owner: string, account: string) {
  const rows = (await pool.query(`SELECT s.bot_id, a.execution_enabled, a.kill_switch, a.blocked_reason,
      a.cash_micros::text, a.reserved_micros::text,
      a.policy_id, p.policy_hash, p.max_entry_stake_cents, p.max_entry_all_in_cents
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
  if (!started.size) worker.stopStrikeWorker("strike-owner-session");
}

async function prepareLoop(env: NodeJS.ProcessEnv) {
  // Keep construction of the shared owner controls inert. The production host
  // pulls vault exchange reads and fee modules that must not load until START.
  const [{ createProductionStrikeHost }, worker] = await Promise.all([
    import("./productionHost"),
    loadWorker(),
  ]);
  return { worker, host: createProductionStrikeHost(env) };
}

function beginLoop({ worker, host }: Awaited<ReturnType<typeof prepareLoop>>, env: NodeJS.ProcessEnv) {
  if (loop || !strikeExecutionAuthorized(env)) return;
  const boot = worker.startStrikeWorker("strike-owner-session", env);
  if (!boot.started && boot.reason !== "STRIKE_WORKER_ALREADY_RUNNING") return;
  loop = worker.runStrikeWorkerLoop(host, { env, intervalMs: 1_000 })
    .then(() => undefined)
    .finally(() => { loop = null; });
}

function readinessRefusal(row: Awaited<ReturnType<typeof selectedStrike>>, env: NodeJS.ProcessEnv) {
  if (!row) return "strike_account_scope_unverified";
  if (row.bot_id !== STRIKE_WARREN_BOT) return "strike_selection_required";
  if (!strikeExecutionAuthorized(env)) return "STRIKE_LIVE_DISABLED";
  try {
    const stake = approvedStrikeStakeMicros(row.max_entry_stake_cents,row.max_entry_all_in_cents);
    if (BigInt(String(row.cash_micros))-BigInt(String(row.reserved_micros))<BigInt(stake))
      return "STRIKE_STAKE_EXHAUSTED_CHANGE_STAKE_OR_FUND";
  } catch {
    return "STRIKE_STAKE_BUDGET_UNVERIFIED";
  }
  return row.kill_switch === true || row.execution_enabled !== true || row.blocked_reason
    ? "strike_account_not_ready" : null;
}

const refused = (reason: string) => ({ ok: false, reason, workerStarted: false });

/** Owner START schedules only the upgraded Warren engine. Boot and reconnect
 * never start a stopped account. */
export function createStrikeOwnerSession(pool: Pool, env: NodeJS.ProcessEnv = process.env): PersonalSessionControl & { hasPendingRecovery(): boolean } {
  return {
    hasPendingRecovery: () => recovering.size > 0,
    isScheduled(owner, account) {
      return started.has(key(owner, account));
    },
    async start(input) {
      if (draining) return refused("bot_runtime_shutting_down");
      if (input.action !== "START") return refused("bot_runtime_action_invalid");
      const id = key(input.userId, input.accountId);
      if (loading.has(id)) return refused("bot_runtime_start_in_progress");
      const prior = started.get(id);
      if (closing.has(id) || prior?.stoppingEntries) return refused("bot_runtime_owner_stopping");
      const request: Opening = { ownerId: input.userId, accountId: input.accountId, cancelled: false };
      loading.set(id, request);
      const stale = () => request.cancelled || started.get(id) !== prior;
      let ready: Ready;
      let settled: (() => void) | undefined;
      try {
        const row = await selectedStrike(pool, input.userId, input.accountId);
        if (stale()) return refused("bot_runtime_start_cancelled");
        const reason = readinessRefusal(row, env);
        if (reason) return refused(reason);
        try { ready = await prepareLoop(env); }
        catch { return refused("STRIKE_WORKER_UNAVAILABLE"); }
        if (stale()) return refused("bot_runtime_start_cancelled");
        // The import can be slow. Recheck selection, funding, activation and
        // the same approved financial terms before asking for a lease.
        const current = await selectedStrike(pool, input.userId, input.accountId);
        if (stale()) return refused("bot_runtime_start_cancelled");
        const changed = readinessRefusal(current, env);
        if (changed) return refused(changed);
        if (current.policy_id !== row.policy_id || current.policy_hash !== row.policy_hash ||
            current.max_entry_stake_cents !== row.max_entry_stake_cents ||
            current.max_entry_all_in_cents !== row.max_entry_all_in_cents) return refused("strike_account_not_ready");
        if (loop && !ready.worker.strikeWorkerState()?.running) return refused("STRIKE_WORKER_UNAVAILABLE");
        // After issuing UPDATE a canceled START cannot assume the lease stayed
        // released. STOP waits for the result and uses the existing disarm path.
        request.grantSettled = new Promise<void>(resolve => { settled = resolve; });
        const account = { ownerId: input.userId, accountId: input.accountId };
        const fence = () => {
          if (!started.has(id)) started.set(id, { ...account, stoppingEntries: true, awaitingStop: ready });
        };
        const closeUnverified = async () => {
          // A duplicate START must not release a pre-existing active session.
          if (prior) return;
          fence();
          settled?.();
          if (!request.cancelled) await this.stop({ userId: input.userId, accountId: input.accountId, action: "STOP" });
        };
        try {
          const leased = await pool.query(`UPDATE private.kalshi_account_worker_lease
            SET state='owned', arm_requested=true, account_kill=false, released_at=NULL, heartbeat_at=clock_timestamp()
            WHERE execution_account_id=$1 AND owner_user_id=$2::uuid AND account_kill=false`, [input.accountId, input.userId]);
          if (leased.rowCount !== 1) return refused("strike_lease_unavailable");
        } catch {
          // The database may have committed before the connection failed.
          await closeUnverified();
          return refused("strike_lease_unavailable");
        }
        if (request.cancelled) {
          fence();
          return refused("bot_runtime_start_cancelled");
        }
        started.set(id, { ...account, stoppingEntries: false });
        beginLoop(ready, env);
        if (!ready.worker.strikeWorkerState()?.running) {
          if (prior) started.set(id, prior);
          else started.delete(id);
          await closeUnverified();
          return refused("STRIKE_WORKER_UNAVAILABLE");
        }
        return { ok: true, reason: "strike_worker_scheduled", workerStarted: true };
      } finally {
        loading.delete(id);
        settled?.();
      }
    },
    async stop(input) {
      const id = key(input.userId, input.accountId);
      const request = loading.get(id);
      if (request) request.cancelled = true;
      const prior = started.get(id);
      if (prior) prior.stoppingEntries = true;
      const previous = closing.get(id), kill = input.action === "KILL";
      if (previous && (previous.kill || !kill)) return previous.result;
      const reads: Promise<boolean>[] = [];
      for (const read of recovering) {
        if (prior || request?.grantSettled || previous) read.skip.add(id);
        else { read.stop.add(id); reads.push(read.done); }
      }
      if (!reads.length && !request?.grantSettled && !prior && !previous) return { workerStopped: true, managingExposure: false };
      const result = (async () => {
        if (previous) await previous.result;
        if (request?.grantSettled) await request.grantSettled;
        const verified = !reads.length || (await Promise.all(reads)).every(Boolean);
        const current = started.get(id);
        if (!current && !previous) return { workerStopped: verified, managingExposure: false };
        // A stronger KILL arriving during STOP must still reach the database.
        const lease = await disarmWorkerLease(pool, input.userId, input.accountId, kill ? "KILL" : "STOP", new Date().toISOString());
        if (!lease.entriesBlocked) return { workerStopped: false, managingExposure: false };
        if (current) current.managingExposure = lease.managingExposure;
        if (kill || !lease.managingExposure) {
          started.delete(id);
        } else if (current?.awaitingStop) {
          let ready: Ready;
          try { ready = current.awaitingStop === true ? await prepareLoop(env) : current.awaitingStop; }
          catch { return { workerStopped: false, managingExposure: true }; }
          delete current.awaitingStop;
          beginLoop(ready, env);
          if (!ready.worker.strikeWorkerState()?.running) {
            current.awaitingStop = ready;
            return { workerStopped: false, managingExposure: true };
          }
        }
        if (!started.size) await stopLoadedWorker();
        return { workerStopped: true, managingExposure: started.has(id) };
      })();
      closing.set(id, { kill, result });
      try { return await result; }
      finally { if (closing.get(id)?.result === result) closing.delete(id); }
    },
    async stopOwner(owner, action = "STOP") {
      const reads = [...recovering];
      for (const read of reads) read.owners.add(owner);
      const accounts = new Set([...started.values(), ...loading.values()].filter(row => row.ownerId === owner).map(row => row.accountId));
      const results = await Promise.all([...accounts].map(accountId => this.stop({ userId: owner, accountId, action })));
      const verified = (await Promise.all(reads.map(read => read.done))).every(Boolean);
      const discovered = [...started.values()].filter(row => row.ownerId === owner && !accounts.has(row.accountId) && row.awaitingStop);
      results.push(...await Promise.all(discovered.map(row => this.stop({userId: owner, accountId: row.accountId, action}))));
      return { workerStopped: verified && results.every(row => row.workerStopped), managingExposure: results.some(row => row.managingExposure) };
    },
    async quiesce() {
      draining = true;
      const blocked = new Set([...started.values()].filter(row => row.stoppingEntries));
      for (const row of started.values()) row.stoppingEntries = true;
      const waits: Promise<StopResult>[] = [...closing.values()].map(stop => stop.result);
      for (const request of loading.values()) {
        request.cancelled = true;
        if (!request.grantSettled) continue;
        const { ownerId, accountId } = request;
        // An existing active session retains its durable restart contract.
        if (started.has(key(ownerId, accountId))) {
          waits.push(request.grantSettled.then(() => ({ workerStopped: true })));
        } else {
          waits.push(this.stop({ userId: ownerId, accountId, action: "STOP" }));
        }
      }
      const results = await Promise.all(waits);
      const retained = [...started.values()].filter(row => blocked.has(row) || row.awaitingStop || row.managingExposure);
      if (results.some(r => !r.workerStopped || r.managingExposure) || retained.length)
        return { stopped: false, managingExposure: retained.some(row => row.managingExposure) || results.some(r => r.managingExposure === true) };
      started.clear();
      await stopLoadedWorker();
      await loop;
      return { stopped: true, managingExposure: false };
    },
  };
}

/** Resume only accounts whose durable lease still shows an owner START.
 * Stopped, disarmed, or killed accounts stay stopped across process restart. */
export async function recoverStartedStrikeSessions(pool: Pool, env: NodeJS.ProcessEnv = process.env) {
  if (draining || !strikeExecutionAuthorized(env)) return { resumed: 0 };
  let settle!: (verified: boolean) => void;
  const read: RecoveryRead = { skip: new Set(), stop: new Set(), owners: new Set(),
    done: new Promise(resolve => { settle = resolve; }) };
  recovering.add(read);
  let verified = false;
  try {
    const rows = (await pool.query(`SELECT a.id, a.owner_user_id::text AS owner_user_id
    FROM public.v13_production_account a
    JOIN private.strata_owner_bot_selection s ON s.execution_account_id=a.id AND s.owner_user_id=a.owner_user_id
    JOIN private.kalshi_account_worker_lease w ON w.execution_account_id=a.id AND w.owner_user_id=a.owner_user_id
    WHERE s.bot_id=$1 AND w.state='owned' AND w.arm_requested=true AND w.account_kill=false
      AND a.execution_enabled=true AND a.kill_switch=false`, [STRIKE_WARREN_BOT])).rows;
    if (draining) return { resumed: 0 };
    const ready = rows.length && !loop && strikeExecutionAuthorized(env) ? await prepareLoop(env) : null;
    if (draining || !strikeExecutionAuthorized(env)) return { resumed: 0 };
    let resumed = 0;
    for (const row of rows) {
      const accountId = String(row.id), ownerId = String(row.owner_user_id), id = key(ownerId, accountId);
      if (read.skip.has(id) || started.has(id)) continue;
      if (read.stop.has(id) || read.owners.has(ownerId)) {
        started.set(id, { ownerId, accountId, stoppingEntries: true, awaitingStop: ready ?? true });
      } else if (!closing.has(id) && !loading.has(id)) {
        started.set(id, { ownerId, accountId, stoppingEntries: false });
        resumed++;
      }
    }
    if (resumed && ready) beginLoop(ready, env);
    verified = true;
    return { resumed };
  } finally {
    recovering.delete(read);
    settle(verified);
  }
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
