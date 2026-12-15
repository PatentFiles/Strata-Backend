import {prepareOwnerCashTransferLock,OWNER_CASH_TRANSFER_LOCK_CONFIRM} from './ownerCashTransferLock';
import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import {randomUUID,generateKeyPairSync,verify,constants} from 'node:crypto';
import {pool,type Pool} from '@workspace/db';
import {installFullRecoverySchema} from './ownerUnknownRecoverySchema.fixture';
import {installCombinedPlatformShape} from './restrictedCombinedRuntime.fixture';
import {dedicatedSignerFingerprint} from './commissioning';
import {ProductionLedger,type Account} from '../v13-production/ledger';
import {sweepAvailability,quoteManualSweep,confirmManualSweep,reconcileManualSweep,CASHIER_SWEEP_CONFIRMATION} from './manualProfitWithdrawals';
import {prepareOwnerTopup,executeOwnerTopup,reconcileOwnerTopup,ownerTopupStatus,OWNER_TOPUP_CONFIRM} from './ownerVariableTopup';
import {readOwnerTopupPrepareReadiness} from './ownerTopupPrepareReadiness';
import {saveAutoRule,readAutoRule,processAutoRule,AUTO_CONFIRMATION} from './autoProfitWithdrawals';
import {getScopedKalshiJson} from '../kalshiAccountClient';
import {closeVerifiedShardMaintenance,CLOSE_SHARD_ONLY} from './operatorShardMaintenanceRecovery';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url));
const Native=pool.constructor as new(o:{connectionString:string;max:number})=>Pool;
const setup=new Native({connectionString:url,max:1});
const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const account='cash-transfer-native',foreign='cash-transfer-foreign',hash='a'.repeat(64);
const pair=generateKeyPairSync('rsa',{modulusLength:2048});const privateKey=pair.privateKey.export({type:'pkcs8',format:'pem'}).toString();
const creds={keyId:'offline-cash-transfer-only',privateKey};const fp=dedicatedSignerFingerprint(creds.keyId,creds.privateKey)!;
let bot=100000000n,cashier=500000000n,primary=200000000n,postCount=0,ambiguous=false,badReceipt=false,omitShardClientId=false;
let shardProviderStatus:'complete'|'pending'|'failed'='complete';
const transfers=new Map<string,Record<string,unknown>>();
const usd=(x:bigint)=>String(x/1000000n)+'.'+String(x%1000000n).padStart(6,'0');
const get:typeof getScopedKalshiJson=async(c,path,query='')=>{
 assert.equal(c.keyId,creds.keyId);const q=new URLSearchParams(query);
 if(path.endsWith('/balance')){const sub=Number(q.get('subaccount')),index=Number(q.get('exchange_index'));assert.ok(sub===0||sub===1);assert.ok(index===0||index===2);return {subaccount:sub,exchange_index:index,balance_dollars:usd(sub===1?bot:index===2?primary:cashier),updated_ts:Math.floor(Date.now()/1000)};}
 if(path.includes('/intra_exchange_instance_transfers/')){const t=transfers.get(path.split('/').at(-1)!);assert.ok(t);const r:Record<string,unknown>={...t,...(badReceipt?{amount:'999.000000'}:{})};if(omitShardClientId)delete r.client_transfer_id;return {transfer:r};}
 if(path.endsWith('/subaccounts/transfers'))return {transfers:[...transfers.values()].filter(t=>t.kind==='bot').map(t=>({transfer_id:t.transfer_id,from_subaccount:0,to_subaccount:1,exchange_index:2,amount_cents:t.amountCents,created_ts:t.created_ts})),cursor:''};
 if(path.endsWith('/intra_exchange_instance_transfers'))return {transfers:[...transfers.values()],cursor:''};
 for(const kind of ['orders','fills','positions','settlements'])if(path.endsWith('/'+kind))return {[kind==='positions'?'market_positions':kind]:[],cursor:''};
 throw Error('unhandled_offline_provider_read:'+path);
};
function transfer(kind:'withdraw'|'bot'|'shard',amountCents:number,clientId?:string){
 postCount++;const n=BigInt(amountCents)*10000n,id='offline-transfer-'+randomUUID();
 // A failed or still-pending provider reply has not moved the shard cash.
 // These are signed, synthetic exchange fixtures, not actual funds.
 if(kind==='withdraw'){bot-=n;cashier+=n;}
 else if(kind==='bot'){primary-=n;bot+=n;}
 else if(shardProviderStatus==='complete'){cashier-=n;primary+=n;}
 transfers.set(id,{transfer_id:id,kind,amountCents,client_transfer_id:kind==='shard'?clientId:undefined,source:'event_contract',destination:'event_contract',source_exchange_shard:kind==='shard'?0:2,destination_exchange_shard:kind==='withdraw'?0:2,amount:usd(n),status:kind==='shard'?shardProviderStatus:'complete',created_ts:Math.floor(Date.now()/1000)});
 return id;
}
const post=async(_c:unknown,n:number)=>{const id=transfer('withdraw',n);if(ambiguous)throw Error('synthetic_response_lost_after_transfer');return {status:200,unreadable:false,transferId:id};};
const topupPost=async(_c:unknown,id:string,n:number,kind:'bot'|'shard')=>({status:200,body:{transfer_id:transfer(kind,n,id)},unreadable:false});
const originalFetch=globalThis.fetch;
function installTransport(){globalThis.fetch=async(input,init)=>{
 const u=new URL(String(input));assert.equal(u.origin,'https://external-api.kalshi.com');
 const headers=new Headers(init?.headers),method=init?.method??'GET',stamp=headers.get('KALSHI-ACCESS-TIMESTAMP')!;
 assert.equal(headers.get('KALSHI-ACCESS-KEY'),creds.keyId);
 assert.ok(verify('sha256',Buffer.from(stamp+method+u.pathname),{key:pair.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(headers.get('KALSHI-ACCESS-SIGNATURE')!,'base64')));
 if(method==='GET')return Response.json(await get(creds,u.pathname,u.search));
 assert.equal(method,'POST');assert.equal(u.pathname,'/trade-api/v2/portfolio/intra_exchange_instance_transfer');const body=JSON.parse(String(init?.body));
 assert.equal(body.source,'event_contract');assert.equal(body.destination,'event_contract');
 assert.ok(Number.isSafeInteger(body.amount)&&body.amount>0&&body.amount%100===0);
 const kind=body.source_subaccount===1?'withdraw':body.destination_subaccount===1?'bot':'shard';
 assert.equal(body.source_subaccount,kind==='withdraw'?1:0);assert.equal(body.destination_subaccount,kind==='bot'?1:0);
 assert.equal(body.source_exchange_shard,kind==='shard'?0:2);assert.equal(body.destination_exchange_shard,kind==='withdraw'?0:2);
 if(kind==='shard')assert.match(body.client_transfer_id,/^[a-f0-9-]{36}$/);else assert.equal(body.client_transfer_id,undefined);
 const id=transfer(kind,body.amount/100,body.client_transfer_id);if(ambiguous)throw Error('synthetic_response_lost_after_transfer');return Response.json({transfer_id:id});
};}
async function seed(){
 await setup.query('TRUNCATE public.v13_production_account,public.v13_live_money_policy,public.financial_accounts,auth.users,vault.secrets CASCADE');
 await setup.query('TRUNCATE vault.decrypted_secrets CASCADE');
 bot=100000000n;cashier=500000000n;primary=200000000n;postCount=0;ambiguous=false;badReceipt=false;omitShardClientId=false;shardProviderStatus='complete';transfers.clear();
 for(const [user,id] of [[owner,account],[other,foreign]]){
 const fa=randomUUID(),pc=randomUUID(),secret=randomUUID();await setup.query('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES($1,$2,now())',[user,user+'@example.invalid']);
 await setup.query('INSERT INTO vault.secrets(id) VALUES($1)',[secret]);await setup.query('INSERT INTO vault.decrypted_secrets VALUES($1,$2)',[secret,JSON.stringify({api_key_id:creds.keyId,private_key:privateKey})]);
 await setup.query("INSERT INTO public.financial_accounts(id,user_id,provider) VALUES($1,$2,'kalshi')",[fa,user]);await setup.query('INSERT INTO private.provider_connections(id,financial_account_id) VALUES($1,$2)',[pc,fa]);
 await setup.query("INSERT INTO private.kalshi_connection_credentials(id,owner_user_id,financial_account_id,provider_connection_id,role,vault_secret_id,key_fingerprint,verified_at,verification_reason) VALUES($1,$2,$3,$4,'account_setup_execution',$5,$6,now(),'credential_verified')",[randomUUID(),user,fa,pc,secret,fp]);
 await setup.query('INSERT INTO public.v13_production_account(id,owner_user_id,kalshi_connection_id,subaccount,exchange_index,key_fingerprint,cash_micros,initial_cash_micros,reserved_micros) VALUES($1,$2,$3,1,2,$4,100000000,100000000,0)',[id,user,fa,fp]);
 await setup.query(`INSERT INTO public.v13_live_money_policy(id,version,state,execution_account_id,created_by,approved_by,approved_at,policy_hash,capital_limit_cents,max_entry_stake_cents,max_entry_all_in_cents,max_daily_loss_cents,max_total_loss_cents,max_quote_age_ms,max_fee_evidence_age_ms,champion_selection_review_id,champion_selection_evidence_hash,champion_selected_by,champion_selected_at,fee_policy_version,fee_source_url,fee_formula_version)
 VALUES($1,1,'APPROVED',$2,$3,$3,now(),$4,2500,500,625,1000,1500,5000,5000,'offline-review',$4,$3,now(),'strata_api_fee_source_signed_review_v2','strata-api-reviewed://kxbtc15m/55555555-5555-4555-8555-555555555555','standard-quadratic-0.07-v1')`,['policy-'+id,id,user,hash]);
 await setup.query('UPDATE public.v13_production_account SET policy_id=$2,commissioning_digest=$3,minimum_exit_micros=400000,fee_artifact_digest=$3,commissioned=true,cash_precision_verified=true,execution_enabled=false,kill_switch=true,reconciled_at=now() WHERE id=$1',[id,'policy-'+id,hash]);
 await setup.query('INSERT INTO public.strata_configured_stake(id,execution_account_id,configured_stake_cents,revision,updated_at) VALUES($1,$1,500,1,now())',[id]);
 }
}
async function read(){const a=(await setup.query('SELECT * FROM public.v13_production_account WHERE id=$1',[account])).rows[0] as Account;const tx=await pool.connect();try{await new ProductionLedger(pool,account).assertConservation(tx,a);}finally{tx.release();}return a;}
async function quote(amount=7500){const q=await quoteManualSweep(owner,{amountCents:amount,minimumRetainedCents:0},get);assert.equal(q.ok,true,JSON.stringify(q));assert.ok(q.id);return q;}
async function send(id:string){return confirmManualSweep(owner,{quoteId:id,confirmation:CASHIER_SWEEP_CONFIRMATION},get,post as never);}
test('real-schema owner cash movement: floor, one-use sends, exact receipts, ledger and tenant isolation',async t=>{
 try{
 await installFullRecoverySchema(setup);await installCombinedPlatformShape(setup);await setup.query('ALTER TABLE auth.users ADD COLUMN banned_until timestamptz');
 // The complete recovery migration manifest includes the terminal-failure schema.
 for(const file of ['lib/db/owner-self-release/001_explicit_owner_authority.sql','lib/db/owner-self-release/002_owner_standing_fee_v1.sql','docs/durable-fee/schema.sql','lib/db/owner-self-release/005_durable_fee_release_authorization.sql','lib/db/owner-self-release/006_capital_credit_repair.sql','lib/db/owner-self-release/007_platform_uploaded_fee_schedule.sql','lib/db/owner-self-release/008_terminal_lease_fee_renewal.sql','docs/member-read-budget/schema.sql'])await setup.query(readFileSync('../../'+file,'utf8'));
 await setup.query(`CREATE ROLE strata_paper_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE FUNCTION public.register_kalshi_credential(uuid,uuid,text,text,text) RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'registration_outside_cash_transfer_fixture'; END $$; CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'credential_creation_outside_cash_transfer_fixture'; END $$;`);
 for(const name of ['20261125183143_audit_runtime_least_privilege.sql','20261125205247_owner_arm_preparation.sql','20261126004500_economic_settlement_receipt.sql','20261126113609_economic_exit_obligation_discharge.sql','20261126183644_owner_cash_flow_accounting.sql','20261212170852_owner_arm_effective_stake_range.sql','20261212171806_owner_topup_deficit_leg_cents.sql'])await setup.query(readFileSync('../../supabase/migrations/'+name,'utf8'));
 await setup.query('CREATE ROLE cash_runtime_test LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;GRANT strata_api_runtime TO cash_runtime_test');
 const runtimeUrl=new URL(url!);runtimeUrl.username='cash_runtime_test';const runtime=new Native({connectionString:runtimeUrl.href,max:5});
 await pool.end();pool.query=runtime.query.bind(runtime) as typeof pool.query;pool.connect=runtime.connect.bind(runtime) as typeof pool.connect;pool.end=runtime.end.bind(runtime);
 assert.equal((await pool.query('SELECT current_user AS name')).rows[0].name,'cash_runtime_test');
 Object.assign(process.env,{STRATA_OWNER_CASH_TRANSFERS_V1_ENABLED:'true',STRATA_MANUAL_WITHDRAWALS_ENABLED:'true',STRATA_WITHDRAWAL_ROUTING_VERIFIED:'true',STRATA_OWNER_VARIABLE_TOPUP_POST_ENABLED:'true',STRATA_AUTOMATIC_WITHDRAWALS_ENABLED:'true',KALSHI_API_ENVIRONMENT:'production'});
 installTransport();
 await t.test('owner funding lock is stopped-only, idempotent and preserves money, policy and foreign accounts',async()=>{
  await seed();
  const body={confirmation:OWNER_CASH_TRANSFER_LOCK_CONFIRM};
  // Model the actual post-STOP state: released worker but execution eligibility
  // is still enabled. This caused the disabled top-up control in production.
  await setup.query(`UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1`,[account]);
  await setup.query(`INSERT INTO private.kalshi_account_worker_lease
   (execution_account_id,owner_user_id,financial_account_id,provider_connection_id,holder_id,fencing_token,
    state,heartbeat_at,released_at,account_kill,arm_requested,credential_fingerprint,vault_secret_id)
   SELECT a.id,a.owner_user_id,a.kalshi_connection_id,c.provider_connection_id,'funding-fixture',1,
    'released',now(),now(),false,false,c.key_fingerprint,c.vault_secret_id
   FROM public.v13_production_account a JOIN private.kalshi_connection_credentials c ON c.financial_account_id=a.kalshi_connection_id
   WHERE a.id=$1`,[account]);
  const before=await read();const foreignBefore=(await setup.query('SELECT * FROM public.v13_production_account WHERE id=$1',[foreign])).rows[0];
  assert.equal((await prepareOwnerCashTransferLock(owner,{...body,accountId:foreign},pool as never)).ok,false);
  assert.equal((await prepareOwnerCashTransferLock(owner,body,pool as never,()=>true)).ok,false,'scheduled protective task is never killed');
  await setup.query("UPDATE private.kalshi_account_worker_lease SET state='owned',released_at=NULL,arm_requested=true WHERE execution_account_id=$1",[account]);
  assert.equal((await prepareOwnerCashTransferLock(owner,body,pool as never)).reason,'funding_stop_required');
  await setup.query("UPDATE private.kalshi_account_worker_lease SET state='released',released_at=now(),arm_requested=false WHERE execution_account_id=$1",[account]);
  await setup.query("UPDATE public.v13_production_account SET blocked_reason='operator_review' WHERE id=$1",[account]);
  assert.equal((await prepareOwnerCashTransferLock(owner,body,pool as never)).reason,'funding_hold_or_reserve_present');
  await setup.query('UPDATE public.v13_production_account SET blocked_reason=NULL WHERE id=$1',[account]);
  const [one,two]=await Promise.all([prepareOwnerCashTransferLock(owner,body,pool as never),prepareOwnerCashTransferLock(owner,body,pool as never)]);
  assert.equal(one.ok,true,JSON.stringify(one));assert.equal(two.ok,true,JSON.stringify(two));
  const after=await read();
  for(const key of ['cash_micros','initial_cash_micros','net_funding_micros','reserved_micros','policy_id','fee_artifact_digest','minimum_exit_micros'])
   assert.equal(after[key as keyof Account],before[key as keyof Account],key);
  assert.equal(after.execution_enabled,false);assert.equal(after.kill_switch,true);
  assert.equal(BigInt((after as Account&{owner_control_epoch:string}).owner_control_epoch),BigInt((before as Account&{owner_control_epoch:string}).owner_control_epoch)+1n);
  assert.equal((await setup.query("SELECT count(*)::int n FROM public.v13_production_observation WHERE account_id=$1 AND kind='OWNER_CASH_TRANSFER_LOCK'",[account])).rows[0].n,1);
  assert.deepEqual((await setup.query('SELECT * FROM public.v13_production_account WHERE id=$1',[foreign])).rows[0],foreignBefore);
  assert.equal(postCount,0);assert.equal((await readOwnerTopupPrepareReadiness(pool as never,owner)).locallyEligible,true);
  // The requested $75 is still ONLY prepared. Consent and a separate one-shot
  // exchange submission are necessary; the lock alone moves nothing.
  const plan=await prepareOwnerTopup(pool as never,owner,7500,{get});assert.equal(plan.ok,true,JSON.stringify(plan));
  assert.equal(plan.totalAmountCents,7500);assert.equal(plan.transferAttempted,false);assert.equal(postCount,0);
 });
 await t.test('owner-scoped funding preflight explains stops and preserves a zero-transfer boundary',async()=>{
 await seed();
 const ready=await readOwnerTopupPrepareReadiness(pool as never,owner);
 assert.equal(ready.locallyEligible,true,JSON.stringify(ready));
 assert.equal(ready.providerCashVerified,false);
 assert.equal(ready.transferAttempted,false);
 await setup.query('UPDATE public.v13_production_account SET execution_enabled=true,kill_switch=false WHERE id=$1',[account]);
 const running=await readOwnerTopupPrepareReadiness(pool as never,owner);
 assert.deepEqual(running.blockers,['topup_execution_must_be_disabled','topup_kill_switch_required']);
 await setup.query('UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE id=$1',[account]);
 await setup.query('UPDATE public.v13_production_account SET commissioned=false WHERE id=$1',[foreign]);
 const otherState=await readOwnerTopupPrepareReadiness(pool as never,other);
 assert.deepEqual(otherState.blockers,['topup_account_not_commissioned']);
 assert.equal((await readOwnerTopupPrepareReadiness(pool as never,owner)).locallyEligible,true);
 assert.equal(postCount,0);
 });
 await t.test('cash remains visible with trading safety lock off; no transfer is authorized by display',async()=>{
 await seed();await setup.query('UPDATE public.v13_production_account SET kill_switch=false,execution_enabled=true WHERE id=$1',[account]);
 const r=await sweepAvailability(owner,0,get);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.botCashCents,10000);assert.equal(r.requiredCapitalCents,0);assert.equal(r.maximumCents,10000);assert.equal(r.transferEligible,false);
 assert.equal((await quoteManualSweep(owner,{amountCents:100,minimumRetainedCents:0},get)).ok,false);assert.equal(postCount,0);
 });
 await t.test('manual withdrawal sends once to cashier, retains $25 and preserves original funding and P&L',async()=>{
 await seed();const q=await quote();const results=await Promise.all([send(q.id!),send(q.id!)]);assert.equal(postCount,1);assert.ok(results.some(r=>r.state==='pending'),JSON.stringify(results));
 assert.equal((await reconcileManualSweep(other,q.id!,get)).ok,false);
 badReceipt=true;assert.equal((await reconcileManualSweep(owner,q.id!,get)).ok,false);assert.equal((await read()).cash_micros,'100000000');badReceipt=false;
 const r=await reconcileManualSweep(owner,q.id!,get);assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.state,'completed');assert.equal((await reconcileManualSweep(owner,q.id!,get)).ok,true);
 const a=await read();assert.equal(a.cash_micros,'25000000');assert.equal(a.initial_cash_micros,'100000000');assert.equal(a.net_funding_micros,'-75000000');assert.equal(a.kill_switch,true);assert.equal(a.execution_enabled,false);
 assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);assert.equal((await setup.query('SELECT count(*)::int n FROM private.strata_owner_cash_flow_receipt')).rows[0].n,1);
 assert.equal((await send(q.id!)).ok,false);assert.equal(postCount,1);
 });
 await t.test('stopped manual withdrawal may return all $100, preserving immutable ledger and preventing double send',async()=>{
   await seed();
   const available=await sweepAvailability(owner,0,get);
   assert.equal(available.ok,true,JSON.stringify(available));
   assert.equal(available.maximumCents,10000);
   assert.equal(available.requiredCapitalCents,0);
   const quoteAll=await quote(10000);
   const sent=await send(quoteAll.id!);
   assert.ok(sent.state==='pending'||sent.state==='uncertain',JSON.stringify(sent));
   assert.equal(postCount,1);
   const done=await reconcileManualSweep(owner,quoteAll.id!,get);
   assert.equal(done.ok,true,JSON.stringify(done));
   assert.equal(done.state,'completed');
   const after=await read();
   assert.equal(after.cash_micros,'0');
   assert.equal(after.net_funding_micros,'-100000000');
   assert.equal(after.initial_cash_micros,'100000000');
   assert.equal(after.kill_switch,true);
   assert.equal(after.execution_enabled,false);
   assert.equal((await send(quoteAll.id!)).ok,false);
   assert.equal(postCount,1);
   assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);
 });

 for(const requested of [15000,20000,80000])await t.test(`real restricted-role $800 balance -> $${requested/100} withdrawal; signed wire, reconciliation and zero duplicate`,async()=>{
  await seed();bot=800000000n;
  await setup.query('UPDATE public.v13_production_account SET cash_micros=$2,initial_cash_micros=$2 WHERE id=$1',[account,String(bot)]);
  const beforeForeign=(await setup.query('SELECT to_jsonb(a) AS a FROM public.v13_production_account a WHERE id=$1',[foreign])).rows;
  const q=await quote(requested);
  const sent=await confirmManualSweep(owner,{quoteId:q.id!,confirmation:CASHIER_SWEEP_CONFIRMATION},get);
  assert.equal(sent.state,'pending',JSON.stringify(sent));assert.equal(postCount,1);
  assert.equal((await confirmManualSweep(other,{quoteId:q.id!,confirmation:CASHIER_SWEEP_CONFIRMATION},get)).ok,false);
  assert.equal((await reconcileManualSweep(owner,q.id!,get)).state,'completed');
  const a=await read();assert.equal(a.cash_micros,String(800000000n-BigInt(requested)*10000n));
  assert.equal(a.initial_cash_micros,'800000000');assert.equal(a.net_funding_micros,String(-BigInt(requested)*10000n));
  assert.equal(a.kill_switch,true);assert.equal(a.execution_enabled,false);
  assert.equal((await confirmManualSweep(owner,{quoteId:q.id!,confirmation:CASHIER_SWEEP_CONFIRMATION},get)).ok,false);
  assert.equal(postCount,1);assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);
  assert.deepEqual((await setup.query('SELECT to_jsonb(a) AS a FROM public.v13_production_account a WHERE id=$1',[foreign])).rows,beforeForeign);
 });
 await t.test('all whole cents leaves sub-cent residue intact; emptied account can receive a new exact $100 top-up',async()=>{
  await seed();bot=800005100n;
  await setup.query('UPDATE public.v13_production_account SET cash_micros=$2,initial_cash_micros=$2 WHERE id=$1',[account,String(bot)]);
  const max=await sweepAvailability(owner,0,get);assert.equal(max.maximumCents,80000);
  const q=await quote(80000);await confirmManualSweep(owner,{quoteId:q.id!,confirmation:CASHIER_SWEEP_CONFIRMATION},get);
  assert.equal((await reconcileManualSweep(owner,q.id!,get)).state,'completed');assert.equal((await read()).cash_micros,'5100');
  const plan=await prepareOwnerTopup(pool as never,owner,10000,{get});assert.equal(plan.kind,'bot');
  const sent=await executeOwnerTopup(pool as never,owner,{attemptId:plan.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get});assert.equal(sent.transferAttempted,true);
  assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).state,'completed');assert.equal((await read()).cash_micros,'100005100');
  assert.equal(postCount,2);assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);
 });
 await t.test('split $500 cashier + $200 primary funds a $700 top-up through two exact independently confirmed signed legs',async()=>{
  await seed();const p=await prepareOwnerTopup(pool as never,owner,70000,{get});
  assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.kind,'shard');assert.equal(p.amountCents,50000);assert.equal(p.totalAmountCents,70000);
  assert.equal(postCount,0);assert.equal((await read()).cash_micros,'100000000');
  await assert.rejects(setup.query("UPDATE private.kalshi_owner_topup_legs SET state='claimed',attempted_at=now() WHERE id=$1",[p.attemptId]),/topup_exact_leg_release_required/,
    'old binary without exact-leg binding cannot send the parent amount during rollout or rollback');
  assert.equal((await ownerTopupStatus(pool as never,owner)).state,'prepared');
  const sent=await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get});assert.equal(sent.ok,true,JSON.stringify(sent));
  const next=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(next.kind,'bot');assert.equal(next.amountCents,70000);assert.equal(postCount,1);
  assert.equal((await read()).net_funding_micros,'0','first leg must never credit bot cash');
  assert.equal((await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get})).ok,false);
  await executeOwnerTopup(pool as never,owner,{attemptId:next.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get});
  const done=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(done.state,'completed',JSON.stringify(done));
  assert.equal((await read()).cash_micros,'800000000');assert.equal((await read()).net_funding_micros,'700000000');assert.equal(postCount,2);
  assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).state,'completed');assert.equal(postCount,2);
 });
 await t.test('one-cent shard deficit completes a $100 total top-up without requiring another dollar',async()=>{
  await seed();cashier=10000n;primary=99990000n;
  const p=await prepareOwnerTopup(pool as never,owner,10000,{get});assert.equal(p.ok,true);assert.equal(p.amountCents,1);assert.equal(p.totalAmountCents,10000);
  await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get});
  const next=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(next.amountCents,10000);
  await executeOwnerTopup(pool as never,owner,{attemptId:next.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get});
  assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).state,'completed');assert.equal((await read()).cash_micros,'200000000');assert.equal(postCount,2);
 });
 await t.test('saved stake/revision change invalidates a prior quote before any POST',async()=>{
 await seed();const q=await quote();await setup.query('UPDATE public.strata_configured_stake SET configured_stake_cents=2500,revision=revision+1 WHERE execution_account_id=$1',[account]);assert.equal((await send(q.id!)).ok,false);assert.equal(postCount,0);
 });
 await t.test('lost provider response remains uncertain and cannot be resent',async()=>{
 await seed();const q=await quote(100);ambiguous=true;const r=await send(q.id!);assert.equal(r.state,'uncertain');assert.equal((await send(q.id!)).ok,false);assert.equal(postCount,1);assert.equal((await read()).cash_micros,'100000000');assert.equal((await reconcileManualSweep(owner,q.id!,get)).ok,false);
 });
 await t.test('top-up credits receipt-backed net funding once, not profit, then supports another top-up',async()=>{
 await seed();const p=await prepareOwnerTopup(pool as never,owner,2500,{get});assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.kind,'bot');
 const r=await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});assert.equal(r.transferAttempted,true,JSON.stringify(r));
 const done=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(done.state,'completed',JSON.stringify(done));
 const a=await read();assert.equal(a.cash_micros,'125000000');assert.equal(a.initial_cash_micros,'100000000');assert.equal(a.net_funding_micros,'25000000');
 await reconcileOwnerTopup(pool as never,owner,{get});assert.equal((await read()).cash_micros,'125000000');assert.equal(postCount,1);
 assert.equal((await prepareOwnerTopup(pool as never,owner,1000,{get})).ok,true);
 });
 await t.test('cashier-to-bot funding keeps two separate consented legs and never books the intermediate primary move',async()=>{
 await seed();primary=0n;const p=await prepareOwnerTopup(pool as never,owner,2500,{get});assert.equal(p.kind,'shard');
 await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
 const next=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(next.kind,'bot',JSON.stringify(next));assert.equal(next.state,'prepared');assert.equal(postCount,1);assert.equal((await read()).net_funding_micros,'0');
 await executeOwnerTopup(pool as never,owner,{attemptId:next.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});const done=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(done.state,'completed',JSON.stringify(done));assert.equal(postCount,2);assert.equal((await read()).net_funding_micros,'25000000');
 });
 await t.test('one $5 Kalshi shard to bot and $5 bot back to primary: pending accepted, optional client ID, no duplicate POST, exact receipts',async()=>{
 await seed();primary=0n;
 const plan=await prepareOwnerTopup(pool as never,owner,500,{get});
 assert.equal(plan.ok,true,JSON.stringify(plan));assert.equal(plan.kind,'shard');
 const sent=await executeOwnerTopup(pool as never,owner,{attemptId:plan.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
 assert.equal(sent.ok,true,JSON.stringify(sent));
 assert.equal(sent.state,'uncertain');assert.equal(sent.reason,'topup_exchange_accepted_receipt_verification_pending');
 assert.equal(postCount,1);
 const status=await ownerTopupStatus(pool as never,owner);
 assert.equal(status.ok,false);assert.equal(status.state,'uncertain');
 assert.equal(status.transferAttempted,true);
 assert.equal((await read()).cash_micros,'100000000');
 omitShardClientId=true; // Allowed by Kalshi: client_transfer_id is optional in detail GET.
 const next=await reconcileOwnerTopup(pool as never,owner,{get});
 assert.equal(next.ok,true,JSON.stringify(next));
 assert.equal(next.kind,'bot');assert.equal(next.state,'prepared');assert.equal(next.transferAttempted,false);
 assert.equal(postCount,1);
 const duplicate=await executeOwnerTopup(pool as never,owner,{attemptId:plan.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
 assert.equal(duplicate.ok,false);assert.equal(postCount,1);
 const finalLeg=await executeOwnerTopup(pool as never,owner,{attemptId:next.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
 assert.equal(finalLeg.ok,true,JSON.stringify(finalLeg));assert.equal(postCount,2);
 const credited=await reconcileOwnerTopup(pool as never,owner,{get});
 assert.equal(credited.ok,true,JSON.stringify(credited));assert.equal(credited.state,'completed');
 assert.equal((await read()).cash_micros,'105000000');
 assert.equal((await read()).net_funding_micros,'5000000');
 assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).state,'completed');
 assert.equal(postCount,2);
 const refund=await quoteManualSweep(owner,{amountCents:500,minimumRetainedCents:0},get);
 assert.equal(refund.ok,true,JSON.stringify(refund));
 const withdraw=await confirmManualSweep(owner,{quoteId:refund.id!,confirmation:CASHIER_SWEEP_CONFIRMATION},get,post as never);
 assert.ok(['pending','uncertain'].includes(withdraw.state??''),JSON.stringify(withdraw));assert.equal(postCount,3);
 const returned=await reconcileManualSweep(owner,refund.id!,get);
 assert.equal(returned.ok,true,JSON.stringify(returned));assert.equal(returned.state,'completed');
 const accountAfter=await read();
 assert.equal(accountAfter.cash_micros,'100000000');
 assert.equal(accountAfter.net_funding_micros,'0');
 assert.equal(accountAfter.initial_cash_micros,'100000000');
 assert.equal(accountAfter.execution_enabled,false);
 assert.equal(accountAfter.kill_switch,true);
 assert.equal((await setup.query('SELECT count(*)::int n FROM private.strata_owner_cash_flow_receipt')).rows[0].n,2);
 assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);
 });
 await t.test('Kalshi pending shard receipt never moves a cent, releases a hold, or sends a second POST',async()=>{
  await seed();primary=0n;shardProviderStatus='pending';
  const prepared=await prepareOwnerTopup(pool as never,owner,500,{get});
  assert.equal(prepared.kind,'shard');
  const sent=await executeOwnerTopup(pool as never,owner,{attemptId:prepared.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
  assert.equal(sent.ok,true,JSON.stringify(sent));assert.equal(postCount,1);
  const pending=await reconcileOwnerTopup(pool as never,owner,{get});
  assert.equal(pending.reason,'shard_transfer_still_pending_at_kalshi');
  assert.equal(pending.state,'uncertain');
  const a=await read();
  assert.equal(a.blocked_reason,'owner_topup_maintenance');
  assert.equal(a.cash_micros,'100000000');
  assert.equal(a.initial_cash_micros,'100000000');
  assert.equal(a.net_funding_micros,'0');
  assert.equal((await executeOwnerTopup(pool as never,owner,{attemptId:prepared.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never})).ok,false);
  assert.equal(postCount,1);
 });
 await t.test('Kalshi terminal failed shard receipt + signed unchanged balances closes only that held plan',async()=>{
  await seed();primary=0n;shardProviderStatus='failed';
  const plan=await prepareOwnerTopup(pool as never,owner,500,{get});
  assert.equal(plan.ok,true,JSON.stringify(plan));
  await executeOwnerTopup(pool as never,owner,{attemptId:plan.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
  assert.equal(postCount,1);
  // A wrong provider amount with an otherwise failed status must NOT clear hold.
  badReceipt=true;
  const invalid=await reconcileOwnerTopup(pool as never,owner,{get});
  assert.equal(invalid.reason,'shard_specific_receipt_identity_unverified');
  assert.equal((await read()).blocked_reason,'owner_topup_maintenance');
  badReceipt=false;
  assert.equal((await reconcileOwnerTopup(pool as never,other,{get})).ok,false);
  const done=await reconcileOwnerTopup(pool as never,owner,{get});
  assert.equal(done.ok,true,JSON.stringify(done));assert.equal(done.state,'failed');
  assert.equal(done.reason,'topup_provider_failed_signed_no_funds_moved');
  assert.equal((await ownerTopupStatus(pool as never,owner)).state,'failed');
  assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).state,'failed');
  const a=await read();
  assert.equal(a.blocked_reason,null);assert.equal(a.kill_switch,true);
  assert.equal(a.execution_enabled,false);assert.equal(a.cash_micros,'100000000');
  assert.equal(a.initial_cash_micros,'100000000');assert.equal(a.net_funding_micros,'0');
  assert.equal((await setup.query("SELECT state FROM private.kalshi_owner_topup_legs WHERE id=$1",[plan.attemptId])).rows[0].state,'failed');
  assert.equal((await setup.query("SELECT state FROM private.kalshi_owner_topups WHERE id=$1",[plan.planId])).rows[0].state,'failed');
  assert.equal((await setup.query("SELECT count(*)::int n FROM private.strata_owner_cash_flow_receipt")).rows[0].n,0);
  assert.equal((await setup.query("SELECT count(*)::int n FROM public.v13_production_event")).rows[0].n,0);
  assert.equal(postCount,1);
  // Newly prepared transfer is a DIFFERENT consent/ID; no auto transfer.
  assert.equal((await prepareOwnerTopup(pool as never,owner,500,{get})).state,'prepared');
  assert.equal(postCount,1);
 });
 const closeCase=async()=>{
  await seed();primary=0n;
  const p=await prepareOwnerTopup(pool as never,owner,500,{get});
  await executeOwnerTopup(pool as never,owner,{attemptId:p.attemptId,confirmation:OWNER_TOPUP_CONFIRM},{get,post:topupPost as never});
  cashier+=1120000n; // Independent source-account activity after the exact completed shard.
  const leg=(await setup.query('SELECT exchange_transfer_id FROM private.kalshi_owner_topup_legs WHERE id=$1',[p.attemptId])).rows[0];
  return {ownerId:owner,accountId:account,planId:p.planId!,attemptId:p.attemptId!,providerTransferId:leg.exchange_transfer_id,
   operator:'offline-authorized-operator',reason:'Cancel unfinished bot funding; preserve verified shard and all account history.',confirmation:CLOSE_SHARD_ONLY,apply:true};
 };
 await t.test('operator closes completed shard despite unrelated source drift, preserves cash/history and never sends again',async()=>{
  const input=await closeCase(),before=await read();
  const otherBefore=(await setup.query('SELECT * FROM public.v13_production_account WHERE id=$1',[foreign])).rows[0];
  assert.equal((await reconcileOwnerTopup(pool as never,owner,{get})).reason,'shard_complete_but_signed_cash_mismatch');
  const preview=await closeVerifiedShardMaintenance(pool,{...input,apply:false},get);
  assert.equal(preview.ok,true);assert.equal((await read()).blocked_reason,'owner_topup_maintenance');
  const result=await closeVerifiedShardMaintenance(pool,input,get);assert.equal(result.ok,true,JSON.stringify(result));
  const after=await read();assert.equal(after.blocked_reason,null);assert.equal(after.kill_switch,true);assert.equal(after.execution_enabled,false);
  for(const k of ['cash_micros','initial_cash_micros','net_funding_micros','policy_id','reserved_micros'] as const)assert.equal(after[k],before[k]);
  assert.equal((await setup.query('SELECT state FROM private.kalshi_owner_topups WHERE id=$1',[input.planId])).rows[0].state,'cancelled');
  assert.equal((await setup.query('SELECT state FROM private.kalshi_owner_topup_legs WHERE id=$1',[input.attemptId])).rows[0].state,'completed');
  assert.equal((await setup.query('SELECT count(*)::int n FROM private.kalshi_owner_topup_legs WHERE topup_id=$1',[input.planId])).rows[0].n,1);
  assert.equal((await setup.query('SELECT count(*)::int n FROM private.strata_owner_cash_flow_receipt')).rows[0].n,0);
  assert.equal((await setup.query('SELECT count(*)::int n FROM public.v13_production_event')).rows[0].n,0);
  assert.deepEqual((await setup.query('SELECT * FROM public.v13_production_account WHERE id=$1',[foreign])).rows[0],otherBefore);
  const replay=await closeVerifiedShardMaintenance(pool,input,get);assert.equal(replay.alreadyRecorded,true);assert.equal(postCount,1);
 });
 await t.test('operator recovery refuses wrong tenant, pending receipt, missing client ID and altered destination or bot cash',async()=>{
  const input=await closeCase();
  await assert.rejects(closeVerifiedShardMaintenance(pool,{...input,ownerId:other},get));
  await assert.rejects(closeVerifiedShardMaintenance(pool,{...input,confirmation:'wrong'},get));
  const r=transfers.get(input.providerTransferId)!;r.status='pending';
  await assert.rejects(closeVerifiedShardMaintenance(pool,input,get));r.status='complete';
  omitShardClientId=true;await assert.rejects(closeVerifiedShardMaintenance(pool,input,get));omitShardClientId=false;
  primary++;await assert.rejects(closeVerifiedShardMaintenance(pool,input,get));primary--;
  bot++;await assert.rejects(closeVerifiedShardMaintenance(pool,input,get));bot--;
  assert.equal((await read()).blocked_reason,'owner_topup_maintenance');assert.equal(postCount,1);
 });
 await t.test('operator recovery refuses any prepared next leg or independently observed bot transfer',async()=>{
  let input=await closeCase();
  cashier-=1120000n;const next=await reconcileOwnerTopup(pool as never,owner,{get});assert.equal(next.state,'prepared');
  await assert.rejects(closeVerifiedShardMaintenance(pool,input,get));assert.equal(postCount,1);
  input=await closeCase();
  const withHiddenTransfer:typeof get=async(c,p,q)=>p.endsWith('/subaccounts/transfers')
   ?{transfers:[{transfer_id:'independent-transfer',from_subaccount:0,to_subaccount:1,exchange_index:2,amount_cents:500,created_ts:Math.floor(Date.now()/1000)}],cursor:''}:get(c,p,q);
  await assert.rejects(closeVerifiedShardMaintenance(pool,input,withHiddenTransfer));
  assert.equal((await read()).blocked_reason,'owner_topup_maintenance');assert.equal(postCount,1);
 });
 await t.test('operator COMMIT interruption stays uncertain and receipt readback prevents double recovery',async()=>{
  const input=await closeCase();
  const interrupted={query:pool.query.bind(pool),connect:async()=>{
   const tx=await pool.connect();return {release:()=>tx.release(),query:async(sql:string,args?:unknown[])=>{
    const result=await tx.query(sql,args);if(sql==='COMMIT')throw Error('synthetic_commit_response_loss');return result;
   }};
  }} as unknown as Pool;
  const uncertain=await closeVerifiedShardMaintenance(interrupted,input,get);assert.equal(uncertain.ok,false);assert.equal(uncertain.uncertain,true);
  const readback=await closeVerifiedShardMaintenance(pool,input,get);assert.equal(readback.alreadyRecorded,true);assert.equal(postCount,1);
 });
 await t.test('automatic rule is opt-in; excess mode uses saved floor and rejects underfunded retention',async()=>{
 await seed();assert.equal((await readAutoRule(owner)).enabled,false);await processAutoRule(owner);assert.equal(postCount,0);
 const bad=await saveAutoRule(owner,{thresholdCents:3000,withdrawCents:1,minimumRetainedCents:0,enabled:true,expectedRevision:0,sweepMode:'excess',confirmation:AUTO_CONFIRMATION});assert.equal(bad.ok,false);
 const good=await saveAutoRule(owner,{thresholdCents:2600,withdrawCents:1,minimumRetainedCents:2500,enabled:true,expectedRevision:0,sweepMode:'excess',confirmation:AUTO_CONFIRMATION});assert.equal(good.ok,true,JSON.stringify(good));assert.equal(good.sweepMode,'excess');
 for(let n=0;n<5;n++)await processAutoRule(owner);
 assert.equal(postCount,1);const a=await read();assert.equal(a.cash_micros,'25000000');assert.equal(a.net_funding_micros,'-75000000');assert.equal(a.execution_enabled,false);assert.equal(a.kill_switch,true);
 });
 await t.test('runtime cannot edit receipts and browser/paper cannot read them',async()=>{
 await assert.rejects(pool.query('UPDATE private.strata_owner_cash_flow_receipt SET delta_micros=0'),{code:'42501'});
 await assert.rejects(pool.query('DELETE FROM private.strata_owner_cash_flow_receipt'),{code:'42501'});
 const rows=(await setup.query("SELECT has_table_privilege('anon','private.strata_owner_cash_flow_receipt','SELECT') a,has_table_privilege('authenticated','private.strata_owner_cash_flow_receipt','INSERT') b,has_table_privilege('strata_paper_runtime','private.strata_owner_cash_flow_receipt','SELECT') p")).rows[0];assert.deepEqual(rows,{a:false,b:false,p:false});
 });
 }finally{globalThis.fetch=originalFetch;await pool.end();await setup.end();}
});
