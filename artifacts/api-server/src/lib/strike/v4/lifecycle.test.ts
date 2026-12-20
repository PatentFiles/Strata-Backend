import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import {
  appendLifecycle, clientOrderId, createLifecycle, replayLifecycle, type FixtureFill,
  type LifecycleEvent, type OrderFixture, type OrderIntent,
} from "./lifecycle";
import { digest, PARAMETER_HASH, STRIKE } from "./spec";

const scope = { accountBinding: digest("offline-a"), policyHash: digest("policy-a") };
const worker = { holder: "runner-1", fence: 1 };
const closeMs = 900_000;
const plan = (decisionAtMs = 10, patch: Partial<OrderIntent> = {}): OrderIntent => ({
  decisionDigest: digest({ decisionAtMs }), decisionAtMs, expiresAtMs: decisionAtMs + 1_000,
  closeMs, market: "KXBTC15M-FIXTURE", side: "YES", action: "BUY", mode: "POST_ONLY_GTC",
  priceMicros: 425_000, centicontracts: 100, ...patch,
});
const client = clientOrderId(scope, plan());
const claim = { id: "claim", type: "CLAIM", ...worker, atMs: 11, bookAtMs: 11,
  bestOppositeMicros: 430_000, clientOrderId: client } as const;
const proof = (observedAtMs: number) => ({
  ...scope, strategyId: STRIKE.id, version: STRIKE.version, parameterHash: PARAMETER_HASH,
  complete: true as const, observedAtMs,
});
const fill = (id: string, centicontracts: number, patch: Partial<FixtureFill> = {}): FixtureFill => ({
  id, centicontracts, clientOrderId: client, orderId: "fixture-1", occurredAtMs: 12,
  priceMicros: plan().priceMicros, feeMicros: 120, maker: true, ...patch,
});
const snapshot = (at: number, fills: FixtureFill[], status: OrderFixture["status"] = "OPEN"): OrderFixture => ({
  ...proof(at), clientOrderId: client, orderId: "fixture-1", market: plan().market,
  side: "YES", action: "BUY", status, fills,
  filledCenticontracts: fills.reduce((sum, f) => sum + f.centicontracts, 0),
});
const flat = (at: number, terminalClientOrderId = client) => ({
  ...proof(at), terminalClientOrderId, openOrders: 0, unresolvedOrders: 0, reservedMicros: 0, centicontracts: 0,
});
const ioc = (at: number, patch: Partial<OrderIntent> = {}) =>
  plan(at, { mode: "IOC", expiresAtMs: at + 1, ...patch });
const iocClaim = (p: OrderIntent) => ({
  ...claim, id: `claim-${p.decisionAtMs}`, atMs: p.decisionAtMs, bookAtMs: p.decisionAtMs,
  bestOppositeMicros: p.priceMicros, clientOrderId: clientOrderId(scope, p),
});
function iocResult(p: OrderIntent, at: number, quantity: number): OrderFixture {
  const clientOrderId = iocClaim(p).clientOrderId, orderId = `order-${p.decisionAtMs}`;
  const fills = quantity ? [fill(`fill-${p.decisionAtMs}`, quantity, {
    clientOrderId, orderId, maker: false, priceMicros: p.priceMicros, occurredAtMs: at,
  })] : [];
  return { ...snapshot(at, fills, quantity === p.centicontracts ? "FILLED" : "CANCELED"),
    clientOrderId, orderId, side: p.side, action: p.action };
}

function journal(t: TestContext, through: "lease" | "plan" | "claim" = "claim") {
  const root = mkdtempSync(join(__dirname, "lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "journal");
  createLifecycle(dir, scope);
  const read = () => replayLifecycle(dir, scope);
  const send = (e: LifecycleEvent) => appendLifecycle(dir, scope, e);
  const prepare = (intent: OrderIntent, atMs = intent.decisionAtMs) =>
    send({ id: `plan-${atMs}`, type: "PLAN", ...worker, atMs, intent });
  const observe = (fixture: OrderFixture, atMs = fixture.observedAtMs) =>
    send({ id: `obs-${atMs}`, type: "OBSERVE", ...worker, atMs, fixture });
  send({ id: "lease", type: "LEASE", ...worker, atMs: 1, expiresAtMs: closeMs * 2 });
  if (through !== "lease") prepare(plan());
  if (through === "claim") assert.equal(send(claim).claimed, true);
  return { dir, read, send, prepare, observe };
}

if (!isMainThread) {
  // All contenders use the real file journal and independent heaps.
  parentPort!.once("message", () => {
    try {
      const r = appendLifecycle(workerData.dir, scope, workerData.event);
      parentPort!.postMessage(r.claimed || r.cancelClaimed);
    } catch (error) {
      assert.match(String(error), /claim_blocked|cancel_blocked/);
      parentPort!.postMessage(false);
    }
  });
  parentPort!.postMessage("ready");
} else {
  test("scoped immutable passive intent; no cross, stale book, or malformed units", t => {
    const j = journal(t, "lease");
    assert.equal(STRIKE.id, "strike-quantitative-v4");
    assert.equal(STRIKE.version, "4.0.0");
    assert.equal(client, clientOrderId(scope, { ...plan() }));
    for (const key of ["accountBinding", "policyHash"]) {
      const other = { ...scope, [key]: digest("other") };
      assert.notEqual(client, clientOrderId(other, plan()));
      assert.throws(() => replayLifecycle(j.dir, other));
    }
    assert.notEqual(client, clientOrderId(scope, plan(10, { side: "NO" })));
    assert.notEqual(client, clientOrderId(scope, plan(10, { centicontracts: 101 })));
    for (const bad of [{ priceMicros: 0.4 }, { centicontracts: 0.1 }, { centicontracts: 2 ** 53 },
      { priceMicros: 1_000_000 }, { priceMicros: 425_001 }, { mode: "FOK" }, { expiresAtMs: closeMs }]) {
      assert.throws(() => j.prepare({ ...plan(), ...bad } as OrderIntent));
    }
    const p = { ...plan() };
    j.prepare(p);
    p.priceMicros = 10;
    assert.equal(j.read().order?.clientOrderId, client);
    assert.equal(j.read().order?.intent.priceMicros, 425_000);
    for (const bad of [{ bestOppositeMicros: 425_000 }, { bestOppositeMicros: 424_999 }, { bookAtMs: 10 },
      { clientOrderId: "other" }, { atMs: 1_010, bookAtMs: 1_010 }]) {
      assert.throws(() => j.send({ ...claim, ...bad }));
    }
    j.send({ type: "TICK", id: "expire", ...worker, atMs: 1_010, stillValuable: true, clientOrderId: client });
    assert.equal(j.read().phase, "AWAITING_FLAT");
  });

  test("IOC requires an exact same-tick opposing price and an unexpired one-ms claim", t => {
    const j = journal(t, "lease"), p = ioc(10, { side: "NO", priceMicros: 425_100 });
    assert.notEqual(clientOrderId(scope, p), clientOrderId(scope, { ...p, mode: "POST_ONLY_GTC" }));
    assert.throws(() => j.prepare({ ...p, priceMicros: 425_101 }));
    assert.throws(() => j.prepare({ ...p, expiresAtMs: 10 }));
    j.prepare(p);
    const attempt = iocClaim(p);
    for (const patch of [{ bookAtMs: 9 }, { bookAtMs: 11 }, { atMs: 11, bookAtMs: 11 },
      { bestOppositeMicros: 425_000 }, { bestOppositeMicros: 425_200 }]) {
      assert.throws(() => j.send({ ...attempt, ...patch }), /claim_blocked/);
    }
    assert.equal(j.send(attempt).claimed, true);
    const result = iocResult(p, 14, 35);
    j.send({ ...worker, type: "ACK", id: "ack", atMs: 11, clientOrderId: result.clientOrderId,
      orderId: result.orderId! });
    assert.throws(() => j.send({ ...worker, type: "CANCEL", id: "cancel", atMs: 12,
      clientOrderId: result.clientOrderId }), /cancel_blocked/);
    assert.throws(() => j.observe({ ...result, status: "OPEN" }));
    assert.throws(() => j.observe({ ...result, status: "FILLED" }));
    for (const bad of [{ maker: true }, { priceMicros: 425_200 }, { occurredAtMs: 9 },
      { occurredAtMs: 15 }, { occurredAtMs: closeMs }]) {
      const at = bad.occurredAtMs === closeMs ? closeMs : 14;
      assert.throws(() => j.observe({ ...result, observedAtMs: at, fills: [{ ...result.fills[0]!, ...bad }] }), /fill/);
    }
    assert.equal(j.read().order?.cancelRequired, false);
    assert.equal(j.read().phase, "UNKNOWN");
    const end = j.observe(result).state;
    assert.equal(end.order, null);
    assert.equal(end.phase, "HELD");
    assert.equal(end.position?.centicontracts, 35);
    assert.deepEqual(j.read(), end);
  });

  test("ambiguous IOC survives STOP and lease handoff; only terminal evidence resolves it", t => {
    const j = journal(t, "lease"), p = ioc(10), attempt = iocClaim(p);
    j.prepare(p);
    j.send(attempt);
    j.send({ ...worker, type: "UNKNOWN", id: "lost", atMs: 20, clientOrderId: attempt.clientOrderId });
    j.send({ type: "STOP", id: "stop", atMs: 21 });
    const successor = { holder: "runner-2", fence: 2 };
    j.send({ type: "LEASE", ...successor, id: "lease-2", atMs: 22, expiresAtMs: closeMs * 2 });
    assert.equal(j.read().order?.cancelRequired, false);
    assert.equal(j.read().phase, "UNKNOWN");
    assert.equal(j.send(attempt).claimed, false);
    assert.throws(() => j.send({ ...attempt, ...successor, id: "retry", atMs: 23, bookAtMs: 23 }));
    assert.throws(() => j.send({ type: "FLAT", ...successor, id: "flat", atMs: 24,
      fixture: flat(24, attempt.clientOrderId) }));
    const fixture = { ...iocResult(p, 15, 100), observedAtMs: closeMs + 1 };
    j.send({ type: "OBSERVE", id: "late", ...successor, atMs: fixture.observedAtMs, fixture });
    assert.equal(j.read().position?.centicontracts, 100);
  });

  test("IOC exits are reduce-only, including partial terminal exits and a fresh same-market second cycle", t => {
    const j = journal(t, "lease");
    const entry = ioc(10);
    j.prepare(entry);
    j.send(iocClaim(entry));
    j.observe(iocResult(entry, 12, 75));
    assert.throws(() => j.prepare(ioc(13, { action: "SELL", centicontracts: 76 })), /not_reduce_only/);
    const exit = ioc(13, { action: "SELL", centicontracts: 75 });
    j.prepare(exit);
    for (const bestOppositeMicros of [424_900, 425_100]) {
      assert.throws(() => j.send({ ...iocClaim(exit), bestOppositeMicros }), /claim_blocked/);
    }
    j.send(iocClaim(exit));
    const partial = iocResult(exit, 14, 50);
    assert.throws(() => j.observe({ ...partial, fills: [{ ...partial.fills[0]!, priceMicros: 424_900 }] }));
    j.observe(partial);
    assert.equal(j.read().position?.centicontracts, 25);
    assert.throws(() => j.prepare(ioc(15, { action: "SELL", centicontracts: 26 })), /not_reduce_only/);
    const remainder = ioc(15, { action: "SELL", centicontracts: 25 });
    j.prepare(remainder);
    j.send(iocClaim(remainder));
    j.observe(iocResult(remainder, 17, 25));
    assert.equal(j.read().phase, "AWAITING_FLAT");
    assert.throws(() => j.prepare(ioc(18)), /reentry/);
    j.send({ ...worker, type: "FLAT", id: "flat", atMs: 18, fixture: flat(18, iocClaim(remainder).clientOrderId) });
    const at = 18 + STRIKE.cooldownMs;
    assert.throws(() => j.prepare(ioc(at - 1)), /reentry/);
    assert.throws(() => j.prepare(ioc(at, { decisionDigest: entry.decisionDigest })), /plan_blocked/);
    const second = ioc(at);
    j.prepare(second);
    assert.notEqual(iocClaim(second).clientOrderId, iocClaim(entry).clientOrderId);
    assert.equal(j.send(iocClaim(second)).claimed, true);
    const end = j.observe(iocResult(second, at + 2, 100)).state;
    assert.equal(end.position?.entryClientOrderId, iocClaim(second).clientOrderId);
    assert.deepEqual(j.read(), end);
  });

  test("IOC can expire immediately without fills; passive fills still end before quote expiry", t => {
    const j = journal(t, "lease"), p = ioc(closeMs - 1);
    j.prepare(p);
    j.send(iocClaim(p));
    j.observe({ ...iocResult(p, closeMs - 1, 0), status: "EXPIRED" });
    assert.equal(j.read().phase, "AWAITING_FLAT");
    const passive = journal(t);
    const at = plan().expiresAtMs;
    assert.throws(() => passive.observe(snapshot(at, [fill("late", 100, { occurredAtMs: at })], "FILLED")), /fill/);
    passive.observe(snapshot(at, [fill("ok", 100, { occurredAtMs: at - 1 })], "FILLED"));
    assert.equal(passive.read().phase, "HELD");
  });

  test("one winner per claim and cancel across concurrent workers", async t => {
    const j = journal(t, "plan");
    async function race(event: LifecycleEvent) {
      const contenders = Array.from({ length: 5 }, (_, i) => new Worker(__filename, {
        workerData: { dir: j.dir, event: { ...event, id: `racer-${event.type}-${i}` } },
      }));
      t.after(async () => { await Promise.all(contenders.map(w => w.terminate())); });
      const messages = () => Promise.all(contenders.map(w => new Promise<unknown>((resolve, reject) => {
        w.once("message", resolve);
        w.once("error", reject);
      })));
      await messages();
      const done = messages();
      for (const w of contenders) w.postMessage("go");
      assert.equal((await done).filter(Boolean).length, 1);
    }
    await race(claim);
    assert.equal(j.read().revision, 3);
    j.observe(snapshot(12, []));
    await race({ type: "CANCEL", id: "cancel", ...worker, atMs: 13, clientOrderId: client });
    assert.equal(j.read().revision, 5);
  });

  test("restart at claim, lost ACK and repeated delivery never mint another claim", t => {
    const j = journal(t);
    assert.equal(j.read().phase, "UNKNOWN");
    assert.equal(j.send(claim).claimed, false);
    assert.throws(() => j.send({ ...claim, atMs: 12 }), /event_reused/);
    j.send({ ...worker, id: "lost", type: "UNKNOWN", atMs: 12, clientOrderId: client });
    j.send({ ...worker, id: "ack", type: "ACK", atMs: 13, clientOrderId: client, orderId: "fixture-1" });
    assert.equal(j.read().position, null);
    assert.equal(j.read().phase, "UNKNOWN");
    assert.throws(() => j.send({ ...claim, id: "again", atMs: 14, bookAtMs: 14 }));
    assert.throws(() => j.prepare(plan(15)));
    assert.throws(() => j.observe({ ...snapshot(15, [], "REJECTED"), orderId: null }));
    assert.throws(() => j.send({ type: "FLAT", ...worker, id: "flat", atMs: 20, fixture: flat(20) }));
    const end = j.observe(snapshot(21, [fill("a", 100)], "FILLED"));
    assert.deepEqual(j.read(), end.state);
    assert.deepEqual(j.send(claim), { state: end.state, duplicate: true, claimed: false, cancelClaimed: false });
    assert.equal(end.state.executionAuthority, "NONE");
  });

  test("partial, cancel ACK, ambiguous cancellation, late fill, and reduce-only exit", t => {
    const j = journal(t);
    const a = fill("a", 35);
    j.observe(snapshot(13, [a]));
    assert.equal(j.read().phase, "PARTIAL");
    j.observe(snapshot(14, [a]));
    assert.equal(j.read().position?.centicontracts, 35);
    j.send({ type: "STOP", id: "stop", atMs: 15 });
    assert.equal(j.read().order?.cancelRequired, true);
    const cancel = { type: "CANCEL", id: "cancel", ...worker, atMs: 16, clientOrderId: client } as const;
    assert.equal(j.send(cancel).cancelClaimed, true);
    j.send({ ...cancel, type: "CANCEL_ACK", id: "ca", atMs: 17, orderId: "fixture-1" });
    assert.equal(j.read().phase, "CANCEL_PENDING");
    j.send({ ...cancel, type: "CANCEL_UNKNOWN", id: "cu", atMs: 18 });
    assert.equal(j.send(cancel).cancelClaimed, false);
    assert.throws(() => j.send({ ...cancel, atMs: 19, id: "retry" }));
    const late = fill("b", 20, { occurredAtMs: 17 });
    j.observe(snapshot(20, [late, a], "CANCELED"));
    assert.equal(j.read().position?.centicontracts, 55);
    assert.throws(() => j.prepare(plan(21, { action: "SELL", centicontracts: 56 })));
    assert.throws(() => j.prepare(plan(21, { action: "SELL", centicontracts: 55, side: "NO" })));
    const exit = plan(21, { action: "SELL", centicontracts: 55 });
    const id = j.prepare(exit).state.order!.clientOrderId;
    const sell = { ...claim, id: "sell", atMs: 22, bookAtMs: 22, clientOrderId: id };
    assert.throws(() => j.send(sell));
    j.send({ ...sell, bestOppositeMicros: 420_000 });
    const row = fill("sell-a", 55, { clientOrderId: id, occurredAtMs: 23, orderId: "fixture-2" });
    j.observe({ ...snapshot(24, [row], "FILLED"), clientOrderId: id, orderId: row.orderId, action: "SELL" });
    assert.equal(j.read().phase, "AWAITING_FLAT");
    j.send({ type: "FLAT", ...worker, id: "flat", atMs: 25, fixture: flat(25, id) });
    assert.throws(() => j.prepare(plan(30 + STRIKE.cooldownMs)), /plan_blocked/);
  });

  test("reject mixed strategy, scope, missing, contradictory, stale or overwritten cumulative fills", t => {
    const j = journal(t), a = fill("a", 35);
    const state = j.observe(snapshot(14, [a])).state;
    const bad = [
      { strategyId: "warren-independent-value-v3" }, { version: "3.0.0" }, { parameterHash: digest(1) },
      { accountBinding: digest(2) }, { policyHash: digest(3) }, { clientOrderId: "wv3-other" },
      { orderId: "other" }, { market: "other" }, { side: "NO" }, { action: "SELL" },
      { complete: false }, { observedAtMs: 13 }, { observedAtMs: 16 }, { filledCenticontracts: 36 },
      { fills: [fill("b", 35)] }, { fills: [{ ...a, feeMicros: 0 }] }, { fills: [a, a] },
      { fills: [{ ...a, clientOrderId: "foreign" }] }, { fills: [{ ...a, maker: false }] },
      { fills: [{ ...a, strategyId: "another-strategy" }] },
      { fills: [{ ...a, priceMicros: 430_000 }] }, { status: "FILLED" }, { status: "EXPIRED" },
    ];
    for (const patch of bad) {
      assert.throws(() => j.observe({ ...snapshot(15, [a]), ...patch } as OrderFixture, 15));
    }
    assert.deepEqual(j.read(), state);
  });

  test("settlement is exact, post-close and cannot release reserves or reopen a closed market", t => {
    const j = journal(t);
    j.observe(snapshot(13, [fill("a", 75)], "CANCELED"));
    const settlement = { ...proof(closeMs), entryClientOrderId: client, market: plan().market,
      side: "YES" as const, centicontracts: 75, feeMicros: 0, payoutMicros: 750_000 };
    const settle = { ...worker, id: "settle", type: "SETTLE" as const, atMs: closeMs, fixture: settlement };
    for (const patch of [{ centicontracts: 74 }, { payoutMicros: 749_999 }, { observedAtMs: closeMs - 1 },
      { strategyId: "other" }, { entryClientOrderId: "other" }]) {
      assert.throws(() => j.send({ ...settle, fixture: { ...settlement, ...patch } }));
    }
    j.send(settle);
    assert.equal(j.read().phase, "AWAITING_FLAT");
    assert.equal(j.send(settle).duplicate, true);
    j.send({ type: "FLAT", ...worker, id: "flat", atMs: closeMs, fixture: flat(closeMs) });
    assert.throws(() => j.prepare(plan(closeMs + STRIKE.cooldownMs + 1, { closeMs: closeMs * 2 })));
  });

  test("same-market re-entry requires complete account flatness, cooldown and fresh unused decision", t => {
    const j = journal(t);
    j.observe(snapshot(15, [], "CANCELED"));
    assert.throws(() => j.prepare(plan(16)));
    const evidence = { type: "FLAT" as const, ...worker, id: "flat", atMs: 20, fixture: flat(20) };
    for (const patch of [{ openOrders: 1 }, { unresolvedOrders: 1 }, { centicontracts: 1 },
      { reservedMicros: 1 }, { terminalClientOrderId: "foreign" }, { observedAtMs: 14 }]) {
      assert.throws(() => j.send({ ...evidence, fixture: { ...flat(20), ...patch } }));
    }
    j.send(evidence);
    const at = 20 + STRIKE.cooldownMs;
    assert.throws(() => j.prepare(plan(at - 1), at));
    assert.throws(() => j.prepare(plan(at, { decisionDigest: plan().decisionDigest })));
    const next = j.prepare(plan(at));
    assert.notEqual(next.state.order!.clientOrderId, client);
    assert.equal(next.state.phase, "PREPARED");
  });

  test("same-side scale-in adds exposure only after hold, cooldown and a fresh decision", t => {
    const j = journal(t, "lease");
    const entry = ioc(10);
    j.prepare(entry);
    j.send(iocClaim(entry));
    j.observe(iocResult(entry, 14, 100));
    assert.equal(j.read().phase, "HELD");
    assert.throws(() => j.prepare(ioc(15)), /reentry/);
    assert.throws(() => j.prepare(ioc(14 + STRIKE.cooldownMs, { side: "NO" })), /reentry/);
    const at = 14 + STRIKE.cooldownMs;
    const add = ioc(at, { centicontracts: 50 });
    const planned = j.prepare(add);
    assert.equal(planned.state.phase, "PREPARED");
    j.send(iocClaim(add));
    j.observe(iocResult(add, at + 4, 50));
    assert.equal(j.read().position?.centicontracts, 150);
    assert.equal(j.read().position?.entryClientOrderId, iocClaim(entry).clientOrderId);
  });

  test("expired or superseded lease cannot claim; successor reconciles but never resends", t => {
    const j = journal(t, "plan");
    assert.throws(() => j.send({ ...claim, holder: "other" }), /fenced/);
    assert.throws(() => j.send({ ...claim, atMs: closeMs * 2 }), /fenced/);
    j.send(claim);
    const successor = { holder: "runner-2", fence: 2 };
    const lease = { ...successor, id: "lease-2", type: "LEASE" as const, atMs: 12, expiresAtMs: closeMs };
    assert.throws(() => j.send({ ...lease, fence: 1 }));
    j.send(lease);
    assert.throws(() => j.observe(snapshot(13, [])), /fenced/);
    assert.throws(() => j.send({ ...claim, ...successor, id: "second", atMs: 13, bookAtMs: 13 }));
    j.send({ type: "KILL", id: "kill", atMs: 14 });
    j.send({ type: "OBSERVE", ...successor, id: "obs", atMs: 15, fixture: snapshot(15, [fill("a", 100)], "FILLED") });
    assert.equal(j.read().position?.centicontracts, 100);
    assert.throws(() => j.send({ type: "PLAN", ...successor, id: "exit", atMs: 16, intent: plan(16, { action: "SELL" }) }));
  });

  test("STOP and KILL withdraw unclaimed plans durably", t => {
    for (const type of ["STOP", "KILL"] as const) {
      const j = journal(t, "plan");
      j.send({ type, atMs: 11, id: "control" });
      assert.equal(j.read().order, null);
      assert.equal(j.read().stopped, true);
      assert.throws(() => j.send(claim));
    }
  });

  test("fail closed on missing slots or modified records; unpublished staging has no effect", t => {
    const j = journal(t);
    assert.throws(() => createLifecycle(j.dir, scope));
    writeFileSync(join(j.dir, ".pending-interrupted"), "{");
    assert.equal(j.read().phase, "UNKNOWN");
    const path = join(j.dir, "0000000002.json");
    writeFileSync(path, readFileSync(path, "utf8").replace("425000", "420000"));
    assert.throws(j.read, /chain/);
    unlinkSync(path);
    assert.throws(() => j.send(claim), /gap/);
  });

  test("claim survives an interrupted seal; deleting the last acknowledged slot does not allow retry", t => {
    const interrupted = journal(t);
    unlinkSync(join(interrupted.dir, ".seal-0000000003.json"));
    assert.equal(interrupted.send(claim).claimed, false);
    assert.equal(interrupted.read().phase, "UNKNOWN");
    const lost = journal(t);
    unlinkSync(join(lost.dir, "0000000003.json"));
    assert.throws(() => lost.send(claim), /gap/);
  });
}
