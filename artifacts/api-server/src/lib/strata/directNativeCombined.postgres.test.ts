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

// Extend one existing PG17 loopback profile after its original assertions.
// No connection to an application account or external order service.
if(mode==="durable"&&process.env.STRATA_FIXTURE_CLASS_VARIANT==="class-refusal-yes"){
 test("held cash candidate: policy and recross guard rehearsal on a disposable clone",async()=>{
  const {readFileSync}=await import("node:fs");
  const {Client}=await import("pg");
  const read=(file:string)=>readFileSync("../../docs/qualification/held-cash-candidate/"+file,"utf8");
  const db=new Client({connectionString:process.env.V13_DISPOSABLE_DATABASE_URL});
  await db.connect();
  try{
   const result=await db.query(read("recross.cash.test.sql"));
   assert.deepEqual(result.rows,[{cases:"80",passed:"80"}]);
   const current=await db.query("SELECT current_setting('server_version_num')::integer/10000 AS major");
   assert.equal(current.rows[0].major,17);
   await db.query("BEGIN");
   for(const name of ["policy.pg17.fixture.sql","recross.pg17.fixture.sql"]){
     const src=read(name);
     assert.equal(src.match(/^BEGIN;$/gm)?.length,1);
     assert.equal(src.match(/^COMMIT;$/gm)?.length,1);
     await db.query(src.replace(/^BEGIN;$/m,"").replace(/^COMMIT;$/m,""));
   }
   const guard=await db.query(`SELECT count(*)::int n FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
    WHERE NOT p.prosecdef AND t.tgenabled='O' AND p.pronamespace='private'::regnamespace
      AND p.proname IN ('strata_class_intent_guard','strata_native_zero_source_guard',
        'strata_native_zero_registered','strata_review_policy_guard')`);
   assert.equal(guard.rows[0].n,4);
   console.log("HELD_CASH_PG17: 80/80 predicate cases, pinned fixture installation and invoker triggers verified; rolling back");
  }finally{try{await db.query("ROLLBACK");}finally{await db.end();}}
 });
}
