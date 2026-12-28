import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { compileFunction } from "node:vm";

const ts = createRequire(import.meta.url)("typescript/lib/typescript.js");
const env = { NODE_ENV: "test", STRATA_STRIKE_V4_ISOLATED_EXECUTION: "true", STRATA_STRIKE_V4_MEMORY_CUSTODY: "true" };
const account = { ownerId: "fixture-owner", accountId: "fixture-account", policyHash: "fixture-policy" };
const held = { market: "held-market", side: "YES", quantity_hundredths: "100" };
const receipt = { market: held.market, side: held.side, quantityHundredths: "100", result: "NO", payoutMicros: "0" };
const open = { market: held.market, side: held.side, quantityHundredths: "100" };
const unavailable = "SETTLEMENT_EVIDENCE_UNAVAILABLE";

// Use the host and worker together, replacing only infrastructure and signed
// ledger I/O. No production configuration, exchange, or database is loaded.
function load(name, deps = {}) {
  const source = readFileSync(new URL(name + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  const exports = {};
  compileFunction(outputText, ["exports", "require", "process", "fetch"], { filename: name })(
    exports, id => deps[id] ?? {}, { env }, () => assert.fail("Unexpected network call"));
  return exports;
}

function fixture(snapshots, { rollover = false, rejectReconcile = false } = {}) {
  const decisions = [], reconciled = [], identity = {};
  const monitor = load("./strikeWorkerMonitor");
  const worker = load("./worker", {
    "./activation": load("./activation"),
    "./strikeLiveDecision": {
      ...monitor, persistStrikeLiveDecision: async row => decisions.push(row), heartbeatStrikeLease: async () => {},
    },
    "./postgresRuntime": { runStrikePostgresCycle: () => assert.fail("Unexpected dispatch") },
  });
  class Custody {
    holder = "test";
    fence = 1;
    async held() { return held; }
    async captureEconomicEvidence() { return undefined; }
    async reconcile(snapshot) {
      reconciled.push(snapshot);
      if (rejectReconcile) throw Error("synthetic_ledger_refusal");
    }
  }
  const exchange = {
    async snapshot(bound, since) {
      assert.equal(bound, identity);
      assert.equal(since, 0);
      assert.ok(snapshots.length);
      return { authenticated: true, complete: true, settlements: [], positions: [], ...snapshots.shift() };
    },
    submit: () => assert.fail("Unexpected order"),
  };
  const production = load("./productionHost", {
    "./spec": { STRIKE: {}, digest: () => "fixture" },
    "../../warren-value/v3/fees": { feeTermsDigest: () => "fixture" },
    "./implementationIdentity": { strikeImplementationHash: () => "fixture" },
    "./postgresCustody": { PostgresStrikeCustody: Custody },
    "./marketFeed": { fetchPublicMarket: async () => rollover
      ? { ok: true, ticker: "new-market" } : { ok: false, reason: "MARKET_UNAVAILABLE" } },
  }).createProductionStrikeHost(env, async () => ({ exchange, identity }));
  const host = { ...production, accounts: async () => [account] };
  return {
    run: () => worker.runStrikeWorkerCycle(host, env),
    monitor: () => monitor.strikeAccountMonitor(account.ownerId, account.accountId),
    decisions, reconciled,
  };
}

test("market discovery refusal and cooldown with a held position cannot report a settlement or a new signal", async () => {
  const x = fixture([{ positions: [open] }, { positions: [open] }]);
  await x.run();
  await x.run();
  assert.equal(x.reconciled.length, 2);
  assert.equal(x.decisions.length, 2);
  for (const row of x.decisions) {
    assert.equal(row.settlementStatus, unavailable);
    assert.equal(row.outcome, "BLOCKED");
    assert.equal(row.signal, "PASS");
    assert.equal(row.market, held.market);
  }
  assert.equal(x.monitor().lastSuccessAtMs, null);
});

test("rollover requires settlement of the held side and a flat market after reconciliation", async () => {
  const cases = [
    {}, { settlements: [{ ...receipt, market: "other" }] }, { settlements: [{ ...receipt, side: "NO" }] },
    { settlements: [{ ...receipt, quantityHundredths: "0" }] },
    { settlements: [receipt], positions: [open] }, { settlements: [receipt], positions: [{ ...open, side: "NO" }] },
  ];
  const count = cases.length;
  const x = fixture(cases, { rollover: true });
  for (let i = 0; i < count; i++) assert.equal((await x.run()).reason, unavailable);
  assert.equal(x.reconciled.length, count);
  assert.equal(x.monitor().lastSuccessAtMs, null);
});

test("verified rollover and late settlement during a feed outage are reported without an entry signal", async () => {
  for (const rollover of [true, false]) {
    const x = fixture([{ settlements: [receipt], positions: [{ ...open, quantityHundredths: "0" }] }], { rollover });
    const result = await x.run();
    assert.equal(result.reason, "SETTLED");
    assert.equal(result.ordersSubmitted, 0);
    assert.equal(x.reconciled.length, 1);
    const [row] = x.decisions;
    assert.equal(row.settlementStatus, "SETTLED");
    assert.equal(row.outcome, "PASS");
    assert.equal(row.signal, "PASS");
    assert.equal(row.market, held.market);
  }
});

test("incomplete or unauthenticated snapshots never reach reconciliation", async () => {
  const x = fixture([{ complete: false, settlements: [receipt] }, { authenticated: false, settlements: [receipt] }]);
  assert.equal((await x.run()).reason, unavailable);
  assert.equal((await x.run()).reason, unavailable);
  assert.equal(x.reconciled.length, 0);
});

test("an unsuccessful ledger reconciliation cannot publish a settlement", async () => {
  const x = fixture([{ settlements: [receipt] }], { rejectReconcile: true });
  await assert.rejects(x.run(), /synthetic_ledger_refusal/);
  assert.equal(x.decisions.length, 0);
});
