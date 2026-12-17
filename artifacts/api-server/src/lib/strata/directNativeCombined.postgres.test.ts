import assert from "node:assert/strict";
import test from "node:test";
import {runEconomicDischargeFullCycle} from "./heldSupervisorDispatch.postgres.fixture";

const mode=process.env.STRATA_OFFLINE_NATIVE_ZERO;
assert.ok(mode==="reviewed"||mode==="durable");
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
assert.equal(process.env.NODE_ENV,"test");
assert.match(process.env.STRATA_COMBINED_FIXTURE_SHA??"",/^[a-f0-9]{40}$/);
assert.equal(process.env.DATABASE_URL,process.env.V13_DISPOSABLE_DATABASE_URL);
assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);

if(process.env.STRATA_DISPOSABLE_CLAIM_LOSS==="true"){
  test("worker process loss between claim and schedule acknowledgement",async()=>{
    const {loseAfterFencedClaim}=await import("../../direct-review/controlledNative.fixture");
    await loseAfterFencedClaim();
    assert.fail("process did not terminate");
  });
}else test(mode+(process.env.STRATA_FIXTURE_CLASS_VARIANT?.startsWith("class-refusal-")?
  " Champion over-cap PREPARE refusal then fresh crossing, restricted worker, loopback only":
  process.env.STRATA_FIXTURE_CLASS_VARIANT?.startsWith("ack-gap")?
  " delayed ACK history with four discharged exits, loopback only":process.env.STRATA_FIXTURE_FEE_WINDOW?" owner fee-window amendment only, no run or transport":
  " Direct sizing on native recross under restricted runtime, no order transport"),async()=>{
  await runEconomicDischargeFullCycle(false,"candidate",mode==="durable",undefined,true,false,true,
    undefined,false,false,undefined,false,"direct_native_combined");
});
