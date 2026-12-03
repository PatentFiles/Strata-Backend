import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {openCredentialFixture} from './credentialFixtureDb.testHelper';
import {verifyDurableStakeSource,recordDurableStakeSource} from './ownerDurableStakePolicy';
import {HISTORICAL_BASELINE_ID,HISTORICAL_BASELINE_SHA256,HISTORICAL_SOURCE_KIND,
 HISTORICAL_MODEL_CONFIRM,HISTORICAL_FEE_VERSION} from './historicalOwnerFeeBaseline';

const ROOT=resolve(process.cwd(),'../..');
const migration=readFileSync(resolve(ROOT,'lib/db/owner-self-release/003_durable_owner_fee_v1.sql'),'utf8');
const pdf=readFileSync(resolve(ROOT,'attached_assets/0_kalshi-fee-schedule_1790474920034.pdf'));
const section=(start:string,end:string)=>{
 const a=migration.indexOf(start),b=migration.indexOf(end,a+start.length);
 assert.ok(a>=0&&b>a);
 return migration.slice(a,b);
};
async function fixture(t:TestContext){
 const db=await openCredentialFixture();
 if(!db?.nativePool){
  if(db)await db.close();
  assert.notEqual(process.env.STRATA_CREDENTIAL_NATIVE_TESTS,'1');
  t.skip('native disposable PostgreSQL fixture required');
  return null;
 }
 t.after(()=>db.close());
 await db.exec('CREATE SCHEMA auth; CREATE SCHEMA private;');
 await db.exec('CREATE TABLE auth.users(id uuid PRIMARY KEY);');
 await db.exec('CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL);');
 await db.exec('CREATE TABLE private.strata_railway_official_fee_capture_v5(capture_id bigint PRIMARY KEY,execution_account_id text,content_sha256 text);');
 await db.exec(section('CREATE TABLE private.strata_durable_historical_baseline(', 'ALTER TABLE private.strata_durable_historical_baseline ENABLE ROW LEVEL SECURITY;'));
 await db.exec(section('CREATE TABLE private.strata_durable_owner_fee_model(', 'CREATE FUNCTION private.durable_fee_model_guard()'));
 await db.exec(section('CREATE FUNCTION private.durable_fee_model_guard()', 'CREATE TABLE private.strata_durable_owner_fee_state('));
 await db.exec(section('CREATE TABLE private.strata_durable_owner_fee_state(', 'CREATE FUNCTION private.durable_fee_state_guard()'));
 await db.exec(section('CREATE FUNCTION private.durable_fee_state_guard()', 'ALTER TABLE private.strata_durable_owner_fee_model ENABLE ROW LEVEL SECURITY;'));
 await db.exec(section('CREATE FUNCTION private.durable_enrollment_deadline()', 'CREATE TABLE private.strata_durable_fee_revocation('));
 return db;
}
const OWNER='11111111-1111-4111-8111-111111111111';
const ACCOUNT='native-stake-test',OLD_HASH='a'.repeat(64),NEW_HASH='b'.repeat(64),SHA='c'.repeat(40);
test('PG16/17 actual immutable fee DDL preserves old model while commissioning new scoped risk model',async t=>{
 const db=await fixture(t);if(!db)return;
 const oldId=randomUUID();
 await db.query('INSERT INTO auth.users(id) VALUES($1)',[OWNER]);
 await db.query('INSERT INTO public.v13_production_account(id,owner_user_id) VALUES($1,$2)',[ACCOUNT,OWNER]);
 await db.query('INSERT INTO private.strata_durable_historical_baseline (baseline_id,source_kind,content_sha256,original_bytes,effective_date,formula_version) VALUES($1,$2,$3,$4,$5,$6)',
  [HISTORICAL_BASELINE_ID,HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_SHA256,pdf,'2026-07-07','standard-quadratic-0.07-v1']);
 await db.query('INSERT INTO private.strata_durable_owner_fee_model (model_id,owner_user_id,execution_account_id,release_commit_sha,approved_policy_hash,official_source_digest,source_kind,historical_baseline_id,policy_version,formula_version,effective_date,confirmation,genuine_source_verified) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,false)',
  [oldId,OWNER,ACCOUNT,SHA,OLD_HASH,HISTORICAL_BASELINE_SHA256,HISTORICAL_SOURCE_KIND,HISTORICAL_BASELINE_ID,HISTORICAL_FEE_VERSION,'standard-quadratic-0.07-v1','2026-07-07',HISTORICAL_MODEL_CONFIRM]);
 await db.query('INSERT INTO private.strata_durable_owner_fee_state(model_id) VALUES($1)',[oldId]);
 const pool=db.nativePool as unknown as {connect():Promise<{query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[]}>;release():void}>};
 const tx=await pool.connect();let committed=false;
 try{
  await tx.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  const reviewed=await verifyDurableStakeSource(tx,{
   ownerId:OWNER,accountId:ACCOUNT,feeSourceUrl:'strata-durable-owner-fee://'+oldId,
   policyHash:OLD_HASH,feeVersion:HISTORICAL_FEE_VERSION,
   feeFormulaVersion:'standard-quadratic-0.07-v1',accountFeeDigest:HISTORICAL_BASELINE_SHA256});
  assert.equal(reviewed.ok,true,JSON.stringify(reviewed));
  if(!reviewed.ok)return;
  assert.deepEqual(await recordDurableStakeSource(tx,OWNER,ACCOUNT,reviewed.model,NEW_HASH),{ok:true});
  await tx.query('COMMIT');committed=true;
  const models=await db.query('SELECT model_id,approved_policy_hash,release_commit_sha FROM private.strata_durable_owner_fee_model ORDER BY approved_policy_hash');
  assert.equal(models.rows.length,2);
  assert.equal(models.rows[0]?.approved_policy_hash,OLD_HASH);
  assert.equal(models.rows[1]?.approved_policy_hash,NEW_HASH);
  assert.equal(models.rows[1]?.release_commit_sha,SHA);
  assert.notEqual(models.rows[0]?.model_id,models.rows[1]?.model_id);
  const states=await db.query('SELECT entry_revoked FROM private.strata_durable_owner_fee_state ORDER BY entry_revoked');
  assert.deepEqual(states.rows.map(x=>x.entry_revoked),[false,true]);
  await assert.rejects(db.query('DELETE FROM private.strata_durable_owner_fee_model WHERE model_id=$1',[oldId]));
 }finally{
  if(!committed)try{await tx.query('ROLLBACK')}catch{}
  tx.release();
 }
});
