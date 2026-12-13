import {API_SOURCE_POLICY_VERSION,API_SOURCE_FORMULA_VERSION} from "./apiFeeSourceStage";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {Pool} from "@workspace/db";
import {createDirectRoundingRegistry,DIRECT_ROUNDING_AUTHORITY_SQL} from "./directRoundingRegistry";
import {randomUUID} from "node:crypto";
import {directWorkerFeatures,selectDirectPrecisionSizing} from "./directPrecisionRollout";
import {readRuntimeBotChoice,CHAMPION_BOT,qualifiedWarrenRelease} from "../strategies/ownerBotCatalog";
import {nativeRecrossSelected} from "../v13-production/nativeTerminalZero";
import {policyDigest,retainedDiagnostic,sha256} from "./directRoundingReviewEvidence";

const registry="private.strata_direct_rounding_authority";
const gate="private.strata_direct_review_gate_v1(uuid,jsonb,uuid,text,text)";
const sql=(name:string)=>readFileSync("../../docs/qualification/"+name+".sql","utf8").replaceAll("\r\n","\n");

function disposable() {
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,"true");
  assert.equal(process.env.DATABASE_URL,process.env.V13_DISPOSABLE_DATABASE_URL);
  assert.match(process.env.DATABASE_URL??"",/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
}

// Establish denial and inspect role separation before the owner signs in.
export async function checkCombinedDatabase(setup:Pool,worker:Pool,owner:string,account:string) {
  disposable();
  assert.equal(retainedDiagnostic.deploymentId,"10000000-0000-4000-8000-000000000001");
  await setup.query(sql("direct-rounding-review-audit"));
  await setup.query(`CREATE ROLE strata_direct_review_service LOGIN NOINHERIT;
    CREATE ROLE strata_direct_review_writer NOLOGIN NOINHERIT;
    GRANT SELECT ON private.strata_direct_rounding_authority TO strata_api_runtime;
    CREATE POLICY fixture_registry_read ON private.strata_direct_rounding_authority
      FOR SELECT TO strata_api_runtime USING(true)`);
  await setup.query(sql("direct-rounding-custody").replace(/\{"deploymentId":"[^']+?\}/,JSON.stringify(retainedDiagnostic)));
  const install=sql("direct-review-install");
  await setup.query("GRANT USAGE ON SCHEMA private TO strata_direct_review_writer; DO $worker$ DECLARE relation text; BEGIN "+
    install.slice(install.indexOf("IF NOT has_schema_privilege('strata_direct_review_writer'"),install.indexOf("COMMENT ON FUNCTION"))+" END $worker$;");
  await setup.query(`GRANT USAGE ON SCHEMA private TO strata_direct_review_service;
    GRANT EXECUTE ON FUNCTION ${gate} TO strata_direct_review_service`);
  const inspect=async(pool:Pool)=>{
    const client=await pool.connect();
    try{
      await client.query("BEGIN READ ONLY");
      return (await client.query(sql("direct-native-worker-preflight")
        .replace("6afb18765c65cef4513072f5cbb929e607850b56d8f889c1e831c21429f75e33",retainedDiagnostic.receiptDigest))).rows[0];
    }finally{await client.query("ROLLBACK");client.release();}
  };
  assert.equal((await inspect(setup)).restricted_login,false);
  assert.deepEqual(await inspect(worker),{
    restricted_login:true,registry_read_only:true,issuer_pins:true,registration_guards:true,
  });
  const {rows:[role]}=await worker.query(`SELECT
    pg_has_role(session_user,'strata_direct_review_writer','MEMBER') OR
      pg_has_role(session_user,'strata_direct_review_service','MEMBER') AS elevated,
    has_function_privilege(session_user,$1::regprocedure,'EXECUTE') AS issue,
    has_table_privilege(session_user,$2,'SELECT') AS read_registry,
    EXISTS(SELECT 1 FROM unnest(ARRAY[$2,'private.strata_direct_rounding_review_audit',
      'private.strata_direct_review_custody_v1']) AS t(rel)
      WHERE has_any_column_privilege(session_user,rel,'INSERT,UPDATE')
        OR has_table_privilege(session_user,rel,'DELETE,TRIGGER,TRUNCATE')
        OR (rel<>$2 AND has_any_column_privilege(session_user,rel,'SELECT'))
        OR has_any_column_privilege('strata_direct_review_service',rel,'SELECT,INSERT,UPDATE')) AS excess`,
    [gate,registry]);
  assert.deepEqual(role,{elevated:false,issue:false,read_registry:true,excess:false});
  await assert.rejects(worker.query("SELECT private.strata_direct_review_gate_v1(NULL,NULL,NULL,NULL,NULL)"),{code:"42501"});
  const {rows:[guard]}=await setup.query(`SELECT p.proowner::regrole::text AS owner,p.prosecdef,
      encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS digest,
      (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname='direct_review_evidence_v1'
        AND conrelid='private.strata_direct_review_custody_v1'::regclass AND convalidated) AS pins
    FROM pg_proc p WHERE p.oid=$1::regprocedure`,[gate]);
  assert.equal(guard.owner,"strata_direct_review_writer");assert.equal(guard.prosecdef,true);
  assert.ok(readFileSync("src/direct-review/preflight.ts","utf8").includes("='"+guard.digest+"'"));
  for(const value of [...Object.values(retainedDiagnostic),policyDigest])assert.ok(guard.pins.includes(String(value)));
  assert.deepEqual((await worker.query(DIRECT_ROUNDING_AUTHORITY_SQL,[account,owner])).rows,[]);
  assert.equal(await createDirectRoundingRegistry(worker,owner)(account),null);
  return async()=>{
    const result=await setup.query(`SELECT (SELECT count(*) FROM private.strata_direct_rounding_authority)+
      (SELECT count(*) FROM private.strata_direct_rounding_review_audit)+
      (SELECT count(*) FROM private.strata_direct_review_custody_v1) AS n`);
    assert.equal(result.rows[0].n,"0");
  };
}

// A real, current registry row under a different owner must never select
// the retained-owner pair. All rows die with this isolated PG17 cluster.
export async function checkIndependentAccount(setup:Pool,worker:Pool,releaseSha:string) {
  disposable();
  const ownerId=randomUUID(),reviewer=randomUUID(),connection=randomUUID(),provider=randomUUID();
  const accountId="strata-account-"+sha256("strata:v13:"+provider+":1:2").slice(0,24);
  const execution=sha256(randomUUID()),verification=sha256(randomUUID());
  const scope={ownerId,accountId,releaseSha};
  await setup.query("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,'other@example.invalid',now()),($2,'reviewer@example.invalid',now())",[ownerId,reviewer]);
  await setup.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[connection,ownerId]);
  await setup.query("INSERT INTO private.provider_connections(id,financial_account_id) VALUES($1,$2)",[provider,connection]);
  for(const [role,fingerprint] of [["restricted_execution",execution],["verification",verification]]){
    const slot=randomUUID();
    await setup.query("INSERT INTO vault.secrets(id) VALUES($1)",[slot]);
    await setup.query(`INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,provider_connection_id,
      role,vault_secret_id,key_fingerprint,verified_at,verification_reason) VALUES($1,$2,$3,$4,$5,$6,$7,now(),'credential_verified')`,
      [randomUUID(),ownerId,connection,provider,role,slot,fingerprint]);
  }
  await setup.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,
    key_fingerprint,cash_micros,reserved_micros,initial_cash_micros,revision,blocked_reason)
    VALUES($1,$2,$3,1,2,$4,45000000,0,45000000,0,NULL)`,[accountId,ownerId,connection,execution]);
  const policyId=randomUUID(),policyHash=sha256("independent fixture "+policyId);
  await setup.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by,
    champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,
    capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,
    max_quote_age_ms,max_fee_evidence_age_ms,fee_policy_version,fee_source_url,fee_formula_version,approved_by,approved_at,policy_hash)
    VALUES($1,1,'APPROVED',$2,$3,'independent-control',$4,$3,now(),4500,1500,1500,4500,4500,
      5000,5000,$5,$6,$7,$3,now(),$4)`,[policyId,accountId,ownerId,policyHash,API_SOURCE_POLICY_VERSION,
        "strata-api-reviewed://kxbtc15m/"+randomUUID(),API_SOURCE_FORMULA_VERSION]);
  await setup.query(`UPDATE public.v13_production_account SET policy_id=$2,commissioning_digest=$3,
    minimum_exit_micros=400000,commissioned=true,cash_precision_verified=true WHERE id=$1`,[accountId,policyId,policyHash]);
  await setup.query(`INSERT INTO private.strata_direct_rounding_authority(account_id,owner_user_id,scope_generation,
    documentation_policy_digest,execution_fingerprint,verification_fingerprint,state,review_record_digest,
    reviewed_by_user_id,issued_at,expires_at) VALUES($1,$2,1,$3,$4,$5,'APPROVED',$6,$7,now()-interval '5 seconds',now()+interval '1 hour')`,
    [accountId,ownerId,policyDigest,execution,verification,sha256("disposable independent review "+accountId),reviewer]);
  const read=(user:string,id:string)=>createDirectRoundingRegistry(worker,user)(id);
  const other=await read(ownerId,accountId);
  assert.ok(other&&other.scopeGeneration===1&&other.executionCredentialFingerprint===execution);
  assert.equal((await worker.query(DIRECT_ROUNDING_AUTHORITY_SQL,[accountId,ownerId])).rows[0].independent_review,true);
  const bot=await readRuntimeBotChoice(worker,ownerId,accountId,policyHash,releaseSha);
  assert.equal(bot,CHAMPION_BOT);
  assert.equal(qualifiedWarrenRelease(releaseSha),false);
  const legacy={NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:releaseSha,STRATA_DIRECT_PRECISION_ENABLED:"true",
    STRATA_DIRECT_PRECISION_RELEASE_SHA:releaseSha};
  assert.equal(await selectDirectPrecisionSizing(scope,read,legacy),true);
  assert.ok(nativeRecrossSelected(releaseSha));
  const pick=(env:NodeJS.ProcessEnv)=>directWorkerFeatures(scope,bot===CHAMPION_BOT,nativeRecrossSelected(releaseSha)&&env.STRATA_NATIVE_ZERO_RECROSS_ENABLED==="true",
    s=>selectDirectPrecisionSizing(s,read,env),env);
  const baseline=await pick({NODE_ENV:"production",RAILWAY_GIT_COMMIT_SHA:releaseSha});
  const paired=await pick(process.env);
  assert.deepEqual(baseline,{combined:false,precision:false,recross:false});
  assert.deepEqual(paired,{...baseline,combined:true});
  assert.deepEqual(await read(ownerId,accountId),other);
  assert.equal((await setup.query("SELECT count(*) AS n FROM public.v13_production_intent WHERE account_id=$1",[accountId])).rows[0].n,"0");
  return {independentRegistryCurrent:true,otherOwnerUnchanged:true,warrenSelected:false};
}
