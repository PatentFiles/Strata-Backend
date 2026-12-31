import assert from "node:assert/strict";
import test from "node:test";
import { assertChampionDirectionDormant } from "./championDirectionFence";

import { approvedFromRow } from "./approvedPolicyRow";
import { computeV13LiveMoneyPolicyHash } from "../v13MoneyPolicyCodec";

const fixture = {
  id:"legacy", version:2, state:"APPROVED", created_by:"owner", approved_by:"owner",
  capital_limit_cents:500, max_entry_stake_cents:500, max_entry_all_in_cents:500,
  max_open_positions:1, max_daily_loss_cents:500, max_total_loss_cents:500,
  max_quote_age_ms:1000, max_fee_evidence_age_ms:15000,
};
const original={...fixture,policy_hash:computeV13LiveMoneyPolicyHash(approvedFromRow(fixture)!)};

const changed = /owner_arm_direction_scope_changed/;
const blocked = /champion_direction_separate_authority_required/;
const check = (mode: string | null, expected?: "REVERSED", policies:unknown[]=[original]) =>
  assertChampionDirectionDormant({
    async query(sql, args) {
      if (sql.includes("set_config")) {
        assert.deepEqual(args, ["owner"]);
        return {rows: []};
      }
      if (sql.includes("to_jsonb(p) AS policy")) {
        assert.deepEqual(args?.slice(0,2), ["account","owner"]);
        assert.match(sql,/FOR SHARE OF p/);
        return {rows:policies.map(policy=>({policy}))};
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

test("Original refuses an ambiguous, absent or direction-bound financial anchor",async()=>{
  for (const rows of [
    [],[original,original],[null],[{...original,champion_direction_mode:null}],
    [{...original,champion_direction_mode:"CHAMPION_REVERSED_OWNER_V1",champion_direction_revision:1}],
    [{...original,championDirectionMode:"CHAMPION_REVERSED_OWNER_V1"}],
    [{...original,max_quote_age_ms:999}],
  ]) await assert.rejects(check("ORIGINAL",undefined,rows),changed);
  await check("ORIGINAL",undefined,[{...original,champion_direction_mode:null,champion_direction_revision:null}]);
});
