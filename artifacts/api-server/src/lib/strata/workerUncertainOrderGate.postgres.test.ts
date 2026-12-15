import "./transactionalWorkerHeartbeat.test";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { pool } from "@workspace/db";
import { readFileSync } from "node:fs";
import { heartbeatLeaseInTransaction } from "./transactionalWorkerHeartbeat";
import { heartbeatLease } from "./personalExecutionSupervisor";
import { readUnresolvedIntentMode } from "./workerUncertainOrderGate";

const url = process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url && /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url), "explicit disposable cluster required");
after(() => pool.end());

test("final-fence uncertainty exemption is exact-account, exact-intent, ENTRY and DISPATCHED only", async () => {
  const db = await pool.connect();
  try {
    await db.query(`CREATE SCHEMA IF NOT EXISTS private;
      CREATE TEMP TABLE v13_production_intent(id text,account_id text,kind text,state text);
      CREATE TABLE IF NOT EXISTS private.strata_emergency_exit_reservations(execution_account_id text,state text);`);
    const query = (sql: string, params: unknown[]) => db.query(sql, params);
    await db.query("INSERT INTO v13_production_intent VALUES('current','account','ENTRY','DISPATCHED')");
    assert.deepEqual(await readUnresolvedIntentMode(query, "account"), {ok:true,mode:"recovery"});
    assert.deepEqual(await readUnresolvedIntentMode(query, "account", "current"), {ok:true,mode:"entries"});
    assert.deepEqual(await readUnresolvedIntentMode(query, "account", "different"), {ok:true,mode:"recovery"});
    for (const [kind,state] of [["ENTRY","UNKNOWN"],["EXIT","DISPATCHED"],["EXIT","UNKNOWN"]]) {
      await db.query("UPDATE v13_production_intent SET kind=$1,state=$2", [kind,state]);
      assert.deepEqual(await readUnresolvedIntentMode(query,"account","current"),{ok:true,mode:"recovery"});
    }
    await db.query("UPDATE v13_production_intent SET kind='ENTRY',state='DISPATCHED'");
    await db.query("INSERT INTO v13_production_intent VALUES('other','account','ENTRY','DISPATCHED')");
    assert.deepEqual(await readUnresolvedIntentMode(query,"account","current"),{ok:true,mode:"recovery"});
    await db.query("UPDATE v13_production_intent SET account_id='foreign' WHERE id='other'");
    assert.deepEqual(await readUnresolvedIntentMode(query,"account","other"),{ok:true,mode:"recovery"});
    for (const state of ["PREPARED","DISPATCHED","UNKNOWN"]) {
      await db.query("DELETE FROM private.strata_emergency_exit_reservations");
      await db.query("INSERT INTO private.strata_emergency_exit_reservations VALUES('account',$1)",[state]);
      assert.deepEqual(await readUnresolvedIntentMode(query,"account","current"),{ok:true,mode:"recovery"});
    }
  } finally { db.release(); }
});


test("final snapshot heartbeat reuses the held worker-lease transaction instead of self-deadlocking",async()=>{
  const holder=await pool.connect(),other=await pool.connect();
  const owner="11111111-1111-4111-8111-111111111111";
  try {
    await holder.query(`CREATE TABLE private.kalshi_account_worker_lease (
      execution_account_id text PRIMARY KEY,owner_user_id uuid,holder_id text,
      fencing_token bigint,state text,account_kill boolean,arm_requested boolean,
      credential_fingerprint text,heartbeat_at timestamptz)`);
    await holder.query(`INSERT INTO private.kalshi_account_worker_lease VALUES
      ('account',$1,'worker',1,'owned',false,true,'fingerprint',now())`,[owner]);
    await holder.query("BEGIN");
    await holder.query("SELECT * FROM private.kalshi_account_worker_lease FOR SHARE");
    await other.query("BEGIN");
    await other.query("SET LOCAL lock_timeout='100ms'");
    const input={executionAccountId:"account",ownerUserId:owner,holderId:"worker",
      fencingToken:1,fingerprint:"fingerprint",now:new Date().toISOString()};
    // Reproduces the old separate-pool path: it cannot upgrade a lease lock
    // held by the final entry transaction, and reports a stale worker fence.
    assert.deepEqual(await heartbeatLease(other,input),{ok:false,reason:"stale_worker_fence"});
    await other.query("ROLLBACK");
    assert.deepEqual(await heartbeatLease(holder,input),{ok:true,armRequested:true});
    await holder.query("COMMIT");
    // Exercise the real helper above; also pin the supervisor routing so a
    // future refactor cannot silently put the final heartbeat back on db.
    const source=readFileSync("src/lib/strata/personalExecutionSupervisor.ts","utf8");
    const start=source.indexOf("readSnapshot: async () => {"),end=source.indexOf("readMarket: async (market,side,context,purpose)=>{");
    assert.ok(start>=0&&end>start,"pin only the actual signed-snapshot callback, not the rest of the supervisor");
    const body=source.slice(start,end);
    assert.match(body,/proofTx \? heartbeatLeaseInTransaction : heartbeatLease/);
    assert.match(body,/loadRequests\(snapshotDb, input.accountId\)/);
    assert.doesNotMatch(body,/heartbeatLease\(db,/);
  } finally {
    await holder.query("ROLLBACK");await other.query("ROLLBACK");
    holder.release();other.release();
  }
});


test("transactional heartbeat retains STOP lock and rollback ownership; exact owner holder fence fingerprint only",async()=>{
 const holder=await pool.connect(),other=await pool.connect();
 const input={executionAccountId:"account",ownerUserId:"11111111-1111-4111-8111-111111111111",holderId:"worker",fencingToken:1,fingerprint:"fingerprint",now:"2026-11-18T00:00:00Z"};
 try {
  for(const wrong of [{executionAccountId:"foreign"},{ownerUserId:"22222222-2222-4222-8222-222222222222"},{holderId:"other"},{fencingToken:2},{fingerprint:"revoked"}])assert.deepEqual(await heartbeatLeaseInTransaction(holder,{...input,...wrong}),{ok:false,reason:"stale_worker_fence"});
  const before=await holder.query("SELECT heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id='account'");
  await holder.query("BEGIN");
  assert.deepEqual(await heartbeatLeaseInTransaction(holder,input),{ok:true,armRequested:true});
  await other.query("BEGIN");await other.query("SET LOCAL lock_timeout='100ms'");
  await assert.rejects(other.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='account'"),(e:unknown)=>(e as {code:string}).code==='55P03');
  await other.query("ROLLBACK");await holder.query("ROLLBACK");
  assert.deepEqual((await holder.query("SELECT heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id='account'")).rows,before.rows);
  await other.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='account'");
  await holder.query("BEGIN");
  assert.deepEqual(await heartbeatLeaseInTransaction(holder,input),{ok:true,armRequested:false});
  await holder.query("COMMIT");
  await other.query("UPDATE private.kalshi_account_worker_lease SET account_kill=true WHERE execution_account_id='account'");
  assert.deepEqual(await heartbeatLeaseInTransaction(holder,input),{ok:false,reason:"stale_worker_fence"});
 }finally{await holder.query("ROLLBACK");await other.query("ROLLBACK");holder.release();other.release();}
});

import {refreshWarrenProtectiveProgress} from './warrenProtectiveReadPipeline';
test('native Warren progress heartbeat cannot resurrect expiry, cross owner scope, undo STOP or KILL',async()=>{
 const scope={accountId:'warren-progress',ownerId:'11111111-1111-4111-8111-111111111111',
  holderId:'warren-worker',fencingToken:77,fingerprint:'b'.repeat(64)};
 // This unit fixture tests progress, not financial authorization. A DRAFT
 // policy satisfies the real FK without inventing a live policy approval.
 await pool.query(`INSERT INTO public.v13_live_money_policy(id,version,created_by)
  VALUES('progress-policy',1,'isolated-test')`);
 await pool.query(`INSERT INTO public.v13_production_account
  (id,owner_user_id,policy_id,subaccount,exchange_index,key_fingerprint,commissioned,commissioning_digest,
   minimum_exit_micros,execution_enabled,kill_switch,cash_micros,initial_cash_micros,reserved_micros)
  VALUES($1,$2,'progress-policy',1,2,$3,true,$3,10000,true,false,25000000,25000000,0)`,
  [scope.accountId,scope.ownerId,scope.fingerprint]);
 await pool.query(`INSERT INTO public.live_execution_config(id,mode,live_execution_enabled,manual_kill_switch)
  VALUES('singleton','V13_PRODUCTION',true,false) ON CONFLICT(id) DO UPDATE
  SET live_execution_enabled=true,manual_kill_switch=false`);
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease VALUES
  ($1,$2,$3,$4,'owned',false,true,$5,clock_timestamp()-interval '2 seconds')`,
  [scope.accountId,scope.ownerId,scope.holderId,scope.fencingToken,scope.fingerprint]);
 for(const wrong of [{ownerId:'22222222-2222-4222-8222-222222222222'},{fencingToken:78},{holderId:'foreign'},{fingerprint:'c'.repeat(64)}])
  assert.deepEqual(await refreshWarrenProtectiveProgress(pool,{...scope,...wrong}),{ok:false});
 assert.deepEqual(await refreshWarrenProtectiveProgress(pool,scope),{ok:true,armRequested:true});
 await pool.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id=$1",[scope.accountId]);
 assert.deepEqual(await refreshWarrenProtectiveProgress(pool,scope),{ok:true,armRequested:false});
 const stopped=(await pool.query('SELECT arm_requested,fencing_token,holder_id FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[scope.accountId])).rows[0];
 assert.deepEqual(stopped,{arm_requested:false,fencing_token:'77',holder_id:'warren-worker'});
 for(const clock of ["clock_timestamp()-interval '6 seconds'","clock_timestamp()+interval '1 minute'"]){
  await pool.query(`UPDATE private.kalshi_account_worker_lease SET heartbeat_at=${clock} WHERE execution_account_id=$1`,[scope.accountId]);
  const before=(await pool.query('SELECT heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[scope.accountId])).rows;
  assert.deepEqual(await refreshWarrenProtectiveProgress(pool,scope),{ok:false});
  assert.deepEqual((await pool.query('SELECT heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1',[scope.accountId])).rows,before);
 }
 await pool.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp(),account_kill=true WHERE execution_account_id=$1",[scope.accountId]);
 assert.deepEqual(await refreshWarrenProtectiveProgress(pool,scope),{ok:false});
 await pool.query("UPDATE private.kalshi_account_worker_lease SET account_kill=false WHERE execution_account_id=$1",[scope.accountId]);
 await pool.query("UPDATE public.v13_production_account SET kill_switch=true WHERE id=$1",[scope.accountId]);
 assert.deepEqual(await refreshWarrenProtectiveProgress(pool,scope),{ok:false});
 console.log('WARREN_EXIT_PROGRESS_GUARDS_PASS');
});