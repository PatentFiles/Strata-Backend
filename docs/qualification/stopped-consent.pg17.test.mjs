// Run with node stopped-consent.pg17.test.mjs /absolute/path/to/pg17/bin.
// This owns a disposable cluster with a private Unix socket. No HTTP, keys,
// deployment, live authorization, account settings or service database.
import {execFileSync} from 'node:child_process';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import assert from 'node:assert/strict';
import {planSql} from './stopped-signer-plan.mjs';

assert.equal(process.argv.length,3);
assert.ok(process.getuid()!==0 && isAbsolute(process.argv[2]));
const bin=realpathSync(process.argv[2]);
const pins={
 account:'strata-account-'+'a'.repeat(24),revision:'a'.repeat(40),source:'b'.repeat(64),
 deployment:'00000000-0000-4000-8000-000000000001',spki:'302a300506032b6570032100'+'a'.repeat(64),
 old:'00000000-0000-4000-8000-000000000002',previous:'c'.repeat(64),
 next:'00000000-0000-4000-8000-000000000003',
 expired:'2026-01-01T00:00:00.000Z',until:'2026-01-02T00:00:00.000Z',
 nonce:'00000000-0000-4000-8000-000000000004',plan:'0'.repeat(64),
 signature:'1'.repeat(128),claimant:'2'.repeat(64)
};
const [predicate,request,consume]=['preview','request','consume'].map(action=>{
 const sql=planSql({...pins,action});
 assert.ok(sql.includes('private.strata_maintenance_flat_v1'));
 if(action==='consume')assert.match(sql,/LOCK TABLE private\.stopped_prepare_v1,private\.stopped_prepare_ready_v1,[\s\S]*?SHARE ROW EXCLUSIVE MODE NOWAIT/);
 const match=[...sql.matchAll(/\/\* begin stopped consent \*\/([\s\S]*?)\/\* end stopped consent \*\//g)];
 assert.equal(match.length,1);
 return match[0][1];
});
assert.equal(request,predicate);
assert.equal(consume,predicate);
const setup=`
BEGIN;
CREATE SCHEMA private;
CREATE TABLE private.strata_direct_review_custody_v1 AS
 SELECT i, ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid id,
   'acct'::text account_id,'owner'::text owner_user_id,'financial'::text financial_account_id,
   'provider'::text provider_connection_id,'execution'::text execution_fingerprint,
   'verify'::text verification_fingerprint,
   jsonb_build_object('mode','OWNER_ONLY','issuerRevision',repeat(i::text,40),
     'issuerSourceDigest',repeat(i::text,64)) service_binding,
   to_timestamp(i*1000) configured_at,to_timestamp(i*1000+500) valid_until,
   CASE WHEN i<3 THEN to_timestamp((i+1)*1000) END revoked_at
 FROM generate_series(1,3) i;
CREATE TABLE private.stopped_signer_request_v1 AS
 SELECT d.i n,d.i nonce,('00000000-0000-4000-8000-'||lpad(d.i::text,12,'0'))::uuid deployment,d.i spki,d.i::text plan,d.i::text scope,repeat(d.i::text,40) revision,
  s.id old_id,d.id next_id,d.valid_until,d.account_id account,d.owner_user_id owner_id,
  d.i*1000000-1500 created_ms,d.i epoch,repeat('a',64) policy,3 stake_revision,500 stake_cents
 FROM private.strata_direct_review_custody_v1 d JOIN private.strata_direct_review_custody_v1 s ON d.i=s.i+1;
CREATE TABLE private.stopped_signer_boot_v1 AS SELECT deployment,revision,spki,
 to_timestamp(n*1000-5) created_at FROM private.stopped_signer_request_v1;
CREATE TABLE private.stopped_prepare_v1 AS SELECT deployment,revision,spki,plan,scope,
 account,owner_id,epoch,policy,stake_revision,stake_cents,created_ms-1000 created_ms
 FROM private.stopped_signer_request_v1;
CREATE TABLE private.stopped_prepare_ready_v1 AS SELECT deployment,plan,scope,created_ms+250 ready_ms
 FROM private.stopped_prepare_v1;
CREATE TABLE private.stopped_signer_observation_v1 AS SELECT nonce,created_ms+400 observed_ms,
 repeat('a',128) signature FROM private.stopped_signer_request_v1;
CREATE TABLE private.stopped_signer_claim_v1 AS SELECT nonce,created_ms+600 claimed_ms
 FROM private.stopped_signer_request_v1;
CREATE TABLE private.stopped_signer_consumed_v1 AS SELECT nonce,created_ms+850 decided_ms
 FROM private.stopped_signer_request_v1;
CREATE TABLE acct AS SELECT 'acct'::text id,'owner'::text owner_user_id,'execution'::text key_fingerprint,
 'fee'::text fee_artifact_digest,5 owner_control_epoch;
CREATE TABLE stake AS SELECT 500 configured_stake_cents,500 risk_capital_cents,
 'strata-cash-all-in-no-loss-v1'::text risk_preset_id,1 risk_preset_revision,3 revision;
CREATE TABLE public.v13_live_money_policy AS SELECT
 'old'::text id, 'acct'::text execution_account_id,'owner'::text approved_by,'owner'::text champion_selected_by,
 'REVOKED'::text state,1 version,to_timestamp(1001) approved_at,'DIRECT'::text entry_limit_source,
 'strata-durable-owner-fee://prev'::text fee_source_url,repeat('b',64) policy_hash,''::text supersedes_policy_id,
 500 max_entry_stake_cents,500 max_entry_all_in_cents,500 capital_limit_cents,
 500 max_daily_loss_cents,500 max_total_loss_cents,
 'v13-champion-2-c52-confirm53'::text strategy_parameter_set_id,
 '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161'::text strategy_parameter_hash,
 'V1.3'::text strategy_version,'v13-first-qualifying-cross-v2'::text entry_policy_version,
 'IOC'::text entry_time_in_force,1 max_open_positions,true require_full_depth,
 2000 max_quote_age_ms,2000 max_fee_evidence_age_ms,
 'owner_attested_historical_terms_v1'::text fee_policy_version,'formula'::text fee_formula_version;
CREATE TABLE private.strata_class_review_v2 AS SELECT
 'owner'::text owner_id,'acct'::text account_id,'old'::text policy_id,repeat('b',64) policy_hash,
 to_timestamp(1001) confirmed_at,repeat('1',40) release_sha,'{}'::jsonb evidence,
 encode(sha256(convert_to('{}','UTF8')),'hex') decision,''::text predecessor,''::text previous_hash;
UPDATE private.strata_class_review_v2 SET policy_id='class-v2-'||release_sha||'-'||decision;
UPDATE public.v13_live_money_policy SET id=(SELECT policy_id FROM private.strata_class_review_v2);
INSERT INTO public.v13_live_money_policy SELECT * FROM public.v13_live_money_policy;
UPDATE public.v13_live_money_policy SET version=2,state='APPROVED',supersedes_policy_id=id,
 policy_hash=repeat('a',64),approved_at=to_timestamp(1010),fee_source_url='strata-durable-owner-fee://next'
 WHERE ctid=(SELECT ctid FROM public.v13_live_money_policy ORDER BY ctid DESC LIMIT 1);
INSERT INTO private.strata_class_review_v2 SELECT owner_id,account_id,'new',repeat('a',64),to_timestamp(1010),
 release_sha, jsonb_build_object('custody',(SELECT id FROM private.strata_direct_review_custody_v1 WHERE i=1),
 'source',repeat('1',64),'sha',release_sha,'owner',owner_id,'account',account_id,'previous',policy_id,
 'hash',policy_hash,'execution','execution','verification','verify','action','approve','aal','aal2',
 'confirmation','APPROVE_CHAMPION_CEILING_V2_WITH_HOLD','hold','HOLD_TO_SETTLEMENT_V1','version','DIRECT',
 'champion','v13-champion-2-c52-confirm53',
 'parameters','314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
 'quoteMs',2000,'feeMs',2000,'scoutMicros',520000,'confirmMicros',530000,'brtiMs',3000,
 'stakeConsent','APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
 'policyConfirmation','I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',
 'modelConsent','BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
 'entryCents',500,'allInCents',500,'capitalCents',500,'presetId','strata-cash-all-in-no-loss-v1',
 'selectedPresetId','strata-cash-all-in-no-loss-v1','allocationPercent',100,'presetRevision',1,
 'stakeRevision',3,'feeVersion','owner_attested_historical_terms_v1','feeDigest','fee','formula','formula',
 'marketFeeCheckRequired',true,'genuineSourceVerified',false,'sourceCaptureId',NULL,
 'successorModel','next','nonce','next','previousModel','prev','previousDecision',decision,
 'sessionDigest',repeat('a',64),'previewDigest',repeat('b',64),'cashDigest',repeat('c',64)),
 '',policy_id,policy_hash FROM private.strata_class_review_v2;
UPDATE private.strata_class_review_v2 SET decision=encode(sha256(convert_to(evidence::text,'UTF8')),'hex');
UPDATE private.strata_class_review_v2 SET policy_id='class-v2-'||release_sha||'-'||decision;
UPDATE public.v13_live_money_policy SET id=(SELECT policy_id FROM private.strata_class_review_v2 WHERE predecessor<>'') WHERE version=2;
CREATE VIEW eligible AS SELECT ${predicate} AS ok
 FROM acct a,stake st,public.v13_live_money_policy p,private.strata_class_review_v2 cr,
 private.strata_direct_review_custody_v1 c
 WHERE p.version=2 AND cr.policy_id=p.id AND cr.policy_hash=p.policy_hash AND c.revoked_at IS NULL;
`;
const cases=[
 ['two completed renewals','',true],
 ['direct receipt',`DELETE FROM private.strata_direct_review_custody_v1 WHERE i>1;
 UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL;`,true],
 ['one completed renewal',`DELETE FROM private.strata_direct_review_custody_v1 WHERE i>2;
 UPDATE private.strata_direct_review_custody_v1 SET revoked_at=NULL WHERE i=2;`,true],
 ['legacy fixed',`UPDATE public.v13_live_money_policy SET max_entry_stake_cents=1500,max_entry_all_in_cents=1500,capital_limit_cents=4500;
 UPDATE stake SET configured_stake_cents=1500,risk_preset_id='strata-fixed-15-no-loss-cap-v1',risk_capital_cents=4500;
 UPDATE private.strata_class_review_v2 SET evidence='{}';`,true],
 ['origin missing','DELETE FROM private.strata_direct_review_custody_v1 WHERE i=1'],
 ['gap','DELETE FROM private.strata_direct_review_custody_v1 WHERE i=2'],
 ['collision','UPDATE private.strata_direct_review_custody_v1 SET configured_at=to_timestamp(1000) WHERE i=2'],
 ['unrelated owner',"UPDATE private.strata_direct_review_custody_v1 SET owner_user_id='other' WHERE i=2"],
 ['unrelated account',"UPDATE private.strata_direct_review_custody_v1 SET account_id='other' WHERE i=1"],
 ['wrong execution key',"UPDATE private.strata_direct_review_custody_v1 SET execution_fingerprint='other' WHERE i=1"],
 ['wrong verification key',"UPDATE private.strata_direct_review_custody_v1 SET verification_fingerprint='other' WHERE i=2"],
 ['wrong provider',"UPDATE private.strata_direct_review_custody_v1 SET provider_connection_id='other' WHERE i=2"],
 ['revocation gap',"UPDATE private.strata_direct_review_custody_v1 SET revoked_at=revoked_at-interval '1 millisecond' WHERE i=1"],
 ['overlap',"UPDATE private.strata_direct_review_custody_v1 SET valid_until=revoked_at+interval '1 second' WHERE i=1"],
 ['changed terms',`UPDATE private.strata_direct_review_custody_v1 SET service_binding=service_binding-'mode' WHERE i=2`],
 ['source drift',`UPDATE private.strata_direct_review_custody_v1 SET service_binding=service_binding-'issuerSourceDigest' WHERE i=1`],
 ['null evidence','UPDATE private.strata_class_review_v2 SET evidence=NULL'],
 ['digest drift',"UPDATE private.strata_class_review_v2 SET decision=repeat('a',64)"],
 ['prior revoked chain broken',"UPDATE public.v13_live_money_policy SET state='APPROVED' WHERE version=1"],
 ['prior consent time invalid','UPDATE private.strata_class_review_v2 SET confirmed_at=to_timestamp(999)'],
 ['wrong capital','UPDATE stake SET risk_capital_cents=2000'],
 ['new stake revision','UPDATE stake SET revision=4'],
 ['policy drift','UPDATE public.v13_live_money_policy SET max_entry_stake_cents=1500 WHERE version=2'],
 ['fee drift',"UPDATE acct SET fee_artifact_digest='stale'"],
 ['same epoch','UPDATE acct SET owner_control_epoch=3'],
 ['replayed epoch','UPDATE private.stopped_signer_request_v1 SET epoch=2;UPDATE private.stopped_prepare_v1 SET epoch=2'],
 ['current deployment reused',`UPDATE private.stopped_signer_request_v1 SET deployment='${pins.deployment}' WHERE n=2;
 UPDATE private.stopped_prepare_v1 SET deployment='${pins.deployment}' WHERE epoch=2;
 UPDATE private.stopped_prepare_ready_v1 SET deployment='${pins.deployment}' WHERE plan='2';
 UPDATE private.stopped_signer_boot_v1 SET deployment='${pins.deployment}' WHERE spki=2`],
 ['wrong slot','UPDATE private.stopped_signer_request_v1 SET old_id=next_id WHERE n=2'],
 ['wrong signer',"UPDATE private.stopped_signer_boot_v1 SET spki=44"],
 ['wrong stake on link','UPDATE private.stopped_signer_request_v1 SET stake_cents=1500 WHERE n=3'],
 ['changed policy on link',"UPDATE private.stopped_signer_request_v1 SET policy='another' WHERE n=2"],
 ['preparation changed',"UPDATE private.stopped_prepare_v1 SET scope='different'"],
 ['preparation late','UPDATE private.stopped_prepare_v1 SET created_ms=created_ms-20001'],
 ['ack after request','UPDATE private.stopped_prepare_ready_v1 SET ready_ms=ready_ms+1001'],
 ['observation after claim','UPDATE private.stopped_signer_observation_v1 SET observed_ms=observed_ms+201'],
 ['malformed evidence',"UPDATE private.stopped_signer_observation_v1 SET signature='bad'"],
 ['late decision','UPDATE private.stopped_signer_consumed_v1 SET decided_ms=decided_ms+6000'],
 ['late handoff',`UPDATE private.strata_direct_review_custody_v1 SET configured_at=configured_at+interval '4 seconds' WHERE i=3;
 UPDATE private.strata_direct_review_custody_v1 SET revoked_at=revoked_at+interval '4 seconds' WHERE i=2`],
 ...['request','observation','claim','consumed'].map(t=>['missing '+t,'DELETE FROM private.stopped_signer_'+t+'_v1 WHERE nonce=2']),
 ...['prepare','prepare_ready','signer_boot'].map(t=>['missing '+t,'DELETE FROM private.stopped_'+t+"_v1 WHERE deployment='00000000-0000-4000-8000-000000000002'"])
];
const sql=setup+cases.map(([,edit])=>`
 SAVEPOINT scenario;
 ${edit};
 SELECT count(*)=1 AND bool_and(ok IS TRUE) FROM eligible;
 ROLLBACK TO scenario;`).join('\n')+'\nROLLBACK;';
const scratch=mkdtempSync(join(realpathSync('/tmp'),'consent-'));
const env={HOME:scratch,TZ:'UTC',PATH:'/usr/bin:/bin',LC_ALL:'C'};
const run=(cmd,args,input)=>execFileSync(join(bin,cmd),args,{env,encoding:'utf8',timeout:30000,
 cwd:scratch,stdio:['pipe','pipe','pipe'],input});
let up=false;
try{
 assert.match(run('postgres',['--version']),/PostgreSQL\) 17\./);
 run('initdb',['-D','data','-U','scratch','--auth-local=trust','--auth-host=reject','--no-sync','--locale=C','--encoding=UTF8']);
 run('pg_ctl',['-D','data','-l','log','-o',"-h '' -k "+scratch+" -c unix_socket_permissions=0700 -c jit=off",'-w','start']);
 up=true;
 const observed=run('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',scratch,'-U','scratch','-d','postgres'],sql).trim().split('\n');
 assert.equal(observed.length,cases.length);
 for(const [i,[label,,pass]] of cases.entries())assert.equal(observed[i],pass?'t':'f',label);
 console.log('PG17 stopped consent PASS',cases.length,'cases,',cases.filter(c=>c[2]).length,'accepted. Preview/request/consume predicates identical.');
}finally{
 if(up)run('pg_ctl',['-D','data','-m','fast','-w','stop']);
 rmSync(scratch,{recursive:true,force:true});
}

