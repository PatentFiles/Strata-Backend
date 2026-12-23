import {pool as ambient} from '@workspace/db';
import {pool as quota,withObserverQuota} from './renewal-quota.review';
// Disposable Unix-only PG17. Actual signed GET code, synthetic material, offline fetch.
import {Client} from 'pg';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {constants,generateKeyPairSync,randomUUID,verify} from 'node:crypto';
import {dedicatedSignerFingerprint} from '../../artifacts/api-server/src/lib/strata/commissioning';
import {inspectOwnerSignedExchangeReleaseProof} from '../../artifacts/api-server/src/lib/strata/ownerSignedExchangeReleaseProof';
import {readOwnedKalshiFeeds,readOwnerDischargeFeeds} from '../../artifacts/api-server/src/lib/strata/personalExchangeRead';
import {reserveKalshiBalanceReadSlot,BALANCE_IDENTITY_RESERVATION_SQL,BALANCE_RESERVATION_SQL} from '../../artifacts/api-server/src/lib/strata/kalshiBalanceQuota';
import {MEMBER_READ_BINDING_SQL,MEMBER_READ_ADMISSION_SQL} from '../../artifacts/api-server/src/lib/strata/kalshiMemberReadBudget';
import {hash} from './renewal-wire.review';
const unix=process.cwd();
assert.equal(process.env.HOME,unix);
assert.match(unix,/^\/private\/tmp\/renewal-quota-local\.[A-Za-z0-9]+$/);
assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
assert.equal(process.env.NODE_ENV,'production');
for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])assert.equal(process.env[k],'false');
assert.ok(!process.env.DATABASE_URL&&!process.env.PGPASSWORD);
const open=async(user:string)=>{
 const c=new Client({host:unix,user,port:48659,database:'postgres'}); await c.connect();
 const q=await c.query("SELECT inet_server_addr() IS NULL AND inet_client_addr() IS NULL AND current_setting('listen_addresses')='' AND current_setting('cluster_name')='isolated_quota_617' AND current_setting('server_version_num')::int/10000=17 AS ok");
 assert.equal(q.rows[0].ok,true);return c;
};
const setup=await open('supabase_admin');
const s=readFileSync('account-fixture.sql','utf8');
await setup.query(s.slice(s.indexOf('CREATE ROLE strata_api_runtime'),s.indexOf('GRANT USAGE ON SCHEMA private TO strata_api_runtime')));
await setup.query(`
 CREATE TABLE public.v13_production_observation(id text,account_id text,kind text,payload jsonb,digest text);
 CREATE TABLE private.strata_kalshi_balance_read_slots(budget_key text PRIMARY KEY,next_slot_at timestamptz);
 CREATE TABLE private.local_budget_observations(cost integer);
 CREATE FUNCTION private.strata_reserve_member_read_token(n integer) RETURNS boolean LANGUAGE plpgsql AS $$
 BEGIN INSERT INTO private.local_budget_observations VALUES (n); RETURN true; END $$;
 GRANT USAGE ON SCHEMA private TO maintenance_fixture;
 GRANT SELECT ON private.kalshi_account_worker_lease,private.kalshi_connection_credentials,
 private.provider_connections,private.strata_economic_exit_discharge,private.strata_emergency_exit_reservations,
 private.strata_protective_exit_local_no_send,private.strata_economic_exit_discharge_cancel,
 private.strata_economic_settlement_cancel,private.strata_economic_settlement_receipt,public.financial_accounts,
 public.v13_live_money_policy,public.v13_production_account,public.v13_production_event,public.v13_production_intent,
 public.v13_production_observation,public.v13_production_position TO maintenance_fixture;
 GRANT INSERT ON private.local_budget_observations TO maintenance_fixture;
 GRANT SELECT,INSERT,UPDATE ON private.strata_kalshi_balance_read_slots TO maintenance_fixture;`);
const owner=randomUUID(),provider=randomUUID(),finance=randomUUID(),vault=randomUUID();
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const creds={keyId:randomUUID(),privateKey:pair.privateKey.export({format:'pem',type:'pkcs8'}).toString()};
const fp=dedicatedSignerFingerprint(creds.keyId,creds.privateKey)!;
const account='strata-account-'+hash('strata:v13:'+provider+':1:2').slice(0,24);
await setup.query("INSERT INTO public.financial_accounts VALUES($1,$2,'kalshi')",[finance,owner]);
await setup.query("INSERT INTO private.provider_connections VALUES($1,$2,$3)",[provider,finance,vault]);
await setup.query("INSERT INTO private.kalshi_connection_credentials VALUES(gen_random_uuid(),$1,$2,$3,$4,'restricted_execution',NULL,now(),'credential_verified',$5)",[owner,finance,provider,fp,vault]);
await setup.query("INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,key_fingerprint,policy_id) VALUES($1,$2,$3,$4,'policy')",[account,owner,finance,fp]);
await setup.query("INSERT INTO public.v13_live_money_policy(id,execution_account_id,state,created_by,approved_by,policy_hash,fee_policy_version) VALUES('policy',$1,'APPROVED',$2,$2,$3,'unchanged')",[account,owner,hash('policy')]);
await setup.query("INSERT INTO private.kalshi_account_worker_lease(execution_account_id,owner_user_id,financial_account_id,provider_connection_id,vault_secret_id,credential_fingerprint) VALUES($1,$2,$3,$4,$5,$6)",[account,owner,finance,provider,vault,fp]);
const db=await open('maintenance_fixture');
let calls=0,errors=0;
const allowed=new Set(['portfolio/balance','portfolio/fills','historical/fills','portfolio/orders','historical/orders','portfolio/positions','portfolio/settlements'].map(x=>'/trade-api/v2/'+x));
globalThis.fetch=async(input:any,init?:RequestInit)=>{
 try{
  const u=new URL(String(input));const h=new Headers(init?.headers);
  assert.equal(u.origin,'https://external-api.kalshi.com');assert.ok(allowed.has(u.pathname));
  assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');assert.equal(h.get('KALSHI-ACCESS-KEY'),creds.keyId);
  assert.equal(u.searchParams.get('subaccount'),'1');assert.equal(u.searchParams.get('exchange_index'),'2');
  assert.ok(verify('sha256',Buffer.from(h.get('KALSHI-ACCESS-TIMESTAMP')+'GET'+u.pathname),{key:pair.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
  calls++;
  if(u.pathname.endsWith('/balance'))return Response.json({balance_dollars:'45.0000',subaccount:1,exchange_index:2});
  return Response.json({[u.pathname.endsWith('/positions')?'market_positions':u.pathname.split('/').at(-1)!]:[],cursor:''});
 }catch{errors++;throw Error('unexpected_offline_request');}
};
const proof=async()=>{
 let captures=0;
 const p=await inspectOwnerSignedExchangeReleaseProof(owner,{db,material:async()=>creds,captureMaintenanceFlat:()=>{captures++}});
 return {ok:p.ok,reason:p.reason,captures};
};

const seen:string[]=[];
const scope=()=>({account,owner_id:owner,fingerprint:fp,created_ms:String(Date.now())});
const pass=(caseId:string)=>{seen.push(caseId)};
const run=async(name:string,fn:()=>Promise<any>)=>{
 const start=Date.now(),n=calls;
 const p=await withObserverQuota(db,scope(),fn);
 assert.equal(p.ok,true,typeof p.reason==='string'?p.reason:'feed');
 if(fn===proof)assert.equal(p.captures,1);
 assert.equal(calls-n,7);assert.equal(errors,0);pass(name);
 console.log(JSON.stringify({scenario:name,verifiedMockGets:calls-n,elapsedMs:Date.now()-start}));
};
assert.throws(()=>ambient.query, /ambient_db_forbidden/);
await assert.rejects(()=>reserveKalshiBalanceReadSlot(creds.keyId,owner),/renewal_quota_scope_refused/);
pass('ambient-and-outside-denied');
const inactive=await proof();
assert.equal(inactive.ok,false);assert.equal(inactive.captures,0);assert.equal(calls,0);pass('unbound-fails-before-get');
await run('signed-read-original',proof);
process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED='true';
process.env.STRATA_MEMBER_READ_BUDGET='experimental_v1';
await run('signed-read-member',proof);
await run('signed-bounded-owner-history',()=>readOwnerDischargeFeeds(owner,creds,Date.now()));
const cost=(await setup.query('SELECT count(*)::int n,sum(cost)::int total FROM private.local_budget_observations')).rows[0];
assert.deepEqual(cost,{n:7,total:120});pass('original-costs-6x10-and-60');
process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED='false';
process.env.STRATA_MEMBER_BUDGET_OWNER_ID=owner;
process.env.STRATA_MEMBER_BUDGET_ACCOUNT_ID=account;
process.env.STRATA_MEMBER_BUDGET_CONNECTION_ID=provider;
await run('signed-pilot-member',proof);
const q=async(sql:string,v:unknown[])=>quota.query(sql,v);
for(const [label,sql,v] of [
 ['arbitrary-query','SELECT 1',[]],
 ['wrong-signer',BALANCE_IDENTITY_RESERVATION_SQL,[hash('other')]],
 ['wrong-owner',BALANCE_RESERVATION_SQL,[hash('other')]],
 ['no-admission-before-balance',MEMBER_READ_ADMISSION_SQL,[account,owner,provider,fp,false,10]],
] as const){
 await assert.rejects(()=>withObserverQuota(db,scope(),()=>q(sql,[...v])),/renewal_quota_scope_refused/);
 pass(label);
}
const validSlot=()=>q(BALANCE_IDENTITY_RESERVATION_SQL,[fp]);
await withObserverQuota(db,scope(),async()=>{
 await validSlot();
 await assert.rejects(validSlot,/renewal_quota_scope_refused/);
 await assert.rejects(()=>q(MEMBER_READ_ADMISSION_SQL,[account,owner,provider,fp,false,1]),/renewal_quota_scope_refused/);
 await assert.rejects(()=>q(MEMBER_READ_BINDING_SQL,[account,randomUUID(),provider,fp]),/renewal_quota_scope_refused/);
 await assert.rejects(()=>withObserverQuota(db,scope(),validSlot),/renewal_quota_scope_refused/);
});
pass('one-slot-cost-owner-nesting');
await assert.rejects(()=>withObserverQuota(db,{...scope(),created_ms:String(Date.now()-5001)},validSlot),/renewal_quota_expired/);
pass('expired-before-read');
await db.query('BEGIN');
await assert.rejects(()=>withObserverQuota(db,scope(),validSlot),/renewal_quota_scope_refused/);
await db.query('ROLLBACK');
pass('transaction-refused');
let release!:()=>void;
const ready=new Promise<void>(r=>{release=r});
let late!:Promise<unknown>;
await withObserverQuota(db,scope(),async()=>{late=ready.then(validSlot)});
release();await assert.rejects(late,/renewal_quota_scope_refused/);pass('post-scope-refused');
const prior=calls;
await setup.query("UPDATE private.strata_kalshi_balance_read_slots SET next_slot_at=clock_timestamp()+interval '30 seconds'");
const saturated=await withObserverQuota(db,scope(),proof);
assert.equal(saturated.ok,false);assert.equal(saturated.captures,0);assert.equal(calls,prior);pass('saturation-before-get');
await setup.query('REVOKE INSERT ON private.strata_kalshi_balance_read_slots FROM maintenance_fixture');
const denied=await withObserverQuota(db,scope(),proof);
assert.equal(denied.ok,false);assert.equal(denied.captures,0);assert.equal(calls,prior);pass('missing-right-before-get');
await db.end();await setup.end();
console.log(JSON.stringify({passed:seen,total:seen.length,calls,errors,external:0,orders:0,tcp:false}));
