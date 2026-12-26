import assert from "node:assert/strict";
import test from "node:test";
import { createDatabaseUserScopePort, type UserScopeQuery } from "./userScopeDatabase";
import { CHAMPION_RUNTIME_BOT, STRIKE_RUNTIME_BOT, WARREN_RUNTIME_BOT, V5_DATA_RUNTIME_BOT } from "./ownedRuntimeScope";

const owner = "11111111-1111-4111-8111-111111111111";
const heartbeat = "2026-12-26T12:00:00.000Z";

async function settings(role: string, scheduled: boolean, bot: string | null = null, unavailable = false) {
  const old = process.env.STRATA_EXECUTION_RUNTIME_ROLE;
  process.env.STRATA_EXECUTION_RUNTIME_ROLE = role;
  let selectionReads = 0, strikeReads = 0;
  const db: UserScopeQuery = { async query(sql, params) {
    if (sql.includes("information_schema")) return { rows: [{ ready: true }] };
    if (sql.includes("strata_owner_bot_selection")) {
      selectionReads++;
      assert.deepEqual(params, ["test-account", owner]);
      if (unavailable) throw Error("unavailable");
      return { rows: [{ id: "test-account", bot_id: bot, position_bots: [] }] };
    }
    if (sql.includes("strata_live_decision_log_v1")) {
      strikeReads++;
      assert.deepEqual(params, ["test-account", owner]);
      return { rows: [{ observed_at: heartbeat, reason_code: "historic_strike_event" }] };
    }
    if (sql.includes("worker_lease_state")) return { rows: [{
      id: "test-account", owner_user_id: owner, worker_heartbeat_at: heartbeat,
      execution_enabled: false, kill_switch: true, commissioned: true, worker_arm_requested: false,
      cash_micros: "10000000", reserved_micros: "0",
    }] };
    throw Error("unexpected_query");
  }};
  const unused = async (): Promise<never> => { throw Error("no_execution_in_display_test"); };
  try {
    const port = createDatabaseUserScopePort(db, { session: {
      isScheduled: () => scheduled, start: unused, stop: unused, stopOwner: unused,
    } });
    const view = await port.settings(owner);
    assert.equal(view.armed, false);
    assert.equal(view.executionEnabled, false);
    assert.equal(view.killSwitch, true);
    assert.equal(view.workerRunning, scheduled);
    assert.equal(view.workerHeartbeatAt, heartbeat);
    assert.equal(selectionReads, role === "COMBINED" ? 1 : 0);
    return { view, strikeReads };
  } finally {
    if (old === undefined) delete process.env.STRATA_EXECUTION_RUNTIME_ROLE;
    else process.env.STRATA_EXECUTION_RUNTIME_ROLE = old;
  }
}

test("Champion never inherits the STRIKE buffer, stale decisions or worker phase", async () => {
  for (const scheduled of [false, true]) {
    for (const role of ["CHAMPION", "ROUTER", "COMBINED"]) {
      const { view, strikeReads } = await settings(role, scheduled, CHAMPION_RUNTIME_BOT);
      assert.equal(strikeReads, 0);
      assert.equal(view.strikeMarketData, null);
      assert.equal(view.lastStrikeDecisionReason, null);
      assert.equal(view.lastStrikeEvaluationAt, null);
      assert.equal(view.workerCycleCount, null);
      assert.equal(view.workerPhase, scheduled ? "SCHEDULED" : "STOPPED");
    }
  }
});

test("combined runtime with default, unknown or unavailable selection supplies no STRIKE evidence", async () => {
  for (const bot of [null, "unknown", STRIKE_RUNTIME_BOT]) {
    const { view, strikeReads } = await settings("COMBINED", true, bot, bot === STRIKE_RUNTIME_BOT);
    assert.equal(strikeReads, 0);
    assert.equal(view.strikeMarketData, null);
    assert.equal(view.workerPhase, "SCHEDULED");
  }
});

test("Warren and its combined-runtime selections keep the STRIKE diagnostics", async () => {
  for (const role of ["WARREN", "COMBINED"]) {
    for (const bot of [STRIKE_RUNTIME_BOT, WARREN_RUNTIME_BOT, V5_DATA_RUNTIME_BOT]) {
      const { view, strikeReads } = await settings(role, false, bot);
      assert.equal(strikeReads, 1);
      assert.equal(view.workerPhase, "STOPPED");
      assert.equal(view.lastStrikeDecisionReason, "historic_strike_event");
      assert.equal(view.strikeMarketData?.requiredBufferSize, 121);
    }
  }
});
