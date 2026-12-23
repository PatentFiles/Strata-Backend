import assert from "node:assert/strict";
import test,{after} from "node:test";
import {randomUUID} from "node:crypto";
import {pool} from "@workspace/db";
import {createV5DataOnlyOwnerSession,v5DataCollectionStatus} from "./dataOnlyOwnerSession";
import {stopStrikeLiveBrtiSampler} from "../v4/liveBrtiBuffer";
import {WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH} from "./spec";

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&
 /^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),
 "V5_DATA_START_REQUIRES_DISPOSABLE_LOCAL_POSTGRES");
const owner=randomUUID(),other=randomUUID(),account="v5-native-data-account",
 policy="v5-data-native-policy",fee="a".repeat(64),fingerprint="b".repeat(64),
 sha="c".repeat(40);
after(()=>pool.end());
async function init(){
 await pool.query("CREATE SCHEMA IF NOT EXISTS private");
 await pool.query("CREATE TABLE IF NOT EXISTS private.strata_owner_bot_selection(execution_account_id text primary key,owner_user_id uuid not null,bot_id text not null,bot_fingerprint text not null,policy_hash text not null,release_sha text not null)");
 await pool.query("CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease(execution_account_id text primary key,owner_user_id uuid not null,state text not null,arm_requested boolean not null,account_kill boolean not null,fencing_token bigint default 1,heartbeat_at timestamptz not null,released_at timestamptz)");
 await pool.query("INSERT INTO v13_live_money_policy(id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at) VALUES($1,1,'APPROVED','data-only-test',$2,$3,now(),5000,500,550,1000,1500,5000,15000,'fixture','https://invalid.test','fixture',$4,$3,$3,now())",
 [policy,fee,owner,fingerprint]);
 await pool.query("INSERT INTO v13_production_account(id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id) VALUES($1,$2,1,2,$3,$4,10000,$4,true,true,false,true,50000000,50000000,clock_timestamp(),$5::uuid)",
 [account,policy,fingerprint,fee,owner]);
 await pool.query("UPDATE v13_live_money_policy SET execution_account_id=$1 WHERE id=$2",[account,policy]);
 await pool.query("INSERT INTO private.strata_owner_bot_selection(execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha) VALUES($1,$2::uuid,$3,$4,$5,$6)",
 [account,owner,WARREN_V5_DATA_BOT_ID,WARREN_V5_DATA_PARAMETER_HASH,fingerprint,sha]);
 await pool.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state,arm_requested,account_kill,fencing_token,heartbeat_at,released_at) VALUES($1,$2::uuid,'released',false,false,1,clock_timestamp(),clock_timestamp())",[account,owner]);
}
test("native owner start data-only claims safe released lease, no financial changes or orders",async()=>{
 await init();
 const originalSha=process.env.RAILWAY_GIT_COMMIT_SHA;
 process.env.RAILWAY_GIT_COMMIT_SHA=sha;
 const session=createV5DataOnlyOwnerSession(pool);
 try {
  assert.equal((await session.start({userId:other,accountId:account,action:"START"})).ok,false);
  assert.equal((await session.start({userId:owner,accountId:account,action:"ARM"})).ok,false);
  assert.equal((await session.start({userId:owner,accountId:account,action:"START"})).ok,true);
  assert.equal(session.isScheduled(owner,account),true);
  const l=(await pool.query("SELECT state,arm_requested,account_kill FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
  assert.deepEqual({state:l.state,arm_requested:l.arm_requested,account_kill:l.account_kill},
   {state:"owned",arm_requested:true,account_kill:false});
  const health=v5DataCollectionStatus(owner,account)!;
  assert.equal(health.scheduled,true);
  assert.equal(health.ordersSubmitted,0);
  assert.equal(health.financialWrites,0);
  const cash=(await pool.query("SELECT cash_micros::text AS cash,reserved_micros::text AS reserve FROM v13_production_account WHERE id=$1",[account])).rows[0];
  assert.equal(cash.cash,"50000000");
  assert.equal(cash.reserve,"0");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_intent WHERE account_id=$1",[account])).rows[0].n,0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM v13_production_event WHERE account_id=$1",[account])).rows[0].n,0);
 } finally {
  await session.quiesce?.();
  stopStrikeLiveBrtiSampler();
  if(originalSha===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;
  else process.env.RAILWAY_GIT_COMMIT_SHA=originalSha;
 }
});
