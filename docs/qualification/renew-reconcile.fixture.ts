import {Client} from 'pg';
import {randomUUID as uuid,createHash,generateKeyPairSync} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {reviewStoppedRenewal} from './renew-reconcile.review';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
const unix=process.env.HOME!;
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
assert.ok(unix.startsWith('/private/tmp/')&&process.cwd()===unix);
const h=(s:string)=>createHash('sha256').update(s).digest('hex');
const text=(s:string)=>readFileSync('docs/qualification/'+s+'.sql','utf8');
const client=async(user:string)=>{const c=new Client({host:unix,database:'postgres',user,port:48659});
 await c.connect();
 assert.equal((await c.query("SELECT inet_server_addr() IS NULL AND inet_client_addr() IS NULL AND current_setting('listen_addresses')='' AND current_setting('cluster_name')='isolated_scoped_renewal' AND current_setting('server_version_num')::int/10000=17 AS ok")).rows[0].ok,true);
 return c;
};
const root=await client('supabase_admin');
await root.query("CREATE ROLE postgres LOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE; ALTER DATABASE postgres OWNER TO postgres;");
const c=await client('postgres'),race=await client('postgres');
const owner=uuid(),provider=uuid(),finance=uuid(),vault=uuid(),old=uuid(),next=uuid();
const account='strata-account-'+h('strata:v13:'+provider+':1:2').slice(0,24);
const boot=text('owner-maintenance.fixture');
await c.query(boot.slice(boot.indexOf('CREATE ROLE strata_api_runtime'),boot.indexOf('GRANT USAGE ON SCHEMA private TO strata_api_runtime')));
const workerPath=fileURLToPath(new URL('./collector.mjs',import.meta.url));
const worker=fork(workerPath,[],{stdio:['ignore','ignore','inherit','ipc']});
async function recv(){
 return await new Promise<any>((resolve,reject)=>{
  const timeout=setTimeout(()=>{worker.kill();reject(Error('collector_unavailable'))},5000);
  worker.once('message',m=>{clearTimeout(timeout);resolve(m)});
 });
}
async function ask(m:any){const r=recv();worker.send(m);return await r}
const {fp}=await recv();
const vf=h('isolated verification');
let mode='flat',observations=0;
const d={deploymentId:uuid(),diagnosticSha:'1'.repeat(40),observedAtMs:Date.now()-300000,
 balanceResponseDigest:h('balance'),keyMetadataDigest:h('identifiers'),receiptDigest:''};
d.receiptDigest=h(JSON.stringify({kind:'DIRECT_SCOPE_REVIEW_ONLY_V1',executionAuthority:'NONE',accountId:account,
 subaccount:1,exchangeIndex:2,executionFingerprint:fp,verificationFingerprint:vf,observedAtMs:d.observedAtMs,
 ok:true,balanceResponseDigest:d.balanceResponseDigest,keyMetadataDigest:d.keyMetadataDigest}));
const sql=text('direct-rounding-custody').replace(/\{"deploymentId":"[^']+?\}/,JSON.stringify(d));
// Only the disposable copy has the synthetic historical commitment, as in managedCustody.fixture.ts.
writeFileSync('docs/qualification/direct-rounding-custody.sql',sql);
await c.query(`DROP TABLE private.strata_runtime_auth_user_v1;
 CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,email_confirmed_at timestamptz,banned_until timestamptz);
 CREATE VIEW private.strata_runtime_auth_user_v1 WITH(security_barrier=true) AS
 SELECT id,email,email_confirmed_at,banned_until FROM auth.users;`);
const maint=text('owner-maintenance');
const view=maint.slice(maint.indexOf('CREATE VIEW private.strata_maintenance_flat_v1'),maint.indexOf('REVOKE ALL ON private.strata_maintenance_flat_v1'));
await c.query(view);
await c.query(sql.slice(sql.indexOf('CREATE TABLE private.strata_direct_review_custody_v1'),sql.indexOf('ALTER TABLE private.strata_direct_review_custody_v1')));
await c.query(`ALTER TABLE private.kalshi_account_worker_lease ADD released_at timestamptz DEFAULT now();
 ALTER TABLE public.v13_live_money_policy
   ADD entry_limit_source text DEFAULT 'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1',
   ADD capital_limit_cents int DEFAULT 4500, ADD max_daily_loss_cents int DEFAULT 4500,
   ADD max_total_loss_cents int DEFAULT 4500, ADD approved_at timestamptz, ADD supersedes_policy_id text,
   ADD version int DEFAULT 2, ADD strategy_version text DEFAULT 'V1.3', ADD champion_selected_by text,
   ADD strategy_parameter_set_id text DEFAULT 'v13-champion-2-c52-confirm53',
   ADD strategy_parameter_hash text DEFAULT '314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',
   ADD entry_policy_version text DEFAULT 'v13-first-qualifying-cross-v2', ADD entry_time_in_force text DEFAULT 'IOC',
   ADD max_open_positions int DEFAULT 1, ADD require_full_depth boolean DEFAULT true,
   ADD max_quote_age_ms int DEFAULT 5000, ADD max_fee_evidence_age_ms int DEFAULT 5000,
   ADD fee_formula_version text DEFAULT 'standard-quadratic-0.07-v1', ADD fee_source_url text;
 ALTER TABLE public.strata_configured_stake ADD risk_preset_id text DEFAULT 'strata-fixed-15-no-loss-cap-v1',
   ADD risk_preset_revision int DEFAULT 1, ADD risk_capital_cents int DEFAULT 4500, ADD revision int DEFAULT 1;
 CREATE TABLE private.strata_class_review_v2(account_id text,owner_id uuid,policy_id text,policy_hash text,decision text,
   evidence jsonb DEFAULT '{}'::jsonb, confirmed_at timestamptz, predecessor text, previous_hash text, release_sha text);
 CREATE TABLE private.strata_class_revocation_v2(policy_id text);
 CREATE VIEW private.strata_current_class_v2 AS SELECT policy_id,decision FROM private.strata_class_review_v2 c WHERE NOT EXISTS(SELECT FROM private.strata_class_revocation_v2 r WHERE r.policy_id=c.policy_id);
 CREATE TABLE private.strata_direct_rounding_authority(account_id text,state text,revoked_at timestamptz,run_binding jsonb);
 CREATE TABLE public.v13_production_observation(id text,account_id text,kind text,payload jsonb,digest text);
 CREATE UNIQUE INDEX live_slot ON private.strata_direct_review_custody_v1(account_id) WHERE revoked_at IS NULL;
 CREATE FUNCTION private.protect_direct_review_provenance_v1() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
 GRANT USAGE ON SCHEMA private TO maintenance_fixture; GRANT SELECT ON private.kalshi_account_worker_lease,
 private.kalshi_connection_credentials, private.provider_connections,private.strata_economic_exit_discharge,
 private.strata_emergency_exit_reservations,private.strata_protective_exit_local_no_send,
 private.strata_economic_exit_discharge_cancel,private.strata_economic_settlement_cancel,private.strata_economic_settlement_receipt,
 public.financial_accounts,public.v13_live_money_policy,public.v13_production_account,public.v13_production_event,
 public.v13_production_intent,public.v13_production_observation,public.v13_production_position TO maintenance_fixture`);
await c.query(text('renewal-inbox.review'));
const reader=await client('maintenance_fixture');
// Only the local cluster under this fixture's Unix socket accepts this synthetic login.
await c.query(`CREATE SCHEMA vault;
 CREATE VIEW vault.decrypted_secrets AS SELECT NULL::text AS unavailable WHERE false;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql SECURITY INVOKER AS 'SELECT NULL::uuid';`);
const roleSql=text('renewal-delivery-role.review');
// The disposable stubs initially inherit PostgreSQL's PUBLIC EXECUTE default.
// Prove the installer rolls back on that drift before matching the live ACL.
await assert.rejects(c.query(roleSql),/delivery_scope_unverified/);
await c.query('ROLLBACK');
assert.equal((await c.query("SELECT to_regrole('strata_renewal_delivery_v1') r")).rows[0].r,null);
await c.query('REVOKE EXECUTE ON FUNCTION private.strata_has_economic_exit_discharge(text,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION private.strata_has_economic_exit_discharge(text,text) TO maintenance_fixture');
if((await c.query("SELECT to_regprocedure('private.strata_reserve_member_read_token(integer)') fn")).rows[0].fn)
 await c.query('REVOKE EXECUTE ON FUNCTION private.strata_reserve_member_read_token(integer) FROM PUBLIC; GRANT EXECUTE ON FUNCTION private.strata_reserve_member_read_token(integer) TO maintenance_fixture');
await c.query(roleSql);
const role=await c.query(`SELECT oid,rolcanlogin,rolconnlimit FROM pg_roles WHERE rolname='strata_renewal_delivery_v1'`);
assert.equal(role.rowCount,1);assert.equal(role.rows[0].rolcanlogin,false);assert.equal(role.rows[0].rolconnlimit,1);
await assert.rejects(client('strata_renewal_delivery_v1'),/not permitted to log in/);
await assert.rejects(c.query(roleSql),/fresh_managed_delivery_identity_required/);
await c.query('ROLLBACK');
assert.equal((await c.query("SELECT current_setting('cluster_name')='isolated_scoped_renewal' AND inet_server_addr() IS NULL AND current_setting('listen_addresses')='' ok")).rows[0].ok,true);
await c.query("ALTER ROLE strata_renewal_delivery_v1 LOGIN");
const proofOid=(await reader.query('SELECT session_user::regrole::oid oid')).rows[0].oid;
const loginOid=role.rows[0].oid;
await c.query('INSERT INTO auth.users(id,email_confirmed_at,banned_until) VALUES($1,now(),NULL)',[owner]);
await c.query("INSERT INTO public.financial_accounts VALUES($1,$2,'kalshi')",[finance,owner]);
await c.query('INSERT INTO private.provider_connections VALUES($1,$2,$3)',[provider,finance,vault]);
await c.query(`INSERT INTO private.kalshi_connection_credentials VALUES
 (gen_random_uuid(),$1,$2,$3,$4,'restricted_execution',NULL,now(),'credential_verified',$5),
 (gen_random_uuid(),$1,$2,$3,$6,'verification',NULL,now(),'credential_verified',gen_random_uuid())`,[owner,finance,provider,fp,vault,vf]);
await c.query(`INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,key_fingerprint,policy_id,owner_held_policy)
 VALUES($1,$2,$3,$4,'policy',$5),('untouched',gen_random_uuid(),gen_random_uuid(),'no','another',NULL)`,[account,owner,finance,fp,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:'policy',policyHash:h('policy')}]);
await c.query(`INSERT INTO public.v13_live_money_policy(id,execution_account_id,state,created_by,approved_by,policy_hash,fee_policy_version) VALUES('policy',$1,'APPROVED',$2,$2,$3,'unchanged')`,[account,owner,h('policy')]);
await c.query("INSERT INTO private.strata_class_review_v2 VALUES($1,$2,'policy',$3,$4)",[account,owner,h('policy'),h('historical')]);
await c.query("INSERT INTO private.strata_direct_rounding_authority VALUES($1,'APPROVED',NULL,$2)",[account,{epoch:'9'}]);
await c.query('INSERT INTO public.strata_configured_stake(execution_account_id) VALUES($1)',[account]);
await c.query('INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,provider_connection_id,vault_secret_id,credential_fingerprint) VALUES($1,$2,$3,$4,$5,$6)',[account,owner,finance,provider,vault,fp]);
const until=new Date(Date.now()+60000).toISOString(),expired=new Date(Date.now()-60000).toISOString();
const generated=execFileSync(process.execPath,['artifacts/api-server/scripts/direct-review-plan.mjs','binding','2'.repeat(40),h('old'),old,until],{encoding:'utf8'});
const oldBinding=JSON.parse(generated.match(/\$binding\$(.*?)\$binding\$/)![1]!);
const install=generated.match(/strata-owner-plan:[a-f0-9]{64}/)![0];
await c.query("COMMENT ON FUNCTION private.protect_direct_review_provenance_v1() IS '"+install+"'");
const previous=(await c.query(`INSERT INTO private.strata_direct_review_custody_v1 VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()-interval '2 minutes',$9,NULL) RETURNING encode(sha256(convert_to(service_binding::text,'UTF8')),'hex') AS hash`,[old,oldBinding,account,owner,finance,provider,fp,vf,expired])).rows[0].hash;
const p={old,next,until,expired,previous,source:h('review'),revision:__STRATA_RENEWAL_BUILD__.revision};
const select=async(conn:Client,id=account)=>conn.query("SELECT set_config('strata.direct_review_account',$1,false)",[id]);
await select(c);
const results:string[]=['unexpected-public-execute-rollback','reserved-login-disabled','duplicate-install-refused'];
const refuse=async(name:string,fn:()=>Promise<unknown>,re:RegExp)=>{await assert.rejects(fn,re);results.push(name)};
const snapshot=async()=>(await c.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a) accounts,
  (SELECT jsonb_agg(to_jsonb(w)) FROM private.kalshi_account_worker_lease w) leases,
  (SELECT jsonb_agg(to_jsonb(s)) FROM private.strata_direct_review_custody_v1 s) slots,
  (SELECT jsonb_agg(to_jsonb(a)) FROM private.strata_direct_rounding_authority a) decisions,
  (SELECT jsonb_agg(to_jsonb(a)) FROM private.strata_class_review_v2 a) terms,
  (SELECT jsonb_agg(to_jsonb(a)) FROM public.v13_live_money_policy a) policy`)).rows[0];
let before=await snapshot();
const b=__STRATA_RENEWAL_BUILD__;
const observerBundle=h(readFileSync(workerPath));
const pinBuilder=async()=>({revision:b.revision,tree:b.tree,login:'strata_renewal_delivery_v1',loginOid,proofLogin:'maintenance_fixture',proofOid,source:p.source,issuerBundle:h('synthetic-issuer'),observerBundle,
 host:'disposable.invalid',spki:(await ask({cmd:'next'})).spki});
const plan=async(pin:any,conn=c)=>{
 const r=await reviewStoppedRenewal(conn,p,pin);assert.equal(r.kind,'PREVIEW');
 await conn.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[r.digest]);return r.digest;
};
const issue=async()=>{
 const pin=await pinBuilder(),digest=await plan(pin);
 const rec=await reviewStoppedRenewal(c,p,pin,'challenge');assert.equal(rec.kind,'CHALLENGE');
 return {pin,plan:digest,nonce:rec.nonce};
};
const consume=(r:any,conn=c)=>reviewStoppedRenewal(conn,p,r.pin,'consume',r.nonce);
const readback=(r:any,conn=c)=>reviewStoppedRenewal(conn,p,r.pin,'readback',r.nonce);
const trial=async()=>{const t=await issue();assert.equal((await ask(t)).status,'OBSERVATION_ONLY');return t};
const initial=await pinBuilder();
// The integration and delivery harnesses exercise the original released
// fixed path above. Here exercise the same consume/readback while fenced,
// with the active all-in receipt and its predecessor on this disposable DB.
assert.equal((await reviewStoppedRenewal(c,p,initial)).kind,'PREVIEW');
results.push('released-fixed-legacy');
await c.query('UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE id=$1',[account]);
assert.equal((await reviewStoppedRenewal(c,p,initial)).kind,'PREVIEW');
results.push('already-fenced-legacy');
const release=oldBinding.issuerRevision,priorId='class-v2-'+release+'-'+h('{}'),priorModel=uuid(),successorModel=uuid();
const priorTime=new Date(Date.parse(expired)-30000),approvedAt=new Date(Date.parse(expired)-10000);
const cashPreset='strata-cash-all-in-no-loss-v1',cashHash=h('cash-policy');
const fee='c326a69f596a11e8f8be2620402d39a8d4823920c21cc97c93a114d862699601';
const priorFee='strata-durable-owner-fee://'+priorModel;
await c.query("UPDATE public.v13_live_money_policy SET id=$1,state='REVOKED',approved_at=$2,fee_source_url=$3 WHERE id='policy'",
 [priorId,priorTime,priorFee]);
await c.query("UPDATE private.strata_class_review_v2 SET policy_id=$1,decision=$2,confirmed_at=$3,release_sha=$4 WHERE policy_id='policy'",
 [priorId,h('{}'),priorTime,release]);
const terms=(amount:number)=>({
 owner,account,sha:release,custody:old,source:oldBinding.issuerSourceDigest,previous:priorId,hash:h('policy'),
 previousDecision:h('{}'),previousModel:priorModel,successorModel,nonce:successorModel,execution:fp,verification:vf,
 action:'approve',aal:'aal2',confirmation:'APPROVE_CHAMPION_CEILING_V2_WITH_HOLD',hold:'HOLD_TO_SETTLEMENT_V1',
 version:'DIRECT_CHAMPION_IOC_V2:SCOUT=520000:CONFIRM=530000:NATIVE_ZERO=1',champion:'v13-champion-2-c52-confirm53',
 parameters:'314e7b49f5cd9782175dbb88fb7a05bbf80bb4c5e1458d0d48a15348b35f6161',quoteMs:5000,feeMs:5000,
 scoutMicros:520000,confirmMicros:530000,brtiMs:3000,stakeConsent:'APPROVE_HELD_CHAMPION_CASH_ALL_IN_V1',
 policyConfirmation:'I_APPROVE_MY_OWN_STAKE_RISK_POLICY_REVISION',modelConsent:'BIND_SAME_HISTORICAL_FEE_SOURCE_TO_CHAMPION_POLICY_V1',
 entryCents:amount,allInCents:amount,capitalCents:amount,presetId:cashPreset,selectedPresetId:cashPreset,
 allocationPercent:100,presetRevision:1,stakeRevision:2,feeVersion:'owner_attested_historical_terms_v1',
 feeDigest:fee,formula:'standard-quadratic-0.07-v1',marketFeeCheckRequired:true,genuineSourceVerified:false,
 sourceCaptureId:null,cashDigest:h('cash'),sessionDigest:h('session'),previewDigest:h('preview')});
const choose=async(amount:number,change:Record<string,unknown>={})=>{
 const evidence={...terms(amount),...change};
 const decision=(await c.query("SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS d",[evidence])).rows[0].d;
 const id='class-v2-'+release+'-'+decision;
 await c.query("DELETE FROM public.v13_live_money_policy WHERE version=3");
 await c.query("DELETE FROM private.strata_class_review_v2 WHERE predecessor IS NOT NULL");
 await c.query(`INSERT INTO public.v13_live_money_policy
  (id,execution_account_id,state,created_by,approved_by,champion_selected_by,approved_at,version,supersedes_policy_id,
   policy_hash,fee_policy_version,fee_source_url,max_entry_stake_cents,max_entry_all_in_cents,capital_limit_cents,
   max_daily_loss_cents,max_total_loss_cents)
  VALUES($1,$2,'APPROVED',$3,$3,$3,$4,3,$5,$6,$7,$8,$9,$9,$9,$9,$9)`,
 [id,account,owner,approvedAt,priorId,cashHash,terms(amount).feeVersion,'strata-durable-owner-fee://'+successorModel,amount]);
 await c.query("INSERT INTO private.strata_class_review_v2 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
  [account,owner,id,cashHash,decision,evidence,approvedAt,priorId,h('policy'),release]);
 await c.query(`UPDATE public.strata_configured_stake SET configured_stake_cents=$1,risk_capital_cents=$1,
  risk_preset_id=$2,revision=2 WHERE execution_account_id=$3`,[amount,cashPreset,account]);
 await c.query("UPDATE public.v13_production_account SET policy_id=$1,owner_held_policy=$2,fee_artifact_digest=$3 WHERE id=$4",
   [id,{name:'HOLD_TO_SETTLEMENT_V1',ownerId:owner,accountId:account,policyId:id,policyHash:cashHash},fee,account]);
};
for(const amount of [500,1500,2000,2500,3000,3327,2500000]){
 await choose(amount);
 assert.equal((await reviewStoppedRenewal(c,p,initial)).kind,'PREVIEW');
 results.push('cash-renew-preview-'+amount);
}
for(const [name,amount,patch] of [
 ['too-small',499,{}],['too-large',2500001,{}],['wrong-revision',2000,{stakeRevision:1}],
 ['bad-prior',2000,{previousDecision:h('other')}],['wrong-consent',2000,{policyConfirmation:null}],
 ['partial',2000,{allocationPercent:90}],['old-terms',2000,{entryCents:1500}],
 ['wrong-owner',2000,{owner:uuid()}],['wrong-slot',2000,{custody:uuid()}],
 ['unverified-cash',2000,{cashDigest:null}],['wrong-fee',2000,{feeDigest:h('bad-fee')}]
] as const){
 await choose(amount,patch);
 await refuse(name,()=>reviewStoppedRenewal(c,p,initial),/renewal_predecessor_not_eligible/);
}
await choose(2000);
for(const flags of [[true,true],[false,false],[false,null],[null,true]]){
 await c.query("UPDATE public.v13_production_account SET execution_enabled=$1,kill_switch=$2 WHERE id=$3",[...flags,account]);
 await refuse('inconsistent-fence',()=>reviewStoppedRenewal(c,p,initial),/renewal_predecessor_not_eligible/);
}
await c.query("UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE id=$1",[account]);
await c.query("UPDATE private.strata_class_review_v2 SET evidence=evidence||'{\"tampered\":true}'::jsonb WHERE predecessor IS NOT NULL");
await refuse('invalid-receipt-digest',()=>reviewStoppedRenewal(c,p,initial),/renewal_predecessor_not_eligible/);
await choose(2000);
before=await snapshot();

const {verifyPair}=await import('./renewal-wire.review');
await refuse('same-session',()=>verifyPair(reader,reader,initial),/separate_sessions_required/);
const dl=await client(initial.login);
await refuse('wrong-observer-artifact',()=>verifyPair(reader,dl,initial),/observer_bundle_changed/);
await refuse('operator-as-proof',()=>verifyPair(dl,c,initial),/observer_bundle_changed/);
await refuse('delivery-as-operator',()=>reviewStoppedRenewal(dl,p,initial),/unverified_channel/);
await refuse('no-challenge-on-proof',()=>reader.query('SELECT * FROM private.renewal_challenge_v1'),/permission denied/);
await refuse('no-publish-on-proof',()=>reader.query('INSERT INTO private.renewal_observation_v1 DEFAULT VALUES'),/permission denied/);
for(const [label,statement] of [
 ['delivery-no-credentials','SELECT * FROM private.kalshi_connection_credentials'],
 ['delivery-no-vault','SELECT * FROM vault.decrypted_secrets'],
 ['delivery-no-auth','SELECT auth.uid()'],
 ['delivery-no-account','SELECT * FROM public.v13_production_account'],
 ['delivery-no-lease','UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token'],
 ['delivery-no-claim','SELECT * FROM private.renewal_claim_v1'],
 ['delivery-no-consume','INSERT INTO private.renewal_consumed_v1 DEFAULT VALUES'],
 ['delivery-no-custody','SELECT * FROM private.strata_direct_review_custody_v1'],
 ['delivery-no-runtime','SET ROLE strata_api_runtime']
])await refuse(label,()=>dl.query(statement),/permission denied/);
await dl.end();
assert.equal((await ask({cmd:'swapped',pin:initial})).refused,'unverified_channel');
results.push('swapped-authorities');
await refuse('same-role',()=>reviewStoppedRenewal(c,p,{...initial,proofLogin:initial.login}),/build_unverified/);
await refuse('same-oid',()=>reviewStoppedRenewal(c,p,{...initial,proofOid:loginOid}),/build_unverified/);
await refuse('lost-source-oid',()=>reviewStoppedRenewal(c,p,{...initial,proofOid:undefined}),/build_unverified/);
for(const [label,patch] of [['changed-proof-oid',{proofOid:1}],['changed-delivery-oid',{loginOid:1}],['wrong-proof-host',{proofLogin:'postgres'}]] as const){
 const altered={...initial,...patch};
 await plan(altered);
 await refuse(label,()=>reviewStoppedRenewal(c,p,altered,'challenge'),/observer_login_unverified/);
}
await plan(initial);
for(const [label,grant,revoke] of [
 ['auth-namespace','GRANT USAGE ON SCHEMA auth TO strata_renewal_delivery_v1','REVOKE USAGE ON SCHEMA auth FROM strata_renewal_delivery_v1'],
 ['inactive-delivery','ALTER ROLE strata_renewal_delivery_v1 NOLOGIN','ALTER ROLE strata_renewal_delivery_v1 LOGIN'],
 ['changed-connection-budget','ALTER ROLE strata_renewal_delivery_v1 CONNECTION LIMIT 2','ALTER ROLE strata_renewal_delivery_v1 CONNECTION LIMIT 1'],
 ['runtime-membership','GRANT strata_api_runtime TO strata_renewal_delivery_v1','REVOKE strata_api_runtime FROM strata_renewal_delivery_v1'],
 ['column-grant','GRANT SELECT(id) ON public.v13_production_account TO strata_renewal_delivery_v1','REVOKE SELECT(id) ON public.v13_production_account FROM strata_renewal_delivery_v1'],
 ['third-party-column','GRANT SELECT(nonce) ON private.renewal_claim_v1 TO anon','REVOKE SELECT(nonce) ON private.renewal_claim_v1 FROM anon'],
 ['incomplete-retention',
  'DROP TRIGGER retain ON private.renewal_consumed_v1; CREATE TRIGGER retain BEFORE UPDATE ON private.renewal_consumed_v1 FOR EACH STATEMENT EXECUTE FUNCTION private.renewal_immutable_v1()',
  'DROP TRIGGER retain ON private.renewal_consumed_v1; CREATE TRIGGER retain BEFORE UPDATE OR DELETE OR TRUNCATE ON private.renewal_consumed_v1 FOR EACH STATEMENT EXECUTE FUNCTION private.renewal_immutable_v1()'],
 ['changed-trigger-function',
  "CREATE OR REPLACE FUNCTION private.renewal_immutable_v1() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'changed_fixture'; END $$",
  "CREATE OR REPLACE FUNCTION private.renewal_immutable_v1() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'immutable_renewal'; END $$"],
 ['extra-role','GRANT SELECT ON private.renewal_challenge_v1 TO maintenance_fixture','REVOKE SELECT ON private.renewal_challenge_v1 FROM maintenance_fixture'],
 ['scope-broadened','CREATE POLICY unexpected ON private.renewal_challenge_v1 USING(true)','DROP POLICY unexpected ON private.renewal_challenge_v1']
]){
 await c.query(grant);
 await refuse(label,()=>reviewStoppedRenewal(c,p,initial,'challenge'),/observer_login_unverified/);
 await c.query(revoke);
}
await c.query("RESET strata.reviewed_renewal_digest");
const changedGrant=await trial();
await c.query('REVOKE INSERT ON private.renewal_observation_v1 FROM strata_renewal_delivery_v1');
await refuse('revocation-before-claim',()=>consume(changedGrant),/signed_flatness_required/);
await c.query('GRANT INSERT ON private.renewal_observation_v1 TO strata_renewal_delivery_v1');
await refuse('restricted-no-managed',()=>reviewStoppedRenewal(reader,p,initial),/unverified_channel/);
await refuse('no-operator-authorization',()=>reviewStoppedRenewal(c,p,initial,'challenge'),/explicit_operator/);
await refuse('no-claim-reader',()=>reader.query('SELECT * FROM private.renewal_claim_v1'),/permission denied/);
await refuse('no-redemption-reader',()=>reader.query('INSERT INTO private.renewal_consumed_v1 DEFAULT VALUES'),/permission denied/);
await refuse('no-account-writes-reader',()=>reader.query('UPDATE public.v13_production_account SET revision=revision'),/permission denied/);
await refuse('no-issuer-write-reader',()=>reader.query('UPDATE private.strata_direct_review_custody_v1 SET revoked_at=now()'),/permission denied/);
await refuse('wrong-tree',()=>reviewStoppedRenewal(c,p,{...initial,tree:'f'.repeat(40)}),/build_unverified/);
await refuse('wrong-revision',()=>reviewStoppedRenewal(c,p,{...initial,revision:'e'.repeat(40)}),/build_unverified/);
await refuse('wrong-issuer-source',()=>reviewStoppedRenewal(c,p,{...initial,source:h('incorrect')}),/issuer_release_mismatch/);
for(const [label,patch,expected] of [['wrong-observer-bundle',{observerBundle:h('different')},'observer_bundle_changed'],['wrong-observer-key',{spki:initial.spki},'observer_pin_refused']]){
 const t=await issue();assert.equal((await ask({...t,pin:{...t.pin,...patch}})).refused,expected);results.push(label);
}
for(const [name,change] of [['account-history',{mode:'incomplete'}],['cash-mismatch',{mode:'mismatch'}],['open-position',{mode:'open'}],['wrong-plan',{plan:h('different')}],['wrong-nonce',{nonce:uuid()}]]){
 const t=await issue();assert.equal((await ask({...t,...change})).refused,'observation_unconfirmed_no_retry');results.push(name);
 await assert.rejects(()=>consume(t),/signed_flatness_required/);
}
const forgery=await issue();
const compromised=await client(initial.login);
await compromised.query(`INSERT INTO private.renewal_observation_v1 VALUES($1, floor(extract(epoch FROM clock_timestamp())*1000),$2,$3,$4)`,
 [forgery.nonce,h('fake'),h('fake'),'0'.repeat(128)]);
await compromised.end();
await refuse('authenticated-login-alone-insufficient',()=>consume(forgery),/signed_flatness_required/);
assert.deepEqual(await snapshot(),before);
const stale=await trial();
await c.query('UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token+1');
await refuse('scope-drift',()=>consume(stale),/explicit_operator/);
await c.query('UPDATE private.kalshi_account_worker_lease SET fencing_token=fencing_token-1');
const revoked=await trial();await c.query("INSERT INTO private.strata_class_revocation_v2 SELECT policy_id FROM private.strata_class_review_v2 WHERE predecessor IS NOT NULL");
await refuse('revocation',()=>consume(revoked),/predecessor_not_eligible/);
await c.query("DELETE FROM private.strata_class_revocation_v2");
const ban=await trial();await c.query("UPDATE auth.users SET banned_until=now()+interval '1 minute'");
await refuse('auth-view-ban',()=>consume(ban),/predecessor_not_eligible/);
await c.query("UPDATE auth.users SET banned_until=NULL");
await refuse('no-issuer-read-reader',()=>reader.query('SELECT * FROM private.strata_direct_review_custody_v1'),/permission denied/);
const expiredProof=await trial();
await new Promise(r=>setTimeout(r,5005));
await refuse('5s-deadline',()=>consume(expiredProof),/signed_flatness_required/);
const rollback=await trial();
await c.query("ALTER TABLE private.strata_direct_review_custody_v1 ADD CONSTRAINT refuse_new CHECK (id='"+old+"')");
await refuse('binder-failure-rollback',()=>consume(rollback),/renewal_transaction_refused/);
await c.query("ALTER TABLE private.strata_direct_review_custody_v1 DROP CONSTRAINT refuse_new");
await refuse('burned-on-abort',()=>consume(rollback),/already_claimed_or_expired/);
await refuse('rollback-not-confirmed',()=>readback(rollback),/outcome_not_proven/);
assert.deepEqual(await snapshot(),before);
const parallel=await trial();
await select(race);await race.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[parallel.plan]);
const lock=await client('postgres');
await lock.query('BEGIN; LOCK TABLE public.v13_production_position IN ROW EXCLUSIVE MODE');
const claims=await Promise.allSettled([consume(parallel,c),consume(parallel,race)]);
assert.deepEqual(claims.map(x=>x.reason.message).sort(),['already_claimed_or_expired','renewal_transaction_refused']);
await lock.query('ROLLBACK');await lock.end();
results.push('parallel-one-claim-one-locked-refusal');
assert.deepEqual(await snapshot(),before);
const start=Date.now(),good=await trial();
assert.equal((await ask(good)).refused,'observer_spent');results.push('observer-one-shot');
await refuse('tampered-issuer-bundle',()=>consume({...good,pin:{...good.pin,issuerBundle:h('replacement')}}),/explicit_operator/);
await refuse('immutable-response',()=>c.query("DELETE FROM private.renewal_observation_v1 WHERE nonce=$1",[good.nonce]),/immutable_renewal/);
const wrapped={getTransactionStatus:()=>c.getTransactionStatus(),query:async(q:string,a?:any[])=>{
 const reply=await c.query(q,a);
 if(q.includes('DO $verify$')){await c.end();throw Error('simulated lost reply')}
 return reply;
}};
await refuse('lost-commit-ack',()=>consume(good,wrapped),/renewal_commit_unconfirmed/);
const end=Date.now();
await race.query("SELECT set_config('strata.reviewed_renewal_digest',$1,false)",[good.plan]);
assert.equal((await readback(good,race)).kind,'CONFIRMED_STOPPED');results.push('different-operator-session-exact-readback');
await refuse('wrong-ack-nonce',()=>readback({...good,nonce:uuid()},race),/outcome_not_proven/);
await refuse('no-replay-after-commit',()=>consume(good,race),/predecessor_not_eligible/);
const after=(await race.query(`SELECT
  (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a) accounts,
  (SELECT jsonb_agg(to_jsonb(w)) FROM private.kalshi_account_worker_lease w) leases,
  (SELECT jsonb_agg(to_jsonb(s)) FROM private.strata_direct_review_custody_v1 s) slots,
  (SELECT jsonb_agg(to_jsonb(a)) FROM private.strata_direct_rounding_authority a) decisions,
  (SELECT jsonb_agg(to_jsonb(a)) FROM private.strata_class_review_v2 a) terms,
  (SELECT jsonb_agg(to_jsonb(a)) FROM public.v13_live_money_policy a) policy`)).rows[0];
assert.equal(after.slots.length,2);
assert.deepEqual(after.slots.find((s:any)=>s.id===old).revoked_at,after.slots.find((s:any)=>s.id===next).configured_at);
assert.deepEqual(after.accounts,before.accounts.map((a:any)=>a.id===account?{...a,revision:a.revision+1,owner_control_epoch:a.owner_control_epoch+1,execution_enabled:false,kill_switch:true}:a));
for(const k of ['terms','decisions','policy','leases'])assert.deepEqual(after[k],before[k]);
assert.equal((await race.query('SELECT count(*)::int AS n FROM private.renewal_consumed_v1')).rows[0].n,1);
results.push('exact-one-atomic-receipt','exact-scoped-delta','preserved-consent-and-lease');
worker.send({cmd:'stop'});await once(worker,'exit');
for(const conn of [reader,root,race])await conn.end();
console.log(JSON.stringify({checks:results.length,passed:results,successMs:end-start,orders:0,tcp:false,executionAuthority:'NONE',source:'isolated-synthetic',build:b,observerBundle}));
