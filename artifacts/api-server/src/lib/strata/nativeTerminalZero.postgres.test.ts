import assert from "node:assert/strict";
import test from "node:test";
import {nativeRecrossSelected} from "../v13-production/nativeTerminalZero";
import {runEconomicDischargeFullCycle} from "./heldSupervisorDispatch.postgres.fixture";

const mode=process.env.STRATA_OFFLINE_NATIVE_ZERO;
assert.ok(mode==="reviewed"||mode==="durable");
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
assert.equal(process.env.NODE_ENV,"test");
assert.equal(process.env.DATABASE_URL,process.env.V13_DISPOSABLE_DATABASE_URL);
assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);

test("native recross stays off without both selectors and exact current BRTI release",()=>{
  const sha="d".repeat(40);
  assert.equal(nativeRecrossSelected(sha),false);
  process.env.STRATA_NATIVE_ZERO_RECROSS_ENABLED="true";
  process.env.STRATA_NATIVE_ZERO_RECROSS_SHA="c".repeat(40);
  assert.equal(nativeRecrossSelected(sha),false);
  process.env.STRATA_NATIVE_ZERO_RECROSS_SHA=sha;
  assert.equal(nativeRecrossSelected(sha),false);
  delete process.env.STRATA_NATIVE_ZERO_RECROSS_SHA;
  delete process.env.STRATA_NATIVE_ZERO_RECROSS_ENABLED;
});

test(mode+" owned worker registers one native recross and revalidates FINAL with transport disabled",async()=>{
  await runEconomicDischargeFullCycle(false,"candidate",mode==="durable",undefined,true,false,true,
    undefined,false,false,undefined,false,"native_terminal_zero");
});
