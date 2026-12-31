import assert from "node:assert/strict";
import test from "node:test";
import { assertChampionDirectionDormant } from "./championDirectionFence";

const changed = /owner_arm_direction_scope_changed/;
const blocked = /champion_direction_separate_authority_required/;
const check = (mode: string | null, expected?: "REVERSED") =>
  assertChampionDirectionDormant({
    async query(sql, args) {
      if (sql.includes("set_config")) {
        assert.deepEqual(args, ["owner"]);
        return {rows: []};
      }
      assert.match(sql, /ORDER BY direction_revision DESC LIMIT 1/);
      assert.deepEqual(args?.slice(0,2), ["account","owner"]);
      return {rows: mode === null ? [] : [{mode}]};
    },
  }, "owner", "account", true, expected);

test("a delayed reversed preparation cannot follow a switch back to Original", async () => {
  await assert.rejects(check("ORIGINAL", "REVERSED"), changed);
});
test("a disappeared or out-of-scope choice cannot replace the reviewed choice", async () => {
  await assert.rejects(check(null, "REVERSED"), changed);
});
test("a matching preference still grants no authority at preparation or start", async () => {
  await assert.rejects(check("REVERSED", "REVERSED"), blocked);
  await assert.rejects(check("REVERSED"), blocked);
});
test("no preference and a fresh Original selection keep their existing path", async () => {
  await check(null);
  await check("ORIGINAL");
});
test("an unknown stored mode cannot be used by either path", async () => {
  await assert.rejects(check("UNKNOWN"), blocked);
  await assert.rejects(check("UNKNOWN", "REVERSED"), changed);
});
