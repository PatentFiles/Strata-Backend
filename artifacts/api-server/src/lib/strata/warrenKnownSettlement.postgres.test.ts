import {OWNER_ARM_UNKNOWN_RECOVERY_CONFIRMATION} from './ownerArmUnknownRecovery';
import {createOwnerUnknownRecoveryService,OWNER_UNKNOWN_NEW_ATTEMPT_CONFIRMATION,OWNER_UNKNOWN_PROTECTION_ACKNOWLEDGMENT} from './ownerUnknownRecoveryService';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {pool,type Pool,type PoolClient} from '@workspace/db';
import {digest,type Request} from '../v13-production/types';
import {dedicatedSignerFingerprint} from './commissioning';
import {readOwnedKalshiFeeds,type OwnedKalshiRead} from './personalExchangeRead';
import {fenceOwnerUnknownForAccounting} from './ownerUnknownRecoveryFence';
import {createHeldUnknownAccountingRecovery} from './ownerUnknownRecoveryHeld';
import {OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION} from './ownerUnknownRecoveryPlan';
import {entryCashRiskFeeFixture} from '../v13-production/entryCashRisk.fixture';
import {decodePolicy} from '../v13-production/ledger';
import {computeV13LiveMoneyPolicyHash} from '../v13LiveMoneyRisk';
import {entryCashProof} from '../v13EntryCashRisk';

const url=process.env.V13_DISPOSABLE_DATABASE_URL;
assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),
 'only the canonical freshly-created disposable PostgreSQL destination is allowed');
const owner='11111111-1111-4111-8111-111111111111',target='22222222-2222-4222-8222-222222222222';
const connection='33333333-3333-4333-8333-333333333333',provider='44444444-4444-4444-8444-444444444444';
const account='unknown-recovery-synthetic';
const material={keyId:'synthetic-only',privateKey:generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}).toString()};
const fingerprint=dedicatedSignerFingerprint(material.keyId,material.privateKey)!;
// Keep the frozen V1 regression fixture statically IOC even as current V13
// gains a separately versioned V5 GTC request variant.
const request={market:'KXBTC15M-SYNTHETIC',side:'NO',action:'BUY',contracts:3,limitMicros:430000,
 timeInForce:'IOC',reduceOnly:false,clientOrderId:'synthetic-client'} satisfies Request;
const initial={ownerId:owner,targetIntentId:target,confirmation:OWNER_UNKNOWN_ACCOUNTING_CONFIRMATION};
const deferred=()=>{let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};};
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function reached(signal:Promise<void>,operation:Promise<unknown>){
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{await Promise.race([signal,operation.then(result=>{throw Error('recovery_completed_before_concurrency_hook: '+JSON.stringify(result));}),
  new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(Error('concurrency_hook_timeout')),5000);})]);}
 finally{if(timer)clearTimeout(timer);}
}

async function schema(){
 // The destination assertion above and canonical runner guarantee a new empty
 // isolated cluster. These minimal-schema fixtures do NOT qualify migrations.
 await pool.query(`DROP TABLE IF EXISTS public.v13_production_observation,public.v13_production_event,
  public.v13_production_position,public.v13_production_intent,public.v13_production_account,
  public.v13_live_money_policy CASCADE;
 CREATE SCHEMA IF NOT EXISTS private;
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,kalshi_connection_id uuid,
  policy_id text,subaccount bigint,exchange_index bigint,key_fingerprint text,revision bigint,
  cash_micros bigint,reserved_micros bigint,initial_cash_micros bigint,blocked_reason text,
  kill_switch boolean,execution_enabled boolean,commissioned boolean,cash_precision_verified boolean,
  reconciled_at timestamptz,evidence_digest text,owner_held_policy jsonb);
 CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text,created_by text,state text,policy_hash text);
 CREATE TABLE public.financial_accounts(id uuid PRIMARY KEY,user_id uuid,provider text);
 CREATE TABLE private.provider_connections(id uuid PRIMARY KEY,financial_account_id uuid);
 CREATE TABLE private.kalshi_connection_credentials(owner_user_id uuid,financial_account_id uuid,provider_connection_id uuid,
  role text,revoked_at timestamptz,verified_at timestamptz,verification_reason text,key_fingerprint text);
 CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,
  fencing_token bigint,credential_fingerprint text,account_kill boolean,arm_requested boolean,released_at timestamptz,heartbeat_at timestamptz);
 CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,evaluation_id text,direct_source_id text,crossing_key text,parent_id text,
  kind text,market text,side text,state text,request jsonb,decision jsonb,policy_hash text,fee_fingerprint text,
  capability_digest text,client_order_id text,exchange_order_id text,reserved_micros bigint,exit_fee_micros bigint,
  filled_hundredths bigint,terminal boolean,cancel_attempted boolean,dispatch_at timestamptz,created_at timestamptz);
 CREATE TABLE public.v13_production_position(id text PRIMARY KEY,account_id text,market text,side text,
  quantity_hundredths bigint,basis_micros bigint,realized_pnl_micros bigint);
 CREATE TABLE public.v13_production_event(account_id text,event_id text,intent_id text,kind text,digest text,payload jsonb,
  cash_delta_micros bigint,pnl_micros bigint,occurred_at timestamptz,UNIQUE(account_id,event_id));
 CREATE TABLE public.v13_production_observation(id text PRIMARY KEY,account_id text,kind text,payload jsonb,digest text,
  observed_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text REFERENCES public.v13_production_account(id),state text);
 CREATE TABLE private.strata_manual_profit_withdrawals(execution_account_id text REFERENCES public.v13_production_account(id),state text);
 CREATE TABLE private.strata_auto_withdrawal_maintenance(execution_account_id text REFERENCES public.v13_production_account(id),state text);
 CREATE TABLE private.kalshi_owner_topups(execution_account_id text REFERENCES public.v13_production_account(id),state text);
 CREATE TABLE private.kalshi_owner_pilot_transfers(execution_account_id text REFERENCES public.v13_production_account(id),state text);
 CREATE TABLE private.kalshi_owner_shard_allocations(execution_account_id text REFERENCES public.v13_production_account(id),state text);`);
}
async function reset(){
 await pool.query(`TRUNCATE public.v13_production_observation,public.v13_production_event,public.v13_production_position,
  public.v13_production_intent,public.v13_production_account,public.v13_live_money_policy,public.financial_accounts,
  private.provider_connections,private.kalshi_connection_credentials,private.kalshi_account_worker_lease,
  private.strata_emergency_exit_reservations,private.strata_manual_profit_withdrawals,private.strata_auto_withdrawal_maintenance,
  private.kalshi_owner_topups,private.kalshi_owner_pilot_transfers,private.kalshi_owner_shard_allocations;
 DROP TRIGGER IF EXISTS unknown_recovery_injected_fault ON public.v13_production_observation;`);
 const at=Date.now();
 // This minimal fixture represents the post-0046 projection, while all existing
 // UNKNOWN accounting cases remain historical evaluation-linked intents.
 await pool.query(`INSERT INTO public.v13_production_account VALUES($1,$2,$3,'synthetic-policy',1,2,$4,7,
  25000000,6000000,25000000,'personal_exchange_history_unreconciled',false,true,true,true,NULL,NULL)`,[account,owner,connection,fingerprint]);
 await pool.query(`INSERT INTO public.v13_live_money_policy VALUES('synthetic-policy',$1,$2,'APPROVED')`,[account,owner]);
 await pool.query('INSERT INTO public.financial_accounts VALUES($1,$2,\'kalshi\')',[connection,owner]);
 await pool.query('INSERT INTO private.provider_connections VALUES($1,$2)',[provider,connection]);
 await pool.query(`INSERT INTO private.kalshi_connection_credentials VALUES($1,$2,$3,'restricted_execution',NULL,now(),'credential_verified',$4)`,
  [owner,connection,provider,fingerprint]);
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'owned',7,$3,false,true,NULL,now()-interval '1 hour')`,[account,owner,fingerprint]);
 const decision={},policyHash='synthetic-policy-hash',fee='synthetic-fee';
 const capability=digest({id:target,request,decision,policyHash,fee});
 await pool.query(`INSERT INTO public.v13_production_intent(id,account_id,evaluation_id,crossing_key,parent_id,kind,market,side,state,
  request,decision,policy_hash,fee_fingerprint,capability_digest,client_order_id,exchange_order_id,reserved_micros,
  exit_fee_micros,filled_hundredths,terminal,cancel_attempted,dispatch_at,created_at)
  VALUES($1,$2,'synthetic-evaluation','synthetic-crossing',NULL,'ENTRY',$3,'NO','UNKNOWN',$4::jsonb,$5::jsonb,$6,$7,$8,$9,
   'synthetic-order',6000000,50000,0,false,false,$10,$10)`,
  [target,account,request.market,JSON.stringify(request),JSON.stringify(decision),policyHash,fee,capability,request.clientOrderId,new Date(at-100000)]);
 await pool.query(`INSERT INTO public.v13_production_position VALUES($1,$2,$3,'NO',0,0,0)`,[target,account,request.market]);
 return at;
}
async function frozenInput(){
 const result=await fenceOwnerUnknownForAccounting(initial,{db:pool,isScheduled:()=>false});
 assert.equal(result.ok,true,JSON.stringify(result));
 return {...initial,fenceReceiptId:result.attemptId!};
}
async function pinVersionedCashRisk(){
 const policyHash='a'.repeat(64),fee=entryCashRiskFeeFixture({now:Date.now(),market:request.market,side:'NO',price:.43,contracts:3,policyHash});
 const cashRisk=entryCashProof(fee,3,600);assert.ok(cashRisk);
 const decision={book:{fee},preflight:{cashRisk}},capability=digest({id:target,request,decision,policyHash,fee:fee.fingerprint});
 await pool.query(`UPDATE public.v13_production_intent SET decision=$2,policy_hash=$3,fee_fingerprint=$4,capability_digest=$5 WHERE id=$1`,
  [target,JSON.stringify(decision),policyHash,fee.fingerprint,capability]);
}
function raw(at:number,baseAt=Date.now()):OwnedKalshiRead{
 return {ok:true,historicalCoverageComplete:true,observedAtMs:at,cashMicros:'23720000',
  orders:[{order_id:'synthetic-order',client_order_id:request.clientOrderId,ticker:request.market,status:'executed',
   book_side:'ask',side:'no',action:'buy',yes_price_dollars:'0.5700',initial_count_fp:'3.00',fill_count_fp:'3.00'}],
  fills:[{trade_id:'synthetic-fill',order_id:'synthetic-order',ticker:request.market,count_fp:'3.00',
   yes_price_dollars:'0.5900',no_price_dollars:'0.4100',fee_cost:'0.0500',ts:Math.floor((baseAt-99000)/1000)}],
  positions:[],settlements:[{ticker:request.market,yes_count_fp:'0.00',no_count_fp:'3.00',market_result:'yes',revenue:0,
   settled_time:new Date(baseAt-50000).toISOString()}]};
}
function run(options:{db?:Pool;clock?:()=>number;mutate?:(r:OwnedKalshiRead)=>void;afterRead?:()=>Promise<void>}={}){
 let feeds=0,signers=0;
 const recover=createHeldUnknownAccountingRecovery({db:options.db??pool,now:options.clock??Date.now,isScheduled:()=>false,
  material:async()=>{signers++;return material;},readFeeds:async(creds,at)=>{
   const f=raw(at);options.mutate?.(f);
   const result=await readOwnedKalshiFeeds(creds,at,async(_material,path)=>{
    feeds++;
    if(path.endsWith('/balance'))return {balance_dollars:(Number(f.cashMicros)/1000000).toFixed(4),subaccount:1,exchange_index:2};
    if(path.includes('/historical/'))return {orders:[],fills:[],cursor:''};
    if(path.endsWith('/orders'))return {orders:f.orders,cursor:''};
    if(path.endsWith('/fills'))return {fills:f.fills,cursor:''};
    if(path.endsWith('/positions'))return {market_positions:f.positions,cursor:''};
    if(path.endsWith('/settlements'))return {settlements:f.settlements,cursor:''};
    throw Error('unexpected_provider_path');
   });
   if(result.ok)result.historicalCoverageComplete=f.historicalCoverageComplete;
   await options.afterRead?.();return result;
  }});
 return {recover,feeds:()=>feeds,signers:()=>signers};
}
async function state(){
 return {a:(await pool.query(`SELECT cash_micros::text,reserved_micros::text,revision::text,blocked_reason,
  kill_switch,execution_enabled FROM public.v13_production_account WHERE id=$1`,[account])).rows[0],
  i:(await pool.query(`SELECT state,terminal,reserved_micros::text,filled_hundredths::text FROM public.v13_production_intent WHERE id=$1`,[target])).rows[0],
  p:(await pool.query(`SELECT quantity_hundredths::text,basis_micros::text,realized_pnl_micros::text FROM public.v13_production_position WHERE id=$1`,[target])).rows[0],
  events:(await pool.query(`SELECT event_id,cash_delta_micros::text,pnl_micros::text,digest FROM public.v13_production_event ORDER BY event_id`)).rows,
  observations:(await pool.query(`SELECT id,kind,digest FROM public.v13_production_observation
   WHERE kind<>'OWNER_UNKNOWN_ACCOUNTING_ATTEMPT_STARTED' ORDER BY id`)).rows,
  lease:(await pool.query(`SELECT state,account_kill,arm_requested,fencing_token::text FROM private.kalshi_account_worker_lease`)).rows[0]};
}
function wrapped(hook:(sql:string,args:unknown[]|undefined,client:PoolClient,invoke:()=>Promise<unknown>)=>Promise<unknown>):Pool{
 return {query:pool.query.bind(pool),connect:async()=>{
  const client=await pool.connect();
  return new Proxy(client,{get(target,key){
   if(key==='query')return (sql:string,args?:unknown[])=>hook(sql,args,client,()=>client.query(sql,args));
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
 }} as unknown as Pool;
}
async function fault(kind:string,body="RAISE EXCEPTION 'synthetic_audit_failure';"){
 await pool.query(`CREATE OR REPLACE FUNCTION public.unknown_recovery_fault() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN IF NEW.kind='${kind}' THEN ${body} END IF; RETURN NEW; END $$;
 CREATE TRIGGER unknown_recovery_injected_fault BEFORE INSERT ON public.v13_production_observation
 FOR EACH ROW EXECUTE FUNCTION public.unknown_recovery_fault();`);
}


import {createKnownFilledSettlementService} from '../warren-runtime/v1/strata/knownFilledSettlementService';
import {KNOWN_SETTLEMENT_CONFIRM} from '../warren-runtime/v1/strata/knownFilledSettlementProof';
import {ProductionLedger as WarrenLedger} from '../warren-runtime/v1/v13-production/ledger';
import {personalAccountSnapshot as warrenSnapshot,readOwnedKalshiFeeds as warrenFeeds} from '../warren-runtime/v1/strata/personalExchangeRead';
const vault='55555555-5555-4555-8555-555555555555';
let baseAt=0;
async function knownSchema(){await schema();await pool.query(`
 ALTER TABLE public.v13_production_account ADD COLUMN owner_control_epoch bigint DEFAULT 1;
 ALTER TABLE private.kalshi_account_worker_lease ADD COLUMN holder_id text DEFAULT 'stopped-fixture',ADD COLUMN financial_account_id uuid,ADD COLUMN provider_connection_id uuid,ADD COLUMN vault_secret_id uuid;
 ALTER TABLE private.kalshi_connection_credentials ADD COLUMN id uuid DEFAULT gen_random_uuid(),ADD COLUMN vault_secret_id uuid;
 CREATE TABLE private.strata_owner_bot_selection(execution_account_id text PRIMARY KEY,owner_user_id uuid,bot_id text);
 CREATE TABLE private.strata_owner_arm_attempt(request_id uuid,execution_account_id text,control_epoch bigint,state text);`);}
async function feed(at:number,settled:boolean,win=false){const f=raw(at,baseAt);f.settlements=settled?f.settlements:[];
 if(!settled)f.positions=[{ticker:request.market,position_fp:'-3.00'}];
 if(win&&settled){(f.settlements[0] as Record<string,unknown>).market_result='no';(f.settlements[0] as Record<string,unknown>).revenue=300;f.cashMicros='26720000';}
 const r=await warrenFeeds(material,at,async(_creds,path)=>{
  if(path.endsWith('/balance'))return {balance_dollars:(Number(f.cashMicros)/1e6).toFixed(4),subaccount:1,exchange_index:2};
  if(path.includes('/historical/'))return {orders:[],fills:[],cursor:''};
  if(path.endsWith('/orders'))return {orders:f.orders,cursor:''};if(path.endsWith('/fills'))return {fills:f.fills,cursor:''};
  if(path.endsWith('/positions'))return {market_positions:f.positions,cursor:''};return {settlements:f.settlements,cursor:''};
 });assert.equal(r.ok,true);return r as OwnedKalshiRead;}
async function knownReset(){await reset();await pool.query('TRUNCATE private.strata_owner_bot_selection,private.strata_owner_arm_attempt');baseAt=Date.now();
 await pool.query(`UPDATE public.v13_production_account SET blocked_reason=NULL;
 UPDATE private.kalshi_account_worker_lease SET arm_requested=false;`);
 await pool.query('UPDATE private.kalshi_account_worker_lease SET financial_account_id=$1,provider_connection_id=$2,vault_secret_id=$3',[connection,provider,vault]);
 await pool.query('UPDATE private.kalshi_connection_credentials SET vault_secret_id=$1',[vault]);
 await pool.query(`UPDATE public.v13_live_money_policy SET policy_hash='synthetic-policy-hash'`);
 await pool.query(`INSERT INTO private.strata_owner_bot_selection VALUES($1,$2,'warren-buffett-delayed-cross-v1')`,[account,owner]);
 const f=await feed(Date.now(),false),s=warrenSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},f,[request]);assert.ok('identity' in s);
 await new WarrenLedger(pool,account).reconcile(s as never,'7',Date.now());
 const current=await state();assert.equal(current.i.state,'TERMINAL');assert.equal(current.p.quantity_hundredths,'300');return current;
}
function knownService(opts:{win?:boolean;active?:boolean;role?:string;db?:Pool;afterRead?:()=>Promise<void>;mutate?:(f:OwnedKalshiRead)=>void}={}){
 let signerReads=0;const service=createKnownFilledSettlementService({db:opts.db??pool,now:Date.now,runtimeRole:()=>opts.role??'WARREN',isScheduled:()=>opts.active??false,
 material:async()=>{signerReads++;return material;},readFeeds:async(_m,at)=>{const f=await feed(at,true,opts.win);opts.mutate?.(f);await opts.afterRead?.();return f;}});return {service,signerReads:()=>signerReads};
}
const confirm=(preview:Record<string,unknown>,id=randomUUID())=>({requestId:id,targetIntentId:target,previewDigest:preview.previewDigest,confirmation:KNOWN_SETTLEMENT_CONFIRM});
test('Warren terminal-fill settlement uses signed mapper, native ledger and exact stopped-owner transaction',async t=>{
 try{await knownSchema();
 for(const win of [false,true])await t.test('settled '+(win?'win':'loss')+' books once, releases exact reserve and remains stopped',async()=>{
  const before=await knownReset();const s=knownService({win}).service;const preview=await s.preview(owner);assert.equal(preview.ok,true,JSON.stringify(preview));
  assert.deepEqual(await state(),before,'preview is read only');const body=confirm(preview as unknown as Record<string,unknown>);const out=await s.apply(owner,body);
  assert.equal(out.ok,true,JSON.stringify(out));assert.equal(out.workerStarted,false);const after=await state();
  assert.equal(after.a.reserved_micros,'0');assert.equal(after.p.quantity_hundredths,'0');assert.equal(after.p.basis_micros,'0');
  assert.equal(after.a.cash_micros,win?'26720000':'23720000');assert.equal(after.a.kill_switch,true);assert.equal(after.a.execution_enabled,false);assert.equal(after.lease.state,'released');
  assert.equal(after.lease.fencing_token,'8');assert.equal(after.events.length,2);assert.equal(after.a.blocked_reason,null);
  assert.equal((await s.apply(owner,body)).ok,true);assert.deepEqual(await state(),after,'no repeated settlement or lease rotation');
 });
 for(const [name,sql] of [
  ['foreign bot',`UPDATE private.strata_owner_bot_selection SET bot_id='v13-champion-2-c52-confirm53'`],
  ['fresh worker',`UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()`],
  ['armed worker',`UPDATE private.kalshi_account_worker_lease SET arm_requested=true`],
  ['UNKNOWN',`UPDATE public.v13_production_intent SET state='UNKNOWN',terminal=false`],
  ['real freeze',`UPDATE public.v13_production_account SET blocked_reason='must-not-clear'`],
  ['funding',`INSERT INTO private.strata_manual_profit_withdrawals VALUES('unknown-recovery-synthetic','pending')`],
  ['new ARM',`INSERT INTO private.strata_owner_arm_attempt VALUES(gen_random_uuid(),'unknown-recovery-synthetic',1,'PREPARING')`],
 ])await t.test(name+' refuses before signer access and leaves records unchanged',async()=>{
  await knownReset();await pool.query(sql!);const before=await state(),s=knownService();const p=await s.service.preview(owner);assert.equal(p.ok,false);assert.equal(s.signerReads(),0);assert.deepEqual(await state(),before);
 });
 await t.test('wrong authenticated owner or runtime never reads credentials',async()=>{
  await knownReset();for(const s of [knownService({role:'CHAMPION'}),knownService({active:true})]){assert.equal((await s.service.preview(owner)).ok,false);assert.equal(s.signerReads(),0);}
  const s=knownService();assert.equal((await s.service.preview('66666666-6666-4666-8666-666666666666')).ok,false);assert.equal(s.signerReads(),0);
 });
 await t.test('missing settlement or contradictory cash cannot become flat',async()=>{
  for(const mutate of [(f:OwnedKalshiRead)=>{f.settlements=[];},(f:OwnedKalshiRead)=>{f.cashMicros='99000000';},(f:OwnedKalshiRead)=>{f.historicalCoverageComplete=false;}]){
   await knownReset();const before=await state();assert.equal((await knownService({mutate}).service.preview(owner)).ok,false);assert.deepEqual(await state(),before);
  }
 });
 await t.test('account changes during signed GET are refused without financial write',async()=>{
  await knownReset();const s=knownService({afterRead:async()=>{await pool.query('UPDATE public.v13_production_account SET revision=revision+1');}});
  const p=await s.service.preview(owner);assert.equal(p.ok,false);assert.match(p.reason,/scope_changed/);assert.equal((await state()).p.quantity_hundredths,'300');
 });
 await t.test('parallel attempts share the locked original state; only one settlement commits',async()=>{
  await knownReset();const s=knownService().service,p=await s.preview(owner);assert.equal(p.ok,true);const a=confirm(p as unknown as Record<string,unknown>),b=confirm(p as unknown as Record<string,unknown>);
  const out=await Promise.all([s.apply(owner,a),s.apply(owner,b)]);assert.equal(out.filter(r=>r.ok).length,1,JSON.stringify(out));assert.equal((await state()).events.length,2);
 });
 await t.test('versioned non-Direct entry and exit-loss envelope settles without deleting its risk proof',async()=>{
  await knownReset();await pinVersionedCashRisk();const fee=entryCashRiskFeeFixture({now:Date.now(),market:request.market,side:'NO',price:.43,contracts:3,policyHash:'a'.repeat(64)});
  const proof=entryCashProof(fee,3,600);assert.ok(proof);assert.equal(proof.version,'NON_DIRECT_CENT_FRAGMENTS_V1');
  await pool.query('UPDATE public.v13_production_intent SET reserved_micros=$1,exit_fee_micros=$1',[proof.exitLossMicros]);
  await pool.query('UPDATE public.v13_production_account SET reserved_micros=$1',[proof.exitLossMicros]);
  const before=(await pool.query('SELECT decision,fee_fingerprint,capability_digest FROM public.v13_production_intent')).rows;
  const normal=knownService().service,p=await normal.preview(owner);assert.equal(p.ok,true,JSON.stringify(p));
  const out=await normal.apply(owner,confirm(p as unknown as Record<string,unknown>));assert.equal(out.ok,true,JSON.stringify(out));
  assert.deepEqual((await pool.query('SELECT decision,fee_fingerprint,capability_digest FROM public.v13_production_intent')).rows,before);
  assert.equal((await state()).a.reserved_micros,'0');
 });
 await t.test('a canceled exact request cannot execute later; no order, money or lease changes',async()=>{
  await knownReset();const normal=knownService().service,p=await normal.preview(owner);assert.equal(p.ok,true);const body=confirm(p as unknown as Record<string,unknown>);
  const before=await state(),out=await normal.cancel(owner,{...body,confirmation:'CANCEL_ONLY_MY_KNOWN_WARREN_SETTLEMENT_REQUEST'});assert.equal(out.ok,true);assert.equal(out.status,'CANCELED');
  const after=await state();assert.deepEqual(after.a,before.a);assert.deepEqual(after.lease,before.lease);assert.deepEqual(after.events,before.events);
  assert.equal((await normal.apply(owner,body)).status,'CANCELED');assert.deepEqual(await state(),after);
  assert.equal((await normal.apply(owner,{...body,previewDigest:'f'.repeat(64)})).ok,false);
 });
 await t.test('audit insertion failure rolls back settlement, reserve and lease atomically',async()=>{
  await knownReset();const s=knownService().service,p=await s.preview(owner);assert.equal(p.ok,true);const body=confirm(p as unknown as Record<string,unknown>);const before=await state();
  await fault('WARREN_KNOWN_SETTLEMENT_RECOVERY');const out=await s.apply(owner,body);assert.equal(out.ok,false);assert.equal(out.status,'REFUSED');assert.deepEqual(await state(),before);
 });
 await t.test('existing verified economic exit history is preserved while a different known position settles',async()=>{
  const previous=process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='false';
  try{
   await knownReset();
   await pool.query(`ALTER TABLE private.strata_emergency_exit_reservations ADD COLUMN client_order_id text;
    CREATE TABLE private.strata_economic_exit_discharge(request_id uuid,execution_account_id text,owner_user_id uuid,
     exit_intent_id text,entry_intent_id text,reservation_id text,settlement_event_id text,settlement_digest text,
     booking_request_id text,booking_digest text,client_order_id text,exit_request jsonb,exit_capability_digest text,payload jsonb,payload_digest text);
    CREATE OR REPLACE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean LANGUAGE sql STABLE
     AS $$ SELECT $2='synthetic-old-exit' $$;`);
   const oldEntry=randomUUID(),oldExit=randomUUID(),market='KXBTC15M-HISTORICAL-SYNTHETIC';
   const oldRequest={...request,market,contracts:1,limitMicros:500000,clientOrderId:'synthetic-old-entry'};
   const oldOrder={order_id:'synthetic-old-order',client_order_id:oldRequest.clientOrderId,ticker:market,status:'executed',book_side:'ask',side:'no',action:'buy',yes_price_dollars:'0.5000',initial_count_fp:'1.00',fill_count_fp:'1.00'};
   const oldFill={trade_id:'synthetic-old-fill',order_id:oldOrder.order_id,ticker:market,count_fp:'1.00',yes_price_dollars:'0.500000',no_price_dollars:'0.500000',fee_cost:'0.010000',created_time:new Date(baseAt-500).toISOString()};
   const oldSettlement={ticker:market,market_result:'yes',yes_count_fp:'0.00',no_count_fp:'1.00',revenue:0,fee_cost:'0.010000',settled_time:new Date(baseAt-100).toISOString()};
   const append=(f:OwnedKalshiRead)=>{f.orders.push(oldOrder);f.fills.push(oldFill);f.settlements.push(oldSettlement);f.cashMicros='23210000';};
   await pool.query(`INSERT INTO public.v13_production_intent
    SELECT $1,account_id,'old-evaluation',direct_source_id,'old-crossing',NULL,'ENTRY',$2,side,'UNKNOWN',$3::jsonb,'{}'::jsonb,
    policy_hash,fee_fingerprint,$4,$5,'synthetic-old-order',1000000,0,0,false,false,$6,$6 FROM public.v13_production_intent WHERE id=$7`,
    [oldEntry,market,JSON.stringify(oldRequest),digest({id:oldEntry,request:oldRequest,decision:{},policyHash:'synthetic-policy-hash',fee:'synthetic-fee'}),oldRequest.clientOrderId,new Date(baseAt-1000),target]);
   await pool.query("INSERT INTO public.v13_production_position VALUES($1,$2,$3,'NO',0,0,0)",[oldEntry,account,market]);
   await pool.query('UPDATE public.v13_production_account SET reserved_micros=reserved_micros+1000000');
   const f=await feed(Date.now(),false);append(f);const snapshot=warrenSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:fingerprint},f,[request,oldRequest]);assert.ok('identity' in snapshot,JSON.stringify(snapshot));
   const revision=String((await state()).a.revision);await new WarrenLedger(pool,account).reconcile(snapshot as never,revision,Date.now());assert.equal((await state()).a.blocked_reason,null,JSON.stringify((await state()).a));
   const exitRequest={market,side:'NO',action:'SELL',quantityVersion:'EXIT_HUNDREDTHS_V1',quantityHundredths:'100',limitMicros:100000,reduceOnly:true,timeInForce:'IOC',clientOrderId:'synthetic-old-exit'};
   await pool.query(`INSERT INTO public.v13_production_intent SELECT $1,account_id,'old-exit-eval',direct_source_id,'old-exit-crossing',$2,'EXIT',market,side,'DISPATCHED',$3::jsonb,'{}'::jsonb,policy_hash,fee_fingerprint,'old-exit-capability',$4,NULL,0,0,0,false,false,$5,$5
    FROM public.v13_production_intent WHERE id=$2`,[oldExit,oldEntry,JSON.stringify(exitRequest),exitRequest.clientOrderId,new Date(baseAt-300)]);
   const settled=(snapshot as {settlements:Array<Record<string,unknown>>}).settlements.find(x=>x.market===market)!;
   const receiptId=randomUUID(),eventId='settlement:'+settled.id,settledDigest=digest(settled),booking=randomUUID();
   const payload={accountId:account,ownerId:owner,exitId:oldExit,parentId:oldEntry,reservationId:null,settlementEventId:eventId,settlementDigest:settledDigest,
    bookingRequestId:booking,bookingDigest:'b'.repeat(64),transportOutcome:'UNKNOWN',tradingAuthorized:false,exitRequest,exitCapabilityDigest:'old-exit-capability'};
   await pool.query(`INSERT INTO private.strata_economic_exit_discharge VALUES($1,$2,$3,$4,$5,NULL,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::jsonb,$14)`,
    [receiptId,account,owner,oldExit,oldEntry,eventId,settledDigest,booking,'b'.repeat(64),exitRequest.clientOrderId,JSON.stringify(exitRequest),'old-exit-capability',JSON.stringify(payload),digest(payload)]);
   process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED='true';
   const normal=knownService({mutate:append}).service,p=await normal.preview(owner);assert.equal(p.ok,true,JSON.stringify(p));
   const before=await state();
   await pool.query(`CREATE OR REPLACE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$`);
   assert.equal((await normal.apply(owner,confirm(p as unknown as Record<string,unknown>))).ok,false);assert.deepEqual(await state(),before,'revoked proof cannot release any cash');
   await pool.query(`CREATE OR REPLACE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT $2='synthetic-old-exit' $$`);
   const out=await normal.apply(owner,confirm(p as unknown as Record<string,unknown>));assert.equal(out.ok,true,JSON.stringify(out));
   assert.equal((await state()).a.cash_micros,'23210000');assert.equal((await state()).a.reserved_micros,'0');
   const old=(await pool.query('SELECT state,terminal,exchange_order_id,reserved_micros::text FROM public.v13_production_intent WHERE id=$1',[oldExit])).rows[0];
   assert.deepEqual(old,{state:'DISPATCHED',terminal:false,exchange_order_id:null,reserved_micros:'0'});
  }finally{if(previous===undefined)delete process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED;else process.env.STRATA_ECONOMIC_EXIT_FINALITY_ENABLED=previous;}
 });
 await t.test('lost COMMIT response is UNKNOWN and exact request readback proves the saved result',async()=>{
  await knownReset();const normal=knownService().service,p=await normal.preview(owner);assert.equal(p.ok,true);const body=confirm(p as unknown as Record<string,unknown>);
  const db=wrapped(async(sql,_args,_client,invoke)=>{const r=await invoke();if(sql==='COMMIT')throw Error('lost_commit_response');return r;});
  const out=await knownService({db}).service.apply(owner,body);assert.equal(out.ok,false);assert.equal(out.status,'UNKNOWN');const after=await state();
  assert.equal((await normal.outcome(owner,body.requestId)).ok,true);assert.equal((await normal.apply(owner,body)).ok,true);assert.deepEqual(await state(),after);
 });
 }finally{await pool.end();}
});
