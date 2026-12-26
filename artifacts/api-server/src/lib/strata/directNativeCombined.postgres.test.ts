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
   // Rehearse only the SAVE audit section on a temporary history table.
   // No grant or signed evidence is synthesized for a real account.
   const fragment=read("heldStakeIssue.fragment.sql");
   const start=fragment.indexOf(" -- ARM can renew a superseded release");
   const end=fragment.indexOf(" RETURN jsonb_build_object('decision'",start);
   assert.ok(start>0&&end>start);
   const audit=fragment.slice(start,end).replaceAll("public.v13_production_observation","pg_temp.audit_observation");
   assert.doesNotMatch(audit,/\b(?:public|private)\./);
   const {digest}=await import("../v13-production/types");
   await db.query("CREATE TEMP TABLE audit_observation (LIKE public.v13_production_observation) ON COMMIT DROP");
   for(const n of [0,16]){
    await db.query("TRUNCATE pg_temp.audit_observation");
    if(n)await db.query(`INSERT INTO pg_temp.audit_observation(id,account_id,kind,payload,digest,observed_at)
      VALUES ('seed','fixture','OWNER_ACTIVATION_REQUEST','{}',repeat('0',64),now())`);
    await db.query(`DO $test$
     DECLARE
       at_time timestamptz:=clock_timestamp(); valid_before timestamptz:=at_time+interval '5 seconds';
       p_subject uuid:=gen_random_uuid(); p_account text:='fixture';
       source_model uuid:=gen_random_uuid(); successor uuid:=gen_random_uuid();
       next_id text:='next'; next_hash text:=repeat('f',64); received bigint:=${n};
       next_commissioning text:=repeat('c',64); amount integer:=3333;
       cash_preset text:='strata-cash-all-in-no-loss-v1';
       proof jsonb:='{"policyConfirmation":"I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION"}';
       a record; c record; p record; next_row record;
     BEGIN
       SELECT at_time reconciled_at,repeat('b',64) fee_artifact_digest,10000 minimum_exit_micros INTO a;
       SELECT valid_before valid_until INTO c;
       SELECT 'prior'::text id,1500 max_entry_stake_cents INTO p;
       SELECT at_time approved_at,p_subject::text approved_by,next_id id,next_hash policy_hash,9 AS version INTO next_row;
       ${audit}
     END $test$`);
    const out=await db.query("SELECT kind,payload,digest,observed_at FROM pg_temp.audit_observation WHERE id<>'seed'");
    assert.equal(out.rows.length,n?3:2);
    assert.equal(new Set(out.rows.map(r=>r.observed_at.toISOString())).size,1);
    for(const row of out.rows)assert.equal(row.digest,digest(row.payload));
    const change=out.rows.find(r=>r.kind==="OWNER_STAKE_POLICY_AMENDMENT")?.payload;
    const invalid=out.rows.find(r=>r.kind==="OWNER_STAKE_RELEASE_INVALIDATED")?.payload;
    assert.equal(change.newPolicyId,"next");
    assert.equal(change.presetSelection.capitalBudgetCents,3333);
    assert.equal(invalid.priorApprovalsRevoked,n);
    assert.equal(invalid.policyId,change.newPolicyId);
    assert.equal(invalid.stakeCents,change.newMaxStakeCents);
   }
   console.log("HELD_SAVE_PG17: matched activation history, canonical digests and release invalidation timestamps");
   console.log("HELD_CASH_PG17: 80/80 predicate cases, pinned fixture installation and invoker triggers verified; rolling back");
  }finally{try{await db.query("ROLLBACK");}finally{await db.end();}}
 });
}
