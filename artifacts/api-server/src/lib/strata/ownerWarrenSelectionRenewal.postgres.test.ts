import test,{after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {pool} from "@workspace/db";
import {renewWarrenReleaseOnArm} from "./ownerWarrenSelectionRenewal";
import {withOwnerArmFence} from "./ownerArmContext";
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from "../strategies/warrenStrikeIdentity";
import {readRuntimeBotChoice} from "../strategies/ownerBotCatalog";

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.match(url??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(process.env.DATABASE_URL,url);
after(()=>pool.end());
const owner=randomUUID(),account="rotation-fixture-account";
const policyHash="a".repeat(64),oldSha="b".repeat(40),sha="c".repeat(40);

test("native PG: exact ARM renews Warren release only, not account money or strategy",async()=>{
 await pool.query("CREATE SCHEMA IF NOT EXISTS auth;CREATE SCHEMA IF NOT EXISTS private");
 await pool.query("DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
 await pool.query("DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
 await pool.query("DO $$ BEGIN CREATE ROLE strata_api_runtime NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
 await pool.query("CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY)");
 await pool.query("ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_user_id uuid");
 await pool.query("ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 0");
 await pool.query("CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,arm_requested boolean,account_kill boolean)");
 await pool.query(readFileSync("../../lib/db/owner-self-release/009_owner_bot_selection.sql","utf8"));
 await pool.query(readFileSync("../../lib/db/owner-self-release/010_owner_bot_api_rls.sql","utf8"));
 await pool.query(readFileSync("../../lib/db/drizzle/0053_strike_owner_selection.sql","utf8"));
 await pool.query(readFileSync("../../lib/db/drizzle/0054_warren_strike_bot_selection.sql","utf8"));
 // The actual ARM fence SQL is parsed even in PREPARING state: provide its
 // complete final-scope columns in this isolated fixture without granting READY.
 await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_owner_arm_attempt(
   request_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,execution_account_id text NOT NULL,
   control_epoch bigint NOT NULL,release_commit_sha text NOT NULL,state text NOT NULL,
   expires_at timestamptz NOT NULL,final_key_fingerprint text,final_fee_digest text,
   final_policy_hash text,final_stake_cents integer)`);
 await pool.query(`CREATE TABLE IF NOT EXISTS public.strata_configured_stake(
   execution_account_id text PRIMARY KEY,configured_stake_cents integer)`);
 await pool.query("INSERT INTO auth.users(id) VALUES($1)",[owner]);
 await pool.query(`INSERT INTO public.v13_live_money_policy
  (id,version,state,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,
   champion_selected_at,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,
   max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,
   fee_policy_version,fee_source_url,fee_formula_version,policy_hash,created_by,approved_by,approved_at)
  VALUES('rotation-policy',1,'APPROVED','test',$1,$2,clock_timestamp(),2500,500,625,
   1000,1500,5000,15000,'test','test://fee','test', $3,$2,$2,clock_timestamp())`,
  ["e".repeat(64),owner,policyHash]);
 await pool.query(`INSERT INTO public.v13_production_account
  (id,policy_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,
   minimum_exit_micros,fee_artifact_digest,cash_precision_verified,commissioned,
   kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at,owner_user_id)
  VALUES($1,'rotation-policy',1,2,$2,$3,10000,$3,true,true,true,false,
    50000000,50000000,clock_timestamp(),$4::uuid)`,
  [account,"d".repeat(64),"f".repeat(64),owner]);
 await pool.query("UPDATE public.v13_live_money_policy SET execution_account_id=$1 WHERE id='rotation-policy'",[account]);
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease
  (execution_account_id,owner_user_id,state,arm_requested,account_kill)
  VALUES($1,$2::uuid,'released',false,false)`,[account,owner]);
 await pool.query(`INSERT INTO private.strata_owner_bot_selection
  (execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha,revision,request_id)
  VALUES($1,$2::uuid,$3,$4,$5,$6,37,$7::uuid)`,
  [account,owner,STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH,policyHash,oldSha,randomUUID()]);
 await pool.query(`INSERT INTO private.strata_owner_strike_selection
  (execution_account_id,owner_user_id,strategy_id,release_sha) VALUES($1,$2::uuid,$3,$4)`,
  [account,owner,STRIKE_WARREN_BOT,oldSha]);
 const requestId=randomUUID();
 await pool.query(`INSERT INTO private.strata_owner_arm_attempt
   (request_id,owner_user_id,execution_account_id,control_epoch,release_commit_sha,state,expires_at)
   VALUES($1::uuid,$2::uuid,$3,0,$4,'PREPARING',clock_timestamp()+interval '10 minutes')`,
  [requestId,owner,account,sha]);
 const fence={ownerId:owner,accountId:account,requestId,epoch:"0",sha,phase:"PREPARING" as const};
 const scope={ownerId:owner,accountId:account,releaseSha:sha,policyHash,botId:STRIKE_WARREN_BOT,botRevision:38};
 const before=(await pool.query("SELECT cash_micros::text,reserved_micros::text,kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1",[account])).rows[0];
 await assert.rejects(renewWarrenReleaseOnArm(scope,pool),/fence_unverified/);
 await assert.rejects(withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm({...scope,policyHash:"0".repeat(64)},pool)),/terms_unverified/);
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,pool));
 assert.equal(await readRuntimeBotChoice(pool,owner,account,policyHash,sha),STRIKE_WARREN_BOT);
 const selection=(await pool.query("SELECT bot_fingerprint,policy_hash,release_sha,revision FROM private.strata_owner_bot_selection WHERE execution_account_id=$1",[account])).rows[0];
 assert.equal(selection.bot_fingerprint,STRIKE_WARREN_BOT_HASH);
 assert.equal(selection.policy_hash,policyHash);
 assert.equal(selection.release_sha,sha);
 assert.equal(Number(selection.revision),38);
 assert.deepEqual((await pool.query("SELECT cash_micros::text,reserved_micros::text,kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1",[account])).rows[0],before);
 await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,pool));
 assert.equal((await pool.query("SELECT count(*)::int n FROM private.strata_owner_bot_selection_history WHERE execution_account_id=$1",[account])).rows[0].n,1);
 await pool.query("UPDATE public.v13_production_account SET owner_control_epoch=owner_control_epoch+1 WHERE id=$1",[account]);
 await assert.rejects(withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(scope,pool)),/owner_arm_interrupted/);
});
