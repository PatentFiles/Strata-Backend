import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pool} from '@workspace/db';
import {CHAMPION_BOT,BOT_SELECT_CONFIRM,readOwnerBotCatalog,selectOwnedBot,prepareOwnerBotChange,readRuntimeBotChoice} from './ownerBotCatalog';
import {V13_CHAMPION_PARAMETER_HASH} from '@workspace/v13-strategy';
import {hasRecordedOwnerPolicyApproval} from './ownerApprovedPolicyRenewal';
import {ownerPolicyApprovalFixture} from './ownerApprovedPolicyRenewal.testFixture';
import {STRIKE_WARREN_BOT,STRIKE_WARREN_BOT_HASH} from './warrenStrikeIdentity';
import {renewWarrenReleaseOnArm} from '../strata/ownerWarrenSelectionRenewal';
import {withOwnerArmFence} from '../strata/ownerArmContext';
assert.match(process.env.V13_DISPOSABLE_DATABASE_URL??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
after(()=>pool.end());

test('native PostgreSQL: two owners renew saved approved risk, stale cash and release with no trade or transfer',async()=>{
 const before=process.env.RAILWAY_GIT_COMMIT_SHA,sha='b'.repeat(40);
 try{
  process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  await pool.query(`CREATE SCHEMA IF NOT EXISTS auth; CREATE SCHEMA IF NOT EXISTS private;
   DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
   DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
   CREATE TABLE IF NOT EXISTS auth.users(id uuid primary key);
   ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_user_id uuid;
   ALTER TABLE public.v13_production_account ADD COLUMN IF NOT EXISTS owner_control_epoch bigint NOT NULL DEFAULT 0;
   CREATE TABLE IF NOT EXISTS private.kalshi_account_worker_lease(execution_account_id text primary key,owner_user_id uuid,
    state text,arm_requested boolean,account_kill boolean,fencing_token bigint default 1,released_at timestamptz,heartbeat_at timestamptz);
   CREATE TABLE IF NOT EXISTS private.kalshi_owner_topups(execution_account_id text,owner_user_id uuid,state text);
   CREATE TABLE IF NOT EXISTS private.strata_emergency_exit_reservations(execution_account_id text,state text);
   CREATE TABLE IF NOT EXISTS public.strata_configured_stake(id text primary key,execution_account_id text unique,
    configured_stake_cents integer,revision integer,updated_at timestamptz,risk_preset_id text,risk_preset_revision integer,risk_capital_cents integer);`);
  await pool.query(readFileSync('../../lib/db/owner-self-release/009_owner_bot_selection.sql','utf8'));
  // Champion renewal clears any leftover strike row; the table is part of the
  // current selection schema and must exist before selectOwnedBot writes.
  await pool.query(readFileSync('../../lib/db/drizzle/0053_strike_owner_selection.sql','utf8'));
  await pool.query(readFileSync('../../lib/db/drizzle/0054_warren_strike_bot_selection.sql','utf8'));
  await pool.query(`CREATE TABLE IF NOT EXISTS private.strata_owner_arm_attempt(
    request_id uuid PRIMARY KEY,owner_user_id uuid NOT NULL,execution_account_id text NOT NULL,
    control_epoch bigint NOT NULL,release_commit_sha text NOT NULL,state text NOT NULL,
    expires_at timestamptz NOT NULL,final_key_fingerprint text,final_fee_digest text,
    final_policy_hash text,final_stake_cents integer)`);
  const fixtures=[ownerPolicyApprovalFixture(),ownerPolicyApprovalFixture()];
  const insertPolicy=async(row:Record<string,unknown>)=>{
   const keys=Object.keys(row);
   await pool.query(`INSERT INTO public.v13_live_money_policy (${keys.join(',')}) VALUES (${keys.map((_,i)=>'$'+(i+1)).join(',')})`,Object.values(row));
  };
  for(const [index,f] of fixtures.entries()){
   const {scope,row}=f;
   await pool.query('INSERT INTO auth.users(id) VALUES($1::uuid)',[scope.owner]);
   await insertPolicy({...row.previous_policy,execution_account_id:null});
   await pool.query(`INSERT INTO public.v13_production_account
    (id,policy_id,owner_user_id,subaccount,exchange_index,key_fingerprint,commissioning_digest,minimum_exit_micros,
     fee_artifact_digest,cash_precision_verified,commissioned,kill_switch,execution_enabled,cash_micros,initial_cash_micros,reconciled_at)
    VALUES($1,$2,$3::uuid,1,2,$4,$5,10000,$5,true,true,true,false,26285100,26285100,clock_timestamp()-interval '2 hours')`,
    [scope.account,row.previous_policy.id,scope.owner,'d'.repeat(64),row.fee_artifact_digest]);
   await pool.query('UPDATE public.v13_live_money_policy SET execution_account_id=$1 WHERE id=$2',[scope.account,row.previous_policy.id]);
   await insertPolicy(row.policy);
   await pool.query('UPDATE public.v13_production_account SET policy_id=$2 WHERE id=$1',[scope.account,scope.policyId]);
   await pool.query(`INSERT INTO public.strata_configured_stake
    (id,execution_account_id,configured_stake_cents,revision,updated_at,risk_preset_id,risk_preset_revision,risk_capital_cents)
    VALUES($1,$1,200,3,clock_timestamp(),$2,1,500)`,[scope.account,row.risk_preset_id]);
   await pool.query(`INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest)
    VALUES($1,$2,'OWNER_STAKE_POLICY_AMENDMENT',$3::jsonb,$4)`,[randomUUID(),scope.account,JSON.stringify(row.payload),row.digest]);
   await pool.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,state,arm_requested,account_kill)
    VALUES($1,$2::uuid,'killed',false,true)`,[scope.account,scope.owner]);
   const selectedBot=index===0?STRIKE_WARREN_BOT:CHAMPION_BOT;
   const selectedHash=index===0?STRIKE_WARREN_BOT_HASH:V13_CHAMPION_PARAMETER_HASH;
   await pool.query(`INSERT INTO private.strata_owner_bot_selection
    (execution_account_id,owner_user_id,bot_id,bot_fingerprint,policy_hash,release_sha,revision,request_id)
    VALUES($1,$2::uuid,$3,$4,$5,$6,1,$7::uuid)`,[scope.account,scope.owner,selectedBot,selectedHash,
     scope.selectedPolicyHash,'c'.repeat(40),randomUUID()]);
   if(index===0)await pool.query(`INSERT INTO private.strata_owner_strike_selection
    (execution_account_id,owner_user_id,strategy_id,release_sha)
    VALUES($1,$2::uuid,$3,$4)`,[scope.account,scope.owner,STRIKE_WARREN_BOT,'c'.repeat(40)]);
  }
  for(const [index,{scope,row}] of fixtures.entries()){
   assert.equal(await hasRecordedOwnerPolicyApproval(pool,scope),true,'real persisted approval verifies');
   assert.equal(await hasRecordedOwnerPolicyApproval(pool,{...scope,owner:randomUUID()}),false,'foreign owner rejected');
   const stale=await readOwnerBotCatalog(scope.owner,pool);
   assert.equal(stale.ok,true);if(!stale.ok)throw Error('catalog_unverified');
   assert.equal(stale.savedPolicyReauthorization,true);assert.equal(stale.releaseOnlyReauthorization,false);
   assert.equal(stale.reason,'owner_bot_cash_reconciliation_stale');
   let reconciles=0;
   const fresh=await prepareOwnerBotChange(scope.owner,{confirmation:'PREPARE_STOPPED_OWNER_BOT_CHANGE_V1'},pool,async()=>{
    reconciles++;
    // Isolated signed-read port fixture: no exchange credentials or external I/O.
    await pool.query('UPDATE public.v13_production_account SET reconciled_at=clock_timestamp() WHERE id=$1',[scope.account]);
    return {ok:true,reason:'fixture_signed_cash_verified'};
   });
   assert.equal(fresh.ok,true,JSON.stringify(fresh));assert.equal(reconciles,1);
   if(!fresh.ok)throw Error('cash_preparation_unverified');
   assert.equal(fresh.catalog.reason,'owner_bot_requires_saved_policy_reauthorization');
   if(index===0){
    // This is the exact recorded stake-SAVE path, with two different policy
    // hashes and a different SHA. ARM must preserve Warren and change only
    // the selection binding, never the owner-approved financial terms.
    const requestId=randomUUID();
    await pool.query(`INSERT INTO private.strata_owner_arm_attempt
      (request_id,owner_user_id,execution_account_id,control_epoch,release_commit_sha,state,expires_at)
      VALUES($1::uuid,$2::uuid,$3,0,$4,'PREPARING',clock_timestamp()+interval '10 minutes')`,
      [requestId,scope.owner,scope.account,sha]);
    const fence={ownerId:scope.owner,accountId:scope.account,requestId,epoch:'0',sha,phase:'PREPARING' as const};
    const next={ownerId:scope.owner,accountId:scope.account,releaseSha:sha,policyHash:scope.policyHash,
      botId:STRIKE_WARREN_BOT,botRevision:2};
    const accountBefore=(await pool.query(`SELECT cash_micros::text,reserved_micros::text,
      policy_id,kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1`,[scope.account])).rows[0];
    await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(next,pool));
    assert.equal(await readRuntimeBotChoice(pool,scope.owner,scope.account,scope.policyHash,sha),STRIKE_WARREN_BOT);
    const saved=(await pool.query(`SELECT bot_id,bot_fingerprint,policy_hash,release_sha,revision
      FROM private.strata_owner_bot_selection WHERE execution_account_id=$1`,[scope.account])).rows[0];
    assert.equal(saved.bot_id,STRIKE_WARREN_BOT);
    assert.equal(saved.bot_fingerprint,STRIKE_WARREN_BOT_HASH);
    assert.equal(saved.policy_hash,scope.policyHash);
    assert.equal(saved.release_sha,sha);
    assert.equal(Number(saved.revision),2);
    assert.deepEqual((await pool.query(`SELECT cash_micros::text,reserved_micros::text,
      policy_id,kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1`,[scope.account])).rows[0],
      accountBefore,'no funds, stake, or worker state may change');
    await withOwnerArmFence(fence,()=>renewWarrenReleaseOnArm(next,pool));
    assert.equal((await pool.query('SELECT count(*)::int n FROM private.strata_owner_bot_selection_history WHERE execution_account_id=$1',[scope.account])).rows[0].n,1);
    continue;
   }
   const body={botId:CHAMPION_BOT,expectedRevision:1,expectedPolicyHash:scope.policyHash,
    expectedSha:sha,requestId:randomUUID(),confirmation:BOT_SELECT_CONFIRM};
   const saved=await selectOwnedBot(scope.owner,body,pool);
   assert.equal(saved.ok,true,JSON.stringify(saved));
   const replay=await selectOwnedBot(scope.owner,body,pool);assert.equal(replay.ok,true);
   const verified=await readOwnerBotCatalog(scope.owner,pool);
   assert.equal(verified.ok,true);if(!verified.ok)throw Error('renewal_readback_unverified');
   assert.equal(verified.currentPolicyVerified,true);assert.equal(verified.selectionRevision,2);
   assert.equal(verified.requiresReauthorization,false);assert.equal(verified.savedPolicyReauthorization,false);
   assert.equal(await readRuntimeBotChoice(pool,scope.owner,scope.account,scope.policyHash,sha),CHAMPION_BOT);
   const unchanged=(await pool.query(`SELECT cash_micros::text cash,reserved_micros::text reserved,kill_switch,execution_enabled,
    policy_id FROM public.v13_production_account WHERE id=$1`,[scope.account])).rows[0];
   assert.deepEqual(unchanged,{cash:'26285100',reserved:'0',kill_switch:true,execution_enabled:false,policy_id:scope.policyId});
   assert.equal((await pool.query('SELECT count(*)::int n FROM private.strata_owner_bot_selection_history WHERE execution_account_id=$1',[scope.account])).rows[0].n,1);
   assert.equal((await pool.query('SELECT count(*)::int n FROM public.v13_production_intent WHERE account_id=$1',[scope.account])).rows[0].n,0);
   assert.equal((await pool.query('SELECT count(*)::int n FROM private.kalshi_owner_topups WHERE execution_account_id=$1',[scope.account])).rows[0].n,0);
   assert.equal(row.policy.max_entry_stake_cents,200);
  }
 }finally{if(before===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=before;}
});
