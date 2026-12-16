import assert from 'node:assert/strict';
import test from 'node:test';
import {Pool} from 'pg';
import {pool} from '@workspace/db';
import {V13_ENTRY_POLICY_VERSION} from '@workspace/v13-strategy';
import {readDirectRun,requireDirectRunForStart} from '../lib/strata/directControlledRun';
import {CLASS_IOC_V2,CLASS_HASH,CLASS_SET,matchesClassPolicy,type ClassExecutionCeiling} from '../lib/v13ClassIocTerms';
import {controlledRunRules,policyDigest,retainedDiagnostic,sha256} from '../lib/strata/directRoundingReviewEvidence';

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.equal(process.env.NODE_ENV,'test');assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
assert.equal(process.env.DATABASE_URL,url);assert.match(url??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
assert.equal(retainedDiagnostic.deploymentId,'10000000-0000-4000-8000-000000000001');
const owner='11111111-1111-4111-8111-111111111111',foreign='22222222-2222-4222-8222-222222222222';
const provider='12345678-1111-4111-8123-123456789abc',connection='33333333-3333-4333-8333-333333333333';
const account='strata-account-'+sha256('strata:v13:'+provider+':1:2').slice(0,24);
const original='44444444-4444-4444-8444-444444444444',current='55555555-5555-4555-8555-555555555555';
const executionId='66666666-6666-4666-8666-666666666666',verificationId='77777777-7777-4777-8777-777777777777';
const vault='88888888-8888-4888-8888-888888888888';
const oldSha='a'.repeat(40),newSha='b'.repeat(40),hash='c'.repeat(64),fee='d'.repeat(64),decision='e'.repeat(64);
const policy='class-v2-'+oldSha+'-'+hash,execution=sha256('test execution'),verification=sha256('test verification');
const scope={ownerId:owner,accountId:account,releaseSha:newSha};

async function install(){
 // Destructive setup is confined to the validated disposable cluster above.
 await pool.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS private CASCADE; CREATE SCHEMA private;
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,owner_control_epoch bigint,
  commissioned boolean,subaccount int,exchange_index int,execution_enabled boolean,kill_switch boolean,blocked_reason text,
  key_fingerprint text,fee_artifact_digest text,policy_id text,kalshi_connection_id uuid,owner_held_policy jsonb);
 CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text,policy_hash text,state text,
  capital_limit_cents int,max_entry_stake_cents int,max_entry_all_in_cents int,max_quote_age_ms int,
  entry_limit_source text,supersedes_policy_id text,approved_at timestamptz,fee_policy_version text,fee_formula_version text);
 CREATE TABLE public.strata_configured_stake(execution_account_id text,configured_stake_cents int);
 CREATE TABLE private.strata_owner_arm_attempt(request_id uuid PRIMARY KEY,execution_account_id text,owner_user_id uuid,
  control_epoch bigint,release_commit_sha text,final_policy_hash text,final_fee_digest text,final_key_fingerprint text,
  final_stake_cents int,state text,created_at timestamptz,expires_at timestamptz);
 CREATE TABLE private.strata_direct_rounding_authority(account_id text,owner_user_id uuid,scope_generation bigint,
  review_record_digest text,run_binding jsonb,execution_fingerprint text,verification_fingerprint text,
  issued_at timestamptz,expires_at timestamptz,state text,revoked_at timestamptz,review_provenance text,
  reviewed_by_user_id uuid,documentation_policy_digest text);
 CREATE TABLE private.kalshi_connection_credentials(id uuid PRIMARY KEY,owner_user_id uuid,financial_account_id uuid,
  provider_connection_id uuid,role text,key_fingerprint text,revoked_at timestamptz,verified_at timestamptz,
  verification_reason text,vault_secret_id uuid);
 CREATE TABLE private.strata_class_review_v2(account_id text,owner_id uuid,release_sha text,policy_id text,
  policy_hash text,predecessor text,evidence jsonb,decision text,confirmed_at timestamptz);
 CREATE TABLE private.strata_class_revocation_v2(policy_id text);
 CREATE VIEW private.strata_current_class_v2 AS SELECT c.policy_id,c.decision FROM private.strata_class_review_v2 c
  WHERE NOT EXISTS(SELECT 1 FROM private.strata_class_revocation_v2 r WHERE r.policy_id=c.policy_id);
 CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text,kind text,digest text,payload jsonb);
 CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,owner_user_id uuid,state text,
  arm_requested boolean,account_kill boolean,heartbeat_at timestamptz,credential_fingerprint text,provider_connection_id uuid,
  financial_account_id uuid,vault_secret_id uuid,fencing_token bigint,holder_id text);
 CREATE ROLE saved_policy_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
 GRANT USAGE ON SCHEMA public,private TO saved_policy_runtime;
 GRANT SELECT ON ALL TABLES IN SCHEMA public,private TO saved_policy_runtime;
 GRANT UPDATE(id) ON private.kalshi_connection_credentials TO saved_policy_runtime;
 GRANT UPDATE(request_id) ON private.strata_owner_arm_attempt TO saved_policy_runtime;`);
 const now=Date.now(),verifiedAt=new Date(now-60000),approved=new Date(now-40000),created=new Date(now-30000),issued=new Date(now-20000);
 await pool.query(`INSERT INTO public.v13_production_account VALUES($1,$2,2,true,1,2,true,false,NULL,$3,$4,$5,$6,$7)`,
  [account,owner,execution,fee,policy,connection,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:policy,policyHash:hash}]);
 await pool.query(`INSERT INTO public.v13_live_money_policy VALUES($1,$2,$3,'APPROVED',4500,1500,1500,5000,$4,'original-policy',$5,'fixture-fee','standard-quadratic-0.07-v1')`,[policy,account,hash,CLASS_IOC_V2,approved]);
 await pool.query('INSERT INTO public.strata_configured_stake VALUES($1,1500)',[account]);
 for(const [id,role,fingerprint] of [[executionId,'restricted_execution',execution],[verificationId,'verification',verification]])
  await pool.query(`INSERT INTO private.kalshi_connection_credentials VALUES($1,$2,$3,$4,$5,$6,NULL,$7,'credential_verified',$8)`,[id,owner,connection,provider,role,fingerprint,verifiedAt,vault]);
 const at=(await pool.query('SELECT extract(epoch FROM verified_at)::text AS at FROM private.kalshi_connection_credentials LIMIT 1')).rows[0].at;
 const run={kind:'DIRECT_OWNER_RUN_V2',requestId:original,epoch:'1',releaseSha:oldSha,rules:controlledRunRules,
  policyHash:hash,feeDigest:fee,stakeCents:'1500',provider,connection,policyId:policy,
  executionId,verificationId,executionAt:at,verificationAt:at};
 await pool.query(`INSERT INTO private.strata_direct_rounding_authority VALUES($1,$2,1,$3,$4,$5,$6,$7,'infinity','APPROVED',NULL,'OWNER_APPROVED',$2,$8)`,[account,owner,decision,run,execution,verification,issued,policyDigest]);
 for(const [id,epoch,sha,state,date] of [[original,1,oldSha,'CANCELLED',created],[current,2,newSha,'STARTING',new Date(now-2000)]])
  await pool.query(`INSERT INTO private.strata_owner_arm_attempt VALUES($1,$2,$3,$4,$5,$6,$7,$8,1500,$9,$10,clock_timestamp()+interval '3 minutes')`,[id,account,owner,epoch,sha,hash,fee,execution,state,date]);
 const evidence={rules:controlledRunRules,documentation:policyDigest,feeDigest:fee,feeVersion:'fixture-fee',formula:'standard-quadratic-0.07-v1',version:CLASS_IOC_V2,
  execution,verification,executionId,verificationId,executionAt:at,verificationAt:at,provider,connection};
 await pool.query(`INSERT INTO private.strata_class_review_v2 VALUES($1,$2,$3,$4,$5,'original-policy',$6,$7,$8)`,[account,owner,oldSha,policy,hash,evidence,decision,approved]);
 await claim(original,'1',oldSha,'old-holder');
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'released',false,false,clock_timestamp(),$3,$4,$5,$6,2,'current-holder')`,[account,owner,execution,provider,connection,vault]);
}
async function claim(request:string,epoch:string,release:string,holder:string){
 const payload={request,owner,epoch,release,decision,firstFence:'2',holder:sha256(holder)};
 await pool.query(`INSERT INTO public.v13_production_observation VALUES($1,$2,'DIRECT_OWNER_RUN_CLAIM_V2',encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex'),$3)`,['direct-run-claim:'+request,account,payload]);
}

test('unchanged saved class terms survive a new release only with a fresh current owner start',async t=>{
 let runtime:Pool|undefined;const before={...process.env};
 try{
  await install();const dsn=new URL(url!);dsn.username='saved_policy_runtime';runtime=new Pool({connectionString:dsn.href,max:2});
  Object.assign(process.env,{NODE_ENV:'production',RAILWAY_GIT_COMMIT_SHA:newSha,
   STRATA_DIRECT_OWNER_RUN_SHA:newSha,STRATA_DIRECT_PRECISION_ENABLED:'true',STRATA_DIRECT_PRECISION_RELEASE_SHA:newSha,
   STRATA_NATIVE_ZERO_RECROSS_ENABLED:'true',STRATA_NATIVE_ZERO_RECROSS_SHA:newSha,
   STRATA_DIRECT_CHAMPION_IOC_V2_SHA:newSha,STRATA_DIRECT_FIRST_READ_BATCH_SHA:newSha,
   STRATA_LIVE_BRTI_ENABLED:'true',STRATA_LIVE_BRTI_SHA:newSha,STRATA_CF_BRTI_SHADOW_ENABLED:'true',STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:'true'});
  const read=(selection=true,changed=scope)=>readDirectRun(runtime!,changed,selection);
  const originalRecords=async()=>(await pool.query(`SELECT (SELECT to_jsonb(g) FROM private.strata_direct_rounding_authority g) AS grant,
   (SELECT to_jsonb(p) FROM public.v13_live_money_policy p) AS policy,
   (SELECT to_jsonb(c) FROM private.strata_class_review_v2 c) AS review`)).rows;
  const originalRecordsBefore=await originalRecords();
  await t.test('read-only restricted runtime uses the original decision with the new authenticated run identity',async()=>{
   const result=await read();assert.ok(result&&result.authorityExpiresAtMs===null);
   assert.equal(result.runId,current);assert.equal(result.controlEpoch,'2');assert.equal(result.releaseSha,newSha);
   assert.equal(result.ownerDecisionDigest,decision);assert.equal(result.scopeGeneration,1);
   await requireDirectRunForStart(runtime!,scope,current,'2');
   assert.deepEqual(await originalRecords(),originalRecordsBefore,'no new consent or policy is manufactured');
   assert.equal(await read(false),null,'STARTING is not live-order authority');
   await assert.rejects(runtime!.query('UPDATE private.strata_direct_rounding_authority SET state=state'),{code:'42501'});
  });
  await t.test('saved class ceilings retain their original policy ID across deployment, never change monetary terms',()=>{
   const terms={version:CLASS_IOC_V2,signal:'SCOUT',observedOffer:.51,executionCeilingMicros:520000,
    scoutMicros:520000,confirmMicros:530000,parameterSetId:CLASS_SET,parameterHash:CLASS_HASH,
    ownerId:owner,accountId:account,policyId:policy,policyHash:hash,releaseSha:newSha,
    runId:current,controlEpoch:'2',generation:1,rulesDigest:controlledRunRules,ownerDecisionDigest:decision,cashModel:'fixture'} as ClassExecutionCeiling;
   const saved={id:policy,state:'APPROVED',version:2,supersedesPolicyId:'original-policy',
    entryLimitSource:CLASS_IOC_V2,entryPolicyVersion:V13_ENTRY_POLICY_VERSION,strategyVersion:'V1.3',
    strategyParameterSetId:CLASS_SET,strategyParameterHash:CLASS_HASH,entryTimeInForce:'IOC',requireFullDepth:true,
    createdBy:owner,approvedBy:owner,championSelectedBy:owner,policyHash:hash,
    capitalLimitCents:4500,maxEntryStakeCents:1500,maxEntryAllInCents:1500,maxOpenPositions:1,
    maxQuoteAgeMs:5000,maxFeeEvidenceAgeMs:5000} as Parameters<typeof matchesClassPolicy>[1];
   assert.ok(matchesClassPolicy(terms,saved));
   for(const change of [{policyHash:'changed'},{approvedBy:foreign},{maxEntryStakeCents:1600},
    {capitalLimitCents:5000},{maxOpenPositions:2},{maxQuoteAgeMs:5001},{entryLimitSource:'SIGNAL_REFERENCE_OFFER'}])
    assert.equal(matchesClassPolicy(terms,{...saved,...change}),false);
   assert.equal(matchesClassPolicy({...terms,executionCeilingMicros:530000},saved),false);
  });
  await t.test('wrong owner, account, release and request cannot borrow saved permission',async()=>{
   assert.equal(await read(true,{...scope,ownerId:foreign}),null);
   assert.equal(await read(true,{...scope,accountId:'strata-account-'+'0'.repeat(24)}),null);
   assert.equal(await read(true,{...scope,releaseSha:oldSha}),null);
   await assert.rejects(requireDirectRunForStart(runtime!,scope,original,'1'));
  });
  const negatives:[string,string,string][]=[
   ['STOP','UPDATE public.v13_production_account SET owner_control_epoch=3','UPDATE public.v13_production_account SET owner_control_epoch=2'],
   ['KILL','UPDATE public.v13_production_account SET kill_switch=true','UPDATE public.v13_production_account SET kill_switch=false'],
   ['account hold',"UPDATE public.v13_production_account SET blocked_reason='cash_mismatch'",'UPDATE public.v13_production_account SET blocked_reason=NULL'],
   ['disabled execution','UPDATE public.v13_production_account SET execution_enabled=false','UPDATE public.v13_production_account SET execution_enabled=true'],
   ['changed stake','UPDATE public.strata_configured_stake SET configured_stake_cents=1600','UPDATE public.strata_configured_stake SET configured_stake_cents=1500'],
   ['changed fee',"UPDATE public.v13_production_account SET fee_artifact_digest='changed'",`UPDATE public.v13_production_account SET fee_artifact_digest='${fee}'`],
   ['changed policy',"UPDATE public.v13_live_money_policy SET policy_hash='changed'",`UPDATE public.v13_live_money_policy SET policy_hash='${hash}'`],
   ['revoked class policy',`INSERT INTO private.strata_class_revocation_v2 VALUES('${policy}')`,'DELETE FROM private.strata_class_revocation_v2'],
   ['revoked rounding authority',"UPDATE private.strata_direct_rounding_authority SET revoked_at=clock_timestamp()",'UPDATE private.strata_direct_rounding_authority SET revoked_at=NULL'],
   ['rotated credential',"UPDATE private.kalshi_connection_credentials SET verified_at=verified_at+interval '1 second'","UPDATE private.kalshi_connection_credentials SET verified_at=verified_at-interval '1 second'"],
   ['retired credential',"UPDATE private.kalshi_connection_credentials SET revoked_at=clock_timestamp()",'UPDATE private.kalshi_connection_credentials SET revoked_at=NULL'],
   ['missing original start claim',"UPDATE public.v13_production_observation SET kind='OTHER'","UPDATE public.v13_production_observation SET kind='DIRECT_OWNER_RUN_CLAIM_V2'"],
   ['tampered original claim',"UPDATE public.v13_production_observation SET digest='changed'","UPDATE public.v13_production_observation SET digest=encode(sha256(convert_to(payload::text,'UTF8')),'hex')"],
   ['no current owner start',`UPDATE private.strata_owner_arm_attempt SET state='READY' WHERE request_id='${current}'`,`UPDATE private.strata_owner_arm_attempt SET state='STARTING' WHERE request_id='${current}'`],
  ];
  for(const [name,change,restore] of negatives)await t.test(name+' remains denied',async()=>{
   await pool.query(change);try{assert.equal(await read(),null);}finally{await pool.query(restore);}assert.ok(await read());
  });
  await t.test('live reads need the new immutable claim and a current fenced lease; repeated reads never write',async()=>{
   await pool.query("UPDATE private.strata_owner_arm_attempt SET state='STARTED' WHERE request_id=$1",[current]);
   assert.equal(await read(false),null);await claim(current,'2',newSha,'current-holder');
   assert.equal(await read(false),null);
   await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true,heartbeat_at=clock_timestamp()");
   assert.ok(await read(false));assert.ok(await read(false));
   await pool.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '20 seconds'");
   assert.equal(await read(false),null);
   assert.deepEqual(await originalRecords(),originalRecordsBefore);
  });
 }finally{if(runtime)await runtime.end();await pool.end();for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];Object.assign(process.env,before);}
});
