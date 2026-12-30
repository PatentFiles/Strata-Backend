import assert from "node:assert/strict";
import test from "node:test";
import { startStrikeStartupRecovery, type StrikeStartupRecoveryEvent } from "./startupRecovery";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const busy = () => Object.assign(new Error("(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15"), { code: "XX000" });
function clock() {
  const pending: { callback: () => void; delay: number; canceled: boolean }[] = [];
  return {
    pending,
    schedule(callback: () => void, delay: number) {
      const item = { callback, delay, canceled: false };
      pending.push(item);
      return () => { item.canceled = true; };
    },
    async next() {
      const item = pending.shift();
      assert.ok(item, "a retry must have been scheduled");
      if (!item.canceled) item.callback();
      await flush();
      return item.delay;
    },
  };
}

test("a session-pool rejection retries the durable read and completes recovery", async () => {
  const timers = clock(), events: StrikeStartupRecoveryEvent[] = [];
  let calls = 0;
  const controller = startStrikeStartupRecovery({
    recover: async () => { if (++calls === 1) throw busy(); return { resumed: 1 }; },
    report: e => events.push(e), schedule: timers.schedule, random: () => 0,
  });
  await flush();
  assert.equal(calls, 1);
  assert.deepEqual(events, [{ state: "retrying", attempt: 1, stage: "database_pool", code: "EMAXCONNSESSION", nextRetryInMs: 2000 }]);
  await timers.next();
  assert.equal(calls, 2);
  assert.deepEqual(events[1], { state: "ready", attempt: 2, resumed: 1 });
  assert.equal(timers.pending.length, 0);
  await controller.stop();
});

test("persistent transient failures back off to thirty seconds without concurrent reads", async () => {
  const timers = clock(), events: StrikeStartupRecoveryEvent[] = [];
  let active = 0, maxActive = 0;
  const controller = startStrikeStartupRecovery({
    recover: async () => { active++; maxActive = Math.max(active, maxActive); try { throw busy(); } finally { active--; } },
    report: e => events.push(e), schedule: timers.schedule, random: () => 0,
  });
  await flush();
  const delays: number[] = [];
  for (let i = 0; i < 8; i++) delays.push(await timers.next());
  assert.deepEqual(delays, [2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000]);
  assert.equal(maxActive, 1);
  assert.equal(events.every(e => e.state === "retrying"), true);
  await controller.stop();
  await timers.next();
  assert.equal(events.length, 9);
});

test("permanent authentication, SQL and TLS errors do not enter a retry loop or expose secrets", async () => {
  for (const [code, message, category] of [
    ["28P01", "password authentication failed postgres://secret:password@host/db", "AUTH"],
    ["42P01", "relation missing max clients reached in session mode secret", "CHECK_FAILED"],
    ["CERT_HAS_EXPIRED", "certificate expired secret", "TLS"],
  ]) {
    const timers = clock(), events: StrikeStartupRecoveryEvent[] = [];
    const controller = startStrikeStartupRecovery({ recover: async () => { throw Object.assign(new Error(message), { code }); },
      report: e => events.push(e), schedule: timers.schedule });
    await flush();
    assert.equal(timers.pending.length, 0);
    assert.equal(events[0].state, "failed");
    assert.equal(events[0].code, category);
    assert.doesNotMatch(JSON.stringify(events), /secret|password|postgres:\/\//);
    await controller.stop();
  }
});

test("shutdown cancels a queued startup retry", async () => {
  const timers = clock(); let calls = 0;
  const controller = startStrikeStartupRecovery({ recover: async () => { calls++; throw busy(); },
    report: () => {}, schedule: timers.schedule });
  await flush();
  await controller.stop();
  await timers.next();
  assert.equal(calls, 1);
  await controller.stop();
});

test("shutdown waits for an in-flight recovery before the normal worker drain", async () => {
  const timers = clock(), events: StrikeStartupRecoveryEvent[] = [];
  let finish!: (result: { resumed: number }) => void;
  const controller = startStrikeStartupRecovery({
    recover: () => new Promise(resolve => { finish = resolve; }),
    report: e => events.push(e), schedule: timers.schedule,
  });
  await flush();
  let stopped = false;
  const drain = controller.stop().then(() => { stopped = true; });
  await flush();
  assert.equal(stopped, false);
  finish({ resumed: 1 });
  await drain;
  assert.equal(stopped, true);
  assert.equal(timers.pending.length, 0);
  assert.deepEqual(events, []);
});

test("a retry reads current durable authority after an owner STOP instead of retaining a START snapshot", async () => {
  const timers = clock(), events: StrikeStartupRecoveryEvent[] = [];
  let ownerStarted = true, calls = 0;
  const controller = startStrikeStartupRecovery({
    recover: async () => { if (++calls === 1) throw busy(); return { resumed: ownerStarted ? 1 : 0 }; },
    report: e => events.push(e), schedule: timers.schedule,
  });
  await flush();
  ownerStarted = false;
  await timers.next();
  assert.deepEqual(events.at(-1), { state: "ready", attempt: 2, resumed: 0 });
  await controller.stop();
});
