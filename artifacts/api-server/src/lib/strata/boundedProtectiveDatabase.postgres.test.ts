import test from "node:test";
import assert from "node:assert/strict";
import {setTimeout as pause} from "node:timers/promises";
import {pool,type Pool} from "@workspace/db";
import {boundedProtectiveFeeReadDatabase,ProtectivePreparationInterrupted,protectivePreparationDeadline} from "./protectivePreparationDeadline";
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const NativePool=pool.constructor as new(config:{connectionString:string;max:number;application_name:string;connectionTimeoutMillis:number})=>Pool;
const start=()=>new NativePool({connectionString:url!,max:1,application_name:"protective_fee_deadline_fixture",connectionTimeoutMillis:10_000});
test("actual PostgreSQL lock wait does not outlive one bounded fee attempt",async()=>{
 const p=start(), guard=await pool.connect();
 try{
  await pool.query("CREATE TABLE protective_fee_deadline_lock_fixture (id integer PRIMARY KEY)");
  await pool.query("INSERT INTO protective_fee_deadline_lock_fixture VALUES (1)");
  await guard.query("BEGIN");
  await guard.query("SELECT id FROM protective_fee_deadline_lock_fixture FOR UPDATE");
  const bounded=boundedProtectiveFeeReadDatabase(protectivePreparationDeadline(),p);
  const begin=performance.now();
  const cancelled=assert.rejects(bounded.query("SELECT id FROM protective_fee_deadline_lock_fixture FOR SHARE"));
  let locked=false;
  for(let i=0;i<35;i++){
   const result=await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'",["protective_fee_deadline_fixture"]);
   if(result.rows[0].n===1){locked=true;break;}
   await pause(20);
  }
  assert.equal(locked,true,"native worker query must actually block on PostgreSQL");
  await cancelled;
  assert.ok(performance.now()-begin<5000);
  assert.equal(p.totalCount,0,"active connection is destroyed, not reused");
  for(let i=0;i<30;i++){
   const lingering=await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1",["protective_fee_deadline_fixture"]);
   if(lingering.rows[0].n===0)break;
   if(i===29)assert.fail("old backend is still live after its deadline");
   await pause(20);
  }
  assert.equal((await p.query("SELECT 7 AS n")).rows[0].n,7,"later tick can take a new connection while lock is still held");
 }finally{await guard.query("ROLLBACK");guard.release();await p.end();}
});
test("an interrupted queued checkout cannot execute SQL after the worker proceeds",async()=>{
 const p=start(), incumbent=await p.connect();
 const signal=new AbortController();
 try{
  const bounded=boundedProtectiveFeeReadDatabase(protectivePreparationDeadline(signal.signal),p);
  const blocked=assert.rejects(bounded.query("SELECT pg_sleep(20)"),{message:"protective_pre_intent_kill"});
  while(p.waitingCount!==1)await pause(1);
  signal.abort(new ProtectivePreparationInterrupted("kill"));
  await blocked;
 }finally{incumbent.release();}
 try{assert.equal((await p.query("SELECT 7 AS n")).rows[0].n,7);}finally{await p.end();}
});
test.after(async()=>pool.end());
