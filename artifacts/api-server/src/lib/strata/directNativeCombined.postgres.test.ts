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
   const {heldMigration}=await import("./heldMigration");
   const paired=heldMigration(read);
   for(const input of ["heldPolicy.fragment.sql","heldTarget.fragment.sql","heldWriters.fragment.sql","heldStakeIssue.fragment.sql","run-binding.fragment.sql"]){
     assert.throws(()=>heldMigration(name=>read(name)+(name===input?" ":"")),/unreviewed_held_migration_input/);
   }
   await db.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");
   // The full-recovery fixture owns tables as a distinct NOLOGIN backend.
   // First prove this drift is rejected. Only the disposable transaction
   // may model the production layout with a common table and guard owner.
   const target=await db.query(`SELECT current_user=session_user AND session_user='v13_test'
    AND current_database() ~ '^v13_disposable_[0-9]+
   await db.query(read("heldPolicy.fragment.sql"));
   await db.query(read("heldPolicy.pg17.test.sql"));
   const restricted=await db.query(read("heldWorkerPreflight.sql"));
   assert.equal(restricted.rows.length,1);
   assert.equal(Object.keys(restricted.rows[0]).length,8);
   assert.equal(restricted.rows[0].worker_isolated,false,"installer cannot be a worker");
   assert.equal(restricted.rows[0].held_gate_pinned,true);
   assert.equal(restricted.rows[0].held_policy_guarded,true);
   await db.query("SAVEPOINT ordinary_wallet");
   await assert.rejects(db.query("SELECT private.strata_held_stake_gate_v1(NULL,'{}',NULL,NULL,'{}')"),/held_scope_refused/);
   await db.query("ROLLBACK TO SAVEPOINT ordinary_wallet");
   await db.query("ROLLBACK");
   const old=await db.query(`SELECT (SELECT relowner='unknown_recovery_backend'::regrole FROM pg_class WHERE oid='public.v13_live_money_policy'::regclass) AND to_regprocedure('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)') IS NULL
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1'
     AS intact FROM pg_proc WHERE oid='private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure`);
   assert.deepEqual(old.rows,[{intact:true}]);
   console.log("HELD_MIGRATION_PG17: both restricted gates, typed policy cases, denial and paired rollback passed");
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
   // A publisher already holding the exclusive lock must exclude the save
   // before its serializable snapshot. Rollback/disconnect releases every lock.
   const peer=new Client({connectionString:process.env.V13_DISPOSABLE_DATABASE_URL});
   await peer.connect();
   try{
    await peer.query("BEGIN");
    const left=await peer.query("SELECT pg_try_advisory_xact_lock(1958371201,1) AS held");
    assert.equal(left.rows[0].held,true);
    const refused=await db.query("SELECT pg_try_advisory_lock_shared(1958371201,1) AS held");
    assert.equal(refused.rows[0].held,false);
    await peer.query("ROLLBACK");
    const pinned=await peer.query("SELECT pg_try_advisory_lock_shared(1958371201,1) AS held");
    assert.equal(pinned.rows[0].held,true);
    await peer.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");
    const visible=await peer.query(`SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()
      AND classid=1958371201::oid AND objid=1::oid AND objsubid=2 AND granted AND pg_locks.mode='ShareLock') AS held`);
    assert.equal(visible.rows[0].held,true);
    const withdraw=await db.query("SELECT pg_try_advisory_xact_lock(1958371201,1) AS held");
    assert.equal(withdraw.rows[0].held,false);
    await peer.query("ROLLBACK");
    const released=await peer.query("SELECT pg_advisory_unlock_shared(1958371201,1) AS done");
    assert.equal(released.rows[0].done,true);
   }finally{await peer.end()}
   console.log("HELD_PUBLICATION_PG17: publisher and pre-snapshot save exclude each other on separate sessions");
   // Rehearse only the SAVE audit section on a temporary history table.
   // No grant or signed evidence is synthesized for a real account.
   const fragment=read("heldStakeIssue.fragment.sql");
   // Compile each complete PL/pgSQL body in pg_temp with invoker rights.
   // This is a syntax and refusal test only. No grants or owner impersonation.
   const {createHash}=await import("node:crypto");
   const hostSource=read("heldOwnerGate.ts");
   const bodies=[["save",fragment,"p_input jsonb"],["run",read("run-binding.fragment.sql"),"p_decision text"]] as const;
   for(const [label,body,last] of bodies){
    assert.ok(!body.includes("$candidate$")&&body.trimEnd().endsWith("END;"));
    const hash=createHash("sha256").update(body).digest("hex");
    assert.ok(hostSource.includes("'"+hash+"'"),"review digest mismatch for "+label);
    await db.query(`CREATE FUNCTION pg_temp.held_${label}(
      p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,${last}
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $candidate$${body}$candidate$`);
    const digestCheck=await db.query(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS h
      FROM pg_proc WHERE pronamespace=pg_my_temp_schema() AND proname=$1 AND NOT prosecdef`,["held_"+label]);
    assert.deepEqual(digestCheck.rows,[{h:hash}]);
   }
   // Plan the same SELECT under PL/pgSQL even without an authorized owner.
   // The empty identity must resolve no row. Ambiguous columns are errors.
   const runBody=read("run-binding.fragment.sql");
   const runJoinStart=runBody.indexOf("SELECT r.request_id,r.control_epoch");
   const runJoinEnd=runBody.indexOf(";\n  IF attempt.terms",runJoinStart);
   const decl=runBody.slice(runBody.indexOf("DECLARE"),runBody.indexOf("\nBEGIN"));
   assert.ok(runJoinStart>0&&runJoinEnd>runJoinStart&&decl.startsWith("DECLARE"));
   await db.query(`DO $held_plan$
    ${decl}
    p_subject uuid; p_account text; p_binding jsonb;
    BEGIN
     ${runBody.slice(runJoinStart,runJoinEnd)};
     RAISE EXCEPTION 'unexpected_owner_selected';
    EXCEPTION WHEN no_data_found THEN NULL;
    END;
   $held_plan$`);
   console.log("HELD_PLAN_PG17: run join resolved with no owner selected");
   await db.query("SAVEPOINT unauthorized_save");
   await assert.rejects(db.query("SELECT pg_temp.held_save(NULL,'{}',NULL,NULL,'{}')"),/held_scope_refused/);
   await db.query("ROLLBACK TO SAVEPOINT unauthorized_save");
   const denied=await db.query("SELECT pg_temp.held_run(NULL,'{}',NULL,NULL,NULL) AS result");
   assert.deepEqual(denied.rows,[{result:null}]);
   console.log("HELD_GATE_PG17: compiled exact private save and run bodies, verified both hashes and unauthorized refusal");
   const start=fragment.indexOf(" -- ARM can renew a superseded release");
   const end=fragment.indexOf(" -- Read back the wallet after all writes.",start);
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
   // Exercise the actual final SELECT against synthetic rows. None of the
   // receipt fields may come from the submitted amount or from a write echo.
   const from=fragment.indexOf(" SELECT jsonb_build_object(",end);
   const to=fragment.indexOf(" IF clock_timestamp()>=least(c.valid_until",from);
   assert.ok(from>end&&to>from);
   const select=fragment.slice(from,to).replace("INTO STRICT wallet_view","AS view")
     .replace("public.v13_production_account","account_row")
     .replace("public.strata_configured_stake","stake_row")
     .replace("public.v13_live_money_policy","policy_row")
     .replace("private.kalshi_account_worker_lease","lease_row").trim().replace(/;$/,"");
   assert.doesNotMatch(select,/\b(?:public|private)\./);
   const wallet=await db.query(`WITH inputs AS (
    SELECT generate_series(0,12) AS n, 'example'::text AS p_account,
      '10000000-0000-4000-8000-000000000001'::uuid AS p_subject, 'new' AS next_id,repeat('c',64) AS next_hash,
      repeat('f',64) AS next_commissioning,4 AS revised,2000 AS amount,'strata-cash-all-in-no-loss-v1' AS cash_preset,
      jsonb_build_object('fencingToken','3','selectedPresetId','strata-cash-all-in-no-loss-v1') AS proof
   )
   SELECT n, result.view FROM inputs
    CROSS JOIN (VALUES (5)) a(revision)
    CROSS JOIN (VALUES ('old',8)) p(id,version)
    CROSS JOIN (VALUES ('saved')) st(id)
    LEFT JOIN LATERAL (
      WITH account_row AS (
       SELECT 'example' AS id,p_subject AS owner_user_id,'new' AS policy_id,6 AS revision,
       n<>1 AS kill_switch,n=2 AS execution_enabled,repeat('f',64) AS commissioning_digest,
       jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,'accountId','example',
         'policyId','new','policyHash',repeat(CASE WHEN n=3 THEN 'd' ELSE 'c' END,64)) AS owner_held_policy
      ),stake_row AS (
       SELECT 'saved' AS id,'example' AS execution_account_id,CASE WHEN n=4 THEN 3 ELSE 4 END AS revision,
        1 AS risk_preset_revision,CASE WHEN n=5 THEN 'strata-cash-all-in-allocation-100pct-v1'
          ELSE 'strata-cash-all-in-no-loss-v1' END AS risk_preset_id,
        CASE WHEN n=6 THEN 4500 ELSE 2000 END AS risk_capital_cents,CASE WHEN n=7 THEN 1500 ELSE 2000 END AS configured_stake_cents
      ),policy_row AS (
       SELECT 'new' AS id,'example' AS execution_account_id,9 AS version,'old' AS supersedes_policy_id,
        repeat('c',64) AS policy_hash,CASE WHEN n=8 THEN 'REVOKED' ELSE 'APPROVED' END AS state,
        p_subject::text AS approved_by,2000 AS capital_limit_cents,2000 AS max_entry_stake_cents,
        CASE WHEN n=9 THEN 1500 ELSE 2000 END AS max_entry_all_in_cents
      ),lease_row AS (
       SELECT 'example' AS execution_account_id,CASE WHEN n=10 THEN NULL ELSE p_subject END AS owner_user_id,
        'released' AS state,n=11 AS arm_requested,false AS account_kill,CASE WHEN n=12 THEN 4 ELSE 3 END AS fencing_token
      )
      ${select}
    ) result ON true ORDER BY n`);
   assert.equal(wallet.rows.length,13);
   assert.deepEqual(wallet.rows[0].view,{
     ownerUserId:"10000000-0000-4000-8000-000000000001",executionAccountId:"example",executionAccountExists:true,
     configuredStakeCents:2000,riskCapitalCents:2000,riskPresetId:"strata-cash-all-in-no-loss-v1",riskPresetRevision:1,
     stakeRevision:4,policyApproved:true,policyVersion:9,policyId:"new",policyHash:"c".repeat(64),
     approvedMaxEntryStakeCents:2000,approvedMaxEntryAllInCents:2000,
   });
   for(const row of wallet.rows.slice(1))assert.equal(row.view,null,"unexpected wallet match for case "+row.n);
   console.log("HELD_WALLET_PG17: exact $20 all-in revision and 12 mismatches verified");
   console.log("HELD_SAVE_PG17: matched activation history, canonical digests and release invalidation timestamps");
   console.log("HELD_CASH_PG17: 80/80 predicate cases, pinned fixture installation and invoker triggers verified; rolling back");
  }finally{try{await db.query("ROLLBACK");}finally{await db.end();}}
 });
}
 AND host(inet_server_addr())='127.0.0.1'
    AND host(inet_client_addr())='127.0.0.1' AND c.relowner='unknown_recovery_backend'::regrole
    AND c.relrowsecurity AND p.proowner=current_user::regrole AS allowed
    FROM pg_class c CROSS JOIN pg_proc p WHERE c.oid='public.v13_live_money_policy'::regclass
    AND p.oid='private.strata_review_policy_guard()'::regprocedure`);
   assert.deepEqual(target.rows,[{allowed:true}]);
   await db.query("SAVEPOINT drift");
   await assert.rejects(db.query(paired),/held_policy_table_or_principal_drift/);
   await db.query("ROLLBACK TO SAVEPOINT drift");
   await db.query("ALTER TABLE public.v13_live_money_policy OWNER TO v13_test");
   await db.query(paired);
   await db.query(read("heldPolicy.fragment.sql"));
   await db.query(read("heldPolicy.pg17.test.sql"));
   const restricted=await db.query(read("heldWorkerPreflight.sql"));
   assert.equal(restricted.rows.length,1);
   assert.equal(Object.keys(restricted.rows[0]).length,8);
   assert.equal(restricted.rows[0].worker_isolated,false,"installer cannot be a worker");
   assert.equal(restricted.rows[0].held_gate_pinned,true);
   assert.equal(restricted.rows[0].held_policy_guarded,true);
   await db.query("SAVEPOINT ordinary_wallet");
   await assert.rejects(db.query("SELECT private.strata_held_stake_gate_v1(NULL,'{}',NULL,NULL,'{}')"),/held_scope_refused/);
   await db.query("ROLLBACK TO SAVEPOINT ordinary_wallet");
   await db.query("ROLLBACK");
   const old=await db.query(`SELECT to_regprocedure('private.strata_held_stake_gate_v1(uuid,jsonb,uuid,text,jsonb)') IS NULL
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')='aefcc9cc91ff4ba059b781fa16fcfce35ccdef88cbe61bfbc13e537bf2f03bd1'
     AS intact FROM pg_proc WHERE oid='private.strata_direct_run_gate_v2(uuid,jsonb,uuid,text,text)'::regprocedure`);
   assert.deepEqual(old.rows,[{intact:true}]);
   console.log("HELD_MIGRATION_PG17: both restricted gates, typed policy cases, denial and paired rollback passed");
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
   // A publisher already holding the exclusive lock must exclude the save
   // before its serializable snapshot. Rollback/disconnect releases every lock.
   const peer=new Client({connectionString:process.env.V13_DISPOSABLE_DATABASE_URL});
   await peer.connect();
   try{
    await peer.query("BEGIN");
    const left=await peer.query("SELECT pg_try_advisory_xact_lock(1958371201,1) AS held");
    assert.equal(left.rows[0].held,true);
    const refused=await db.query("SELECT pg_try_advisory_lock_shared(1958371201,1) AS held");
    assert.equal(refused.rows[0].held,false);
    await peer.query("ROLLBACK");
    const pinned=await peer.query("SELECT pg_try_advisory_lock_shared(1958371201,1) AS held");
    assert.equal(pinned.rows[0].held,true);
    await peer.query("BEGIN ISOLATION LEVEL SERIALIZABLE READ WRITE");
    const visible=await peer.query(`SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND pid=pg_backend_pid()
      AND classid=1958371201::oid AND objid=1::oid AND objsubid=2 AND granted AND pg_locks.mode='ShareLock') AS held`);
    assert.equal(visible.rows[0].held,true);
    const withdraw=await db.query("SELECT pg_try_advisory_xact_lock(1958371201,1) AS held");
    assert.equal(withdraw.rows[0].held,false);
    await peer.query("ROLLBACK");
    const released=await peer.query("SELECT pg_advisory_unlock_shared(1958371201,1) AS done");
    assert.equal(released.rows[0].done,true);
   }finally{await peer.end()}
   console.log("HELD_PUBLICATION_PG17: publisher and pre-snapshot save exclude each other on separate sessions");
   // Rehearse only the SAVE audit section on a temporary history table.
   // No grant or signed evidence is synthesized for a real account.
   const fragment=read("heldStakeIssue.fragment.sql");
   // Compile each complete PL/pgSQL body in pg_temp with invoker rights.
   // This is a syntax and refusal test only. No grants or owner impersonation.
   const {createHash}=await import("node:crypto");
   const hostSource=read("heldOwnerGate.ts");
   const bodies=[["save",fragment,"p_input jsonb"],["run",read("run-binding.fragment.sql"),"p_decision text"]] as const;
   for(const [label,body,last] of bodies){
    assert.ok(!body.includes("$candidate$")&&body.trimEnd().endsWith("END;"));
    const hash=createHash("sha256").update(body).digest("hex");
    assert.ok(hostSource.includes("'"+hash+"'"),"review digest mismatch for "+label);
    await db.query(`CREATE FUNCTION pg_temp.held_${label}(
      p_custody uuid,p_binding jsonb,p_subject uuid,p_account text,${last}
    ) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $candidate$${body}$candidate$`);
    const digestCheck=await db.query(`SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS h
      FROM pg_proc WHERE pronamespace=pg_my_temp_schema() AND proname=$1 AND NOT prosecdef`,["held_"+label]);
    assert.deepEqual(digestCheck.rows,[{h:hash}]);
   }
   // Plan the same SELECT under PL/pgSQL even without an authorized owner.
   // The empty identity must resolve no row. Ambiguous columns are errors.
   const runBody=read("run-binding.fragment.sql");
   const runJoinStart=runBody.indexOf("SELECT r.request_id,r.control_epoch");
   const runJoinEnd=runBody.indexOf(";\n  IF attempt.terms",runJoinStart);
   const decl=runBody.slice(runBody.indexOf("DECLARE"),runBody.indexOf("\nBEGIN"));
   assert.ok(runJoinStart>0&&runJoinEnd>runJoinStart&&decl.startsWith("DECLARE"));
   await db.query(`DO $held_plan$
    ${decl}
    p_subject uuid; p_account text; p_binding jsonb;
    BEGIN
     ${runBody.slice(runJoinStart,runJoinEnd)};
     RAISE EXCEPTION 'unexpected_owner_selected';
    EXCEPTION WHEN no_data_found THEN NULL;
    END;
   $held_plan$`);
   console.log("HELD_PLAN_PG17: run join resolved with no owner selected");
   await db.query("SAVEPOINT unauthorized_save");
   await assert.rejects(db.query("SELECT pg_temp.held_save(NULL,'{}',NULL,NULL,'{}')"),/held_scope_refused/);
   await db.query("ROLLBACK TO SAVEPOINT unauthorized_save");
   const denied=await db.query("SELECT pg_temp.held_run(NULL,'{}',NULL,NULL,NULL) AS result");
   assert.deepEqual(denied.rows,[{result:null}]);
   console.log("HELD_GATE_PG17: compiled exact private save and run bodies, verified both hashes and unauthorized refusal");
   const start=fragment.indexOf(" -- ARM can renew a superseded release");
   const end=fragment.indexOf(" -- Read back the wallet after all writes.",start);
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
   // Exercise the actual final SELECT against synthetic rows. None of the
   // receipt fields may come from the submitted amount or from a write echo.
   const from=fragment.indexOf(" SELECT jsonb_build_object(",end);
   const to=fragment.indexOf(" IF clock_timestamp()>=least(c.valid_until",from);
   assert.ok(from>end&&to>from);
   const select=fragment.slice(from,to).replace("INTO STRICT wallet_view","AS view")
     .replace("public.v13_production_account","account_row")
     .replace("public.strata_configured_stake","stake_row")
     .replace("public.v13_live_money_policy","policy_row")
     .replace("private.kalshi_account_worker_lease","lease_row").trim().replace(/;$/,"");
   assert.doesNotMatch(select,/\b(?:public|private)\./);
   const wallet=await db.query(`WITH inputs AS (
    SELECT generate_series(0,12) AS n, 'example'::text AS p_account,
      '10000000-0000-4000-8000-000000000001'::uuid AS p_subject, 'new' AS next_id,repeat('c',64) AS next_hash,
      repeat('f',64) AS next_commissioning,4 AS revised,2000 AS amount,'strata-cash-all-in-no-loss-v1' AS cash_preset,
      jsonb_build_object('fencingToken','3','selectedPresetId','strata-cash-all-in-no-loss-v1') AS proof
   )
   SELECT n, result.view FROM inputs
    CROSS JOIN (VALUES (5)) a(revision)
    CROSS JOIN (VALUES ('old',8)) p(id,version)
    CROSS JOIN (VALUES ('saved')) st(id)
    LEFT JOIN LATERAL (
      WITH account_row AS (
       SELECT 'example' AS id,p_subject AS owner_user_id,'new' AS policy_id,6 AS revision,
       n<>1 AS kill_switch,n=2 AS execution_enabled,repeat('f',64) AS commissioning_digest,
       jsonb_build_object('name','HOLD_TO_SETTLEMENT_V1','ownerId',p_subject,'accountId','example',
         'policyId','new','policyHash',repeat(CASE WHEN n=3 THEN 'd' ELSE 'c' END,64)) AS owner_held_policy
      ),stake_row AS (
       SELECT 'saved' AS id,'example' AS execution_account_id,CASE WHEN n=4 THEN 3 ELSE 4 END AS revision,
        1 AS risk_preset_revision,CASE WHEN n=5 THEN 'strata-cash-all-in-allocation-100pct-v1'
          ELSE 'strata-cash-all-in-no-loss-v1' END AS risk_preset_id,
        CASE WHEN n=6 THEN 4500 ELSE 2000 END AS risk_capital_cents,CASE WHEN n=7 THEN 1500 ELSE 2000 END AS configured_stake_cents
      ),policy_row AS (
       SELECT 'new' AS id,'example' AS execution_account_id,9 AS version,'old' AS supersedes_policy_id,
        repeat('c',64) AS policy_hash,CASE WHEN n=8 THEN 'REVOKED' ELSE 'APPROVED' END AS state,
        p_subject::text AS approved_by,2000 AS capital_limit_cents,2000 AS max_entry_stake_cents,
        CASE WHEN n=9 THEN 1500 ELSE 2000 END AS max_entry_all_in_cents
      ),lease_row AS (
       SELECT 'example' AS execution_account_id,CASE WHEN n=10 THEN NULL ELSE p_subject END AS owner_user_id,
        'released' AS state,n=11 AS arm_requested,false AS account_kill,CASE WHEN n=12 THEN 4 ELSE 3 END AS fencing_token
      )
      ${select}
    ) result ON true ORDER BY n`);
   assert.equal(wallet.rows.length,13);
   assert.deepEqual(wallet.rows[0].view,{
     ownerUserId:"10000000-0000-4000-8000-000000000001",executionAccountId:"example",executionAccountExists:true,
     configuredStakeCents:2000,riskCapitalCents:2000,riskPresetId:"strata-cash-all-in-no-loss-v1",riskPresetRevision:1,
     stakeRevision:4,policyApproved:true,policyVersion:9,policyId:"new",policyHash:"c".repeat(64),
     approvedMaxEntryStakeCents:2000,approvedMaxEntryAllInCents:2000,
   });
   for(const row of wallet.rows.slice(1))assert.equal(row.view,null,"unexpected wallet match for case "+row.n);
   console.log("HELD_WALLET_PG17: exact $20 all-in revision and 12 mismatches verified");
   console.log("HELD_SAVE_PG17: matched activation history, canonical digests and release invalidation timestamps");
   console.log("HELD_CASH_PG17: 80/80 predicate cases, pinned fixture installation and invoker triggers verified; rolling back");
  }finally{try{await db.query("ROLLBACK");}finally{await db.end();}}
 });
}
