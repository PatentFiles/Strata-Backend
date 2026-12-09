import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test, after } from "node:test";
import { pool } from "@workspace/db";

// Disposable database only; this test must not write to real accounts.
const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.match(url ?? "", /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(process.env.DATABASE_URL, url);
assert.equal(process.env.NODE_ENV, "test");
assert.match(process.env.NODE_OPTIONS ?? "", /offline-network-fence\.cjs/);
after(() => pool.end());

test("retired runtime refuses all flags before database or exchange access", async () => {
  const count = async (table: string) => {
    const r = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
    return r.rows[0]!.count;
  };
  const before = {
    legacy: await count("forward_test_engine"),
    intents: await count("v13_production_intent"),
  };
  const env = {
    NODE_ENV: "production",
    NODE_OPTIONS: process.env.NODE_OPTIONS,
    V13_ENTRY_POLICY_RUNTIME_APPROVED: "any-version",
    FORWARD_TEST_PRODUCTION_WORKER_ENABLED: "true",
    DATABASE_URL: "do-not-open-database",
    STRATA_PAPER_DATABASE_URL: "do-not-open-any-other-database",
  };
  const result = spawnSync(process.execPath, [resolve("dist/paperWorkerMain.mjs")], {
    env, encoding: "utf8", timeout: 4000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /LEGACY_SIMULATION_RETIRED/);
  assert.doesNotMatch(result.stderr, /do-not-open/);
  assert.deepEqual({
    legacy: await count("forward_test_engine"),
    intents: await count("v13_production_intent"),
  }, before);
});
