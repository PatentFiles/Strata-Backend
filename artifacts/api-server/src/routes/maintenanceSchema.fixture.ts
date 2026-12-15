import type {TestContext} from "node:test";
import {readFileSync} from 'node:fs';
import {API_SOURCE_FORMULA_VERSION,API_SOURCE_POLICY_VERSION} from '../lib/strata/apiFeeSourceStage';
import {dedicatedSignerFingerprint} from '../lib/strata/commissioning';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {installFullRecoverySchema} from '../lib/strata/ownerUnknownRecoverySchema.fixture';
import {installCombinedPlatformShape} from '../lib/strata/restrictedCombinedRuntime.fixture';

export async function maintenanceSchema(t:TestContext,count=3){
 const url=process.env.DATABASE_URL!;
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 assert.equal(process.env.STRATA_RESTRICTED_RUNTIME_AUTH,'true');
 assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(url,process.env.V13_DISPOSABLE_DATABASE_URL);
 const setup=new Pool({connectionString:url,max:1});
 t.after(async()=>{await setup.end();});
 const sql=(name:string)=>readFileSync("../../docs/qualification/"+name+".sql","utf8");
  const admin=await setup.connect();try{await installFullRecoverySchema(admin);}finally{admin.release();}
  await setup.query("CREATE TABLE vault.decrypted_secrets(id uuid PRIMARY KEY REFERENCES vault.secrets(id),decrypted_secret text NOT NULL)");
  await installCombinedPlatformShape(setup);
  {
   // Disposable Supabase-managed objects only. The runtime grants and RLS
   // come unchanged from the real production migration immediately after.
   await setup.query('ALTER TABLE auth.users ADD COLUMN banned_until timestamptz');
   for(const file of ['lib/db/owner-self-release/001_explicit_owner_authority.sql','lib/db/owner-self-release/002_owner_standing_fee_v1.sql',
    'docs/durable-fee/schema.sql','lib/db/owner-self-release/005_durable_fee_release_authorization.sql',
    'lib/db/owner-self-release/006_capital_credit_repair.sql','lib/db/owner-self-release/007_platform_uploaded_fee_schedule.sql',
    'lib/db/owner-self-release/008_terminal_lease_fee_renewal.sql','docs/member-read-budget/schema.sql'])
    await setup.query(readFileSync('../../'+file,'utf8'));
   await setup.query(`CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
    CREATE FUNCTION public.register_kalshi_credential(uuid,uuid,text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'registration_outside_successor_fixture'; END $$;
    CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'credential_creation_outside_successor_fixture'; END $$;`);
   if(process.env.STRATA_SCHEDULER_DISPOSABLE_ONLY==="true")
    await setup.query(readFileSync('../../lib/db/drizzle/0027_strata_balance_quota_auto_maintenance.sql','utf8')
     .split('CREATE TABLE IF NOT EXISTS private.strata_auto_withdrawal_maintenance')[0]!);
   await setup.query(readFileSync('../../supabase/migrations/20261125183143_audit_runtime_least_privilege.sql','utf8'));
  }
  for(const migration of ['20261125205247_owner_arm_preparation','20261126004500_economic_settlement_receipt','20261126113609_economic_exit_obligation_discharge'])
   await setup.query(readFileSync('../../supabase/migrations/'+migration+'.sql','utf8'));

 for(const name of ['009_owner_bot_selection','010_owner_bot_api_rls'])
    await setup.query(readFileSync('../../lib/db/owner-self-release/'+name+'.sql','utf8'));
 await setup.query(readFileSync('../../lib/db/drizzle/0052_owner_hold_to_settlement.sql','utf8'));
 await setup.query(sql("direct-rounding-authority"));
 await setup.query(sql("direct-rounding-review-audit"));
 await setup.query(`CREATE ROLE strata_direct_review_service NOLOGIN NOINHERIT;
   CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
   CREATE ROLE maintenance_fixture LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEROLE;
   GRANT strata_api_runtime TO maintenance_fixture;`);
 await setup.query(sql("direct-rounding-custody"));
 // Use the same disposable issuer role skeleton as directNativeCombined.fixture.
 // No login credentials, actual binding or funding decisions are created.
 const install=sql("direct-review-install");
 await setup.query("GRANT USAGE ON SCHEMA private TO strata_direct_review_writer,strata_direct_review_service; DO $worker$ DECLARE relation text; BEGIN "+
   install.slice(install.indexOf("IF NOT has_schema_privilege('strata_direct_review_writer'"),install.indexOf("COMMENT ON FUNCTION"))+" END $worker$;");
 await setup.query(sql("direct-review-controlled-run"));
 await setup.query(sql("owner-maintenance"));
 const worker=new Pool({connectionString:url.replace('v13_test@','maintenance_fixture@')});
 t.after(async()=>{await worker.end();});
 const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048,privateKeyEncoding:{type:"pkcs8",format:"pem"},publicKeyEncoding:{type:"spki",format:"pem"}});
 const owners=Array.from({length:count},()=>randomUUID());
 for(const [i,owner] of owners.entries()){
  const account="fixture-"+i,financial=randomUUID(),provider=randomUUID(),secret=randomUUID(),hash='a'.repeat(64);
  const keyId="disposable-"+i,fingerprint=dedicatedSignerFingerprint(keyId,privateKey);
  await setup.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())",[owner,"fixture"+i+"@example.invalid"]);
  await setup.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES ($1,$2,'kalshi')",[financial,owner]);
  await setup.query("INSERT INTO vault.secrets(id) VALUES ($1)",[secret]);
  await setup.query("INSERT INTO private.provider_connections(id,financial_account_id,vault_secret_id) VALUES ($1,$2,$3)",[provider,financial,secret]);
  const vault=randomUUID();
  for(const role of ["restricted_execution","provisioning","account_setup_execution","verification"]){
   const dedicated=role==="restricted_execution",slot=dedicated?vault:randomUUID();
   await setup.query("INSERT INTO vault.secrets(id) VALUES ($1)",[slot]);
   if(dedicated)await setup.query("INSERT INTO vault.decrypted_secrets(id,decrypted_secret) VALUES ($1,$2)",
     [slot,JSON.stringify({api_key_id:keyId,private_key:privateKey})]);
   await setup.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,
     provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason)
     VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,now(),'credential_verified')`,
     [owner,financial,provider,role,slot,dedicated?fingerprint:createHash("sha256").update(owner+role).digest("hex")]);
  }
  await setup.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,
    exchange_index,key_fingerprint,cash_micros,reserved_micros,initial_cash_micros,revision,blocked_reason)
    VALUES($1,$2,$3,1,2,$4,45000000,0,45000000,0,NULL)`,[account,owner,financial,fingerprint]);
  await setup.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by,
   champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
   capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
   max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,
   approved_by,approved_at,policy_hash)
   VALUES($1,1,'APPROVED',$1,$2,'offline-review',$3,$2,now(),4500,1500,1500,500,500,
    5000,15000,$4,$5,$6,$2,now(),$3)`,[account,owner,hash,API_SOURCE_POLICY_VERSION,
    "strata-api-reviewed://kxbtc15m/"+randomUUID(),API_SOURCE_FORMULA_VERSION]);
  await setup.query(`UPDATE public.v13_production_account SET policy_id=$1,commissioning_digest=$2,
   minimum_exit_micros=400000,fee_artifact_digest=$2,reconciled_at=clock_timestamp(),commissioned=true,
   cash_precision_verified=true,kill_switch=true,execution_enabled=false WHERE id=$1`,[account,hash]);
  await setup.query("UPDATE public.v13_production_account SET owner_held_policy=$2 WHERE id=$1",
    [account,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:account,policyHash:hash}]);
  await setup.query("UPDATE public.v13_production_account SET kill_switch=false,execution_enabled=true WHERE id=$1",[account]);
  await setup.query("INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at) VALUES ($1,$1,1500,1,now())",[account]);
  await setup.query(`INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,
    provider_connection_id,vault_secret_id,holder_id,fencing_token,state,credential_fingerprint,arm_requested,account_kill,heartbeat_at,released_at)
    VALUES($1,$2,$3,$4,$5,'offline-worker',7,'released',$6,false,false,now(),now())`,[account,owner,financial,provider,vault,fingerprint]);
 }

 return {setup,worker,owners,sql,url,publicKey};
}
