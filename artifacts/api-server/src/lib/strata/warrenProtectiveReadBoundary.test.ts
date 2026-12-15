import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Pool} from 'pg';
import {DirectEntrySource} from '../warren-runtime/v1/v13-production/directEntrySource';
import {WARREN_BOT} from '../warren-runtime/v1/strategies/warrenBotIdentity';
import {KalshiApiError} from '../kalshiAccountClient';
import {readOwnedProtectiveInventory,readOwnedKalshiFeeds,personalAccountSnapshot,type OwnedKalshiRead} from '../warren-runtime/v1/strata/personalExchangeRead';
import * as sharedBudget from './kalshiMemberReadBudget';
import * as warrenBudget from '../warren-runtime/v1/strata/kalshiMemberReadBudget';
import * as sharedLane from './boundedHistoryReadLane';
import * as warrenLane from '../warren-runtime/v1/strata/boundedHistoryReadLane';
import {boundedProtectiveHeldObservationDatabase,protectivePreparationDeadline} from '../warren-runtime/v1/strata/protectivePreparationDeadline';

const now=Date.parse('2026-12-15T09:18:00Z'),creds={keyId:'ephemeral-unit',privateKey:'never-signed-by-unit'};
const paths=['/portfolio/fills','/historical/fills','/portfolio/orders','/historical/orders','/portfolio/positions','/portfolio/settlements'].map(p=>'/trade-api/v2'+p);
const balance='/trade-api/v2/portfolio/balance';
const payload=(path:string)=>path===balance?{balance_dollars:'25.0000',subaccount:1,exchange_index:2}:
 {[path.endsWith('/positions')?'market_positions':path.split('/').at(-1)!]:[]};
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

test('protective inventory is six complete signed groups with original timestamp and NO cash field',async()=>{
 const calls:string[]=[];
 const r=await readOwnedProtectiveInventory(creds,now,async(c,path,query)=>{
  assert.equal(c,creds);assert.match(query!,/subaccount=1&exchange_index=2/);calls.push(path);return payload(path);
 });
 assert.equal(r.ok,true);assert.deepEqual(calls,paths);
 if(!r.ok)return;assert.equal(r.historicalCoverageComplete,true);assert.equal(r.observedAtMs,now);
 assert.equal('cashMicros' in r,false);
 assert.deepEqual(personalAccountSnapshot({subaccount:1,exchangeIndex:2,keyFingerprint:'a'.repeat(64)},r as OwnedKalshiRead,[]),
  {ok:false,reason:'personal_exchange_cash_unverified'});
});
test('financial preparation/reconciliation still obtains and validates the real balance first',async()=>{
 const calls:string[]=[];
 const r=await readOwnedKalshiFeeds(creds,now,async(_c,path)=>{calls.push(path);return payload(path);});
 assert.ok(r.ok);if(r.ok)assert.equal(r.cashMicros,'25000000');assert.deepEqual(calls,[balance,...paths]);
 for(const bad of [{},{balance_dollars:'garbage',subaccount:1,exchange_index:2},{balance_dollars:'25.00',subaccount:2,exchange_index:2}]){
  let reads=0;const result=await readOwnedKalshiFeeds(creds,now,async()=>{reads++;return bad;});
  assert.equal(result.ok,false);assert.equal(reads,1);
 }
});
test('protective inventory still refuses foreign scope, repeated/invalid cursors, gaps and 429 without retry',async()=>{
 for(const invalid of ['foreign','cursor','repeat','archive','429'] as const){
  let selected=0;
  const r=await readOwnedProtectiveInventory(creds,now,async(_c,path)=>{
   if(invalid==='archive'&&path===paths[1])throw new KalshiApiError('HTTP_ERROR',404);
   if(path===paths[0]){
    selected++;if(invalid==='429')throw new KalshiApiError('HTTP_ERROR',429);
    if(invalid==='cursor')return {fills:[],cursor:42};
    if(invalid==='repeat')return {fills:[],cursor:'same'};
    if(invalid==='foreign')return {fills:[{trade_id:'foreign',subaccount:2,exchange_index:2}]};
   }
   if(path===paths[4])return {market_positions:[{ticker:'KXBTC15M-TEST',position_fp:'2.00',subaccount:1,exchange_index:2}]};
   return payload(path);
  });
  assert.equal(r.ok,false,invalid);assert.equal(selected,invalid==='repeat'?2:1,invalid);
 }
});
test('bounded inventory drains fills before orders, retains the two-request legacy cap and cancels safely',async()=>{
 const old=process.env.STRATA_MEMBER_READ_BUDGET;delete process.env.STRATA_MEMBER_READ_BUDGET;
 try{
  let active=0,max=0,fillDone=0;
  const r=await readOwnedProtectiveInventory(creds,now,async(_c,path)=>{
   assert.notEqual(path,balance);active++;max=Math.max(max,active);
   if(path.endsWith('/orders'))assert.equal(fillDone,2);
   try{await delay(10);if(path.endsWith('/fills'))fillDone++;return payload(path);}finally{active--;}
  },{mode:'bounded_history_reads_v1'});
  assert.equal(r.ok,true);assert.equal(max,2);assert.equal(active,0);
  const c=new AbortController();c.abort();let reads=0;
  const stopped=await readOwnedProtectiveInventory(creds,now,async()=>{reads++;throw Error('must not start');},
    {mode:'bounded_history_reads_v1',signal:c.signal});
  assert.equal(stopped.ok,false);assert.equal(reads,0);
 }finally{if(old===undefined)delete process.env.STRATA_MEMBER_READ_BUDGET;else process.env.STRATA_MEMBER_READ_BUDGET=old;}
});
test('Warren and signer share the exact one-use member quota and concurrency capability stores',async()=>{
 assert.equal(warrenBudget.reserveMemberRead,sharedBudget.reserveMemberRead);
 assert.equal(warrenBudget.withMemberHistoryCredits,sharedBudget.withMemberHistoryCredits);
 assert.equal(warrenBudget.dispatchMemberRead,sharedBudget.dispatchMemberRead);
 assert.equal(warrenLane.inBoundedHistoryReadLane,sharedLane.inBoundedHistoryReadLane);
 const old=process.env.STRATA_MEMBER_READ_BUDGET,publicOld=process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED;
 process.env.STRATA_MEMBER_READ_BUDGET='experimental_v1';process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED='true';
 try{
  let charges=0,bindings=0,sends=0;
  const query:sharedBudget.MemberBudgetQuery=async(sql,args)=>{
   assert.equal(args[3],'a'.repeat(64));
   if(sql===sharedBudget.MEMBER_READ_ADMISSION_SQL){charges++;assert.equal(args[5],60);}
   else {assert.equal(sql,sharedBudget.MEMBER_READ_BINDING_SQL);bindings++;}
   return {rows:[{admitted:true,binding_verified:true,binding_token:'exact-owned-signer'}]};
  };
  await warrenBudget.withMemberHistoryCredits('a'.repeat(64),new AbortController().signal,async()=>{
   for(const path of paths){
    const suffix=path.endsWith('/positions')?'&settlement_status=all&count_filter=position%2Ctotal_traded':'';
    const ticket=await sharedBudget.reserveMemberRead(path,'a'.repeat(64),query,undefined,
     {host:'https://external-api.kalshi.com',query:'?limit=200&subaccount=1&exchange_index=2'+suffix});
    sharedBudget.dispatchMemberRead(ticket,()=>{sends++;});
    assert.throws(()=>warrenBudget.dispatchMemberRead(ticket,()=>{sends++;}),/ticket_invalid/);
   }
  },query);
  assert.equal(charges,1);assert.equal(bindings,6);assert.equal(sends,6);
 }finally{
  if(old===undefined)delete process.env.STRATA_MEMBER_READ_BUDGET;else process.env.STRATA_MEMBER_READ_BUDGET=old;
  if(publicOld===undefined)delete process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED;else process.env.STRATA_PUBLIC_SELF_SERVICE_ENABLED=publicOld;
 }
});
test('independent held SELECT avoids empty transactions; locked reads and journal commit keep verified receipts',async()=>{
 const statements:string[]=[],releases:boolean[]=[];let invalidSetup=false;
 const db={async connect(){return Object.assign(new EventEmitter(),{async query(sql:string){
  statements.push(sql);
  if(sql.startsWith('BEGIN;'))return (invalidSetup?[{command:'BEGIN'}]:[{command:'BEGIN'},{command:'SET'},{command:'SET'}]) as never;
  return {rows:[],command:sql==='COMMIT'?'COMMIT':sql==='ROLLBACK'?'ROLLBACK':'SELECT'};
 },release(error?:Error|boolean){releases.push(Boolean(error));}});}};
 const controller=new AbortController(),deadline=protectivePreparationDeadline(controller.signal);
 try{
  const view=boundedProtectiveHeldObservationDatabase(deadline,db as unknown as Parameters<typeof boundedProtectiveHeldObservationDatabase>[1]);
  await view.query('SELECT 1');assert.deepEqual(statements,['SELECT 1']);
  statements.length=0;await view.query('SELECT 1 FOR SHARE');
  assert.equal(statements.length,3);assert.ok(statements[0].startsWith('BEGIN; SET LOCAL statement_timeout='));
  assert.equal(statements[2],'ROLLBACK');
  statements.length=0;await view.query('INSERT INTO public.v13_production_observation(id,account_id,kind,payload,digest) VALUES($1,$2,$3,$4,$5)',['fixture','account','DIRECT_HELD_LIVE_V1','{}','digest']);
  assert.equal(statements.at(-1),'COMMIT');
  invalidSetup=true;statements.length=0;await assert.rejects(view.query('SELECT 1 FOR SHARE'),/setup_unverified/);
  assert.equal(statements.some(s=>s==='SELECT 1 FOR SHARE'),false);
  assert.throws(()=>view.query('UPDATE public.v13_production_account SET cash_micros=0'),/scope_(invalid|unverified)/);
 }finally{controller.abort();}
 assert.ok(releases.length>=4);
});


test('native progress heartbeat cannot revive expired work, bypass STOP/kill, or wait through a contested lease',async()=>{
 const url=process.env.V13_DISPOSABLE_DATABASE_URL;
 assert.match(url??'',/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(process.env.NODE_ENV,'test');
 const db=new Pool({connectionString:url}),tx=await db.connect(),peer=await db.connect();
 const oldSha=process.env.RAILWAY_GIT_COMMIT_SHA,oldBrti=process.env.STRATA_LIVE_BRTI_ENABLED;
 const owner='11111111-1111-4111-8111-111111111111',account='isolated-progress',sha='a'.repeat(40),fingerprint='b'.repeat(64);
 process.env.RAILWAY_GIT_COMMIT_SHA=sha;process.env.STRATA_LIVE_BRTI_ENABLED='false';
 const source=DirectEntrySource.marketObservation({accountId:account,ownerId:owner,
  worker:{holderId:'fixture-holder',fencingToken:'9',credentialFingerprint:fingerprint,releaseSha:sha}},{},WARREN_BOT);
 try{
  const target=(await tx.query("SELECT current_database() AS db,host(inet_server_addr()) AS host")).rows[0];
  assert.equal(target.db,new URL(url!).pathname.slice(1));assert.equal(target.host,'127.0.0.1');
  // The runner's disposable base schema is not the subject of this focused
  // native lock/predicate test. Full financial constraints are exercised by
  // the separately rebuilt complete-schema latency and recovery fixtures.
  await tx.query(`DROP TABLE IF EXISTS private.kalshi_account_worker_lease,
   public.v13_production_position,public.v13_production_intent,
   public.v13_production_account,public.live_execution_config CASCADE;
   CREATE SCHEMA IF NOT EXISTS private;
   CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,key_fingerprint text,
    commissioned boolean,execution_enabled boolean,kill_switch boolean,subaccount int,exchange_index int,owner_held_policy text);
   CREATE TABLE public.live_execution_config(id text PRIMARY KEY,live_execution_enabled boolean,manual_kill_switch boolean);
   CREATE TABLE public.v13_production_position(id text PRIMARY KEY,account_id text,quantity_hundredths bigint);
   CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,kind text,terminal boolean,decision jsonb);
   CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,
    holder_id text,fencing_token bigint,credential_fingerprint text,state text,account_kill boolean,arm_requested boolean,heartbeat_at timestamptz)`);
  await tx.query("INSERT INTO public.v13_production_account VALUES($1,$2,$3,true,true,false,1,2,null)",[account,owner,fingerprint]);
  await tx.query("INSERT INTO public.live_execution_config VALUES('singleton',true,false)");
  await tx.query("INSERT INTO public.v13_production_position VALUES('entry-parent',$1,100)",[account]);
  await tx.query("INSERT INTO public.v13_production_intent VALUES('entry-parent',$1,'ENTRY',true,$2)",[account,{source:{bot_strategy_id:WARREN_BOT}}]);
  await tx.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'fixture-holder',9,$3,'owned',false,false,clock_timestamp())",[account,owner,fingerprint]);
  const state=async()=> (await tx.query("SELECT state,arm_requested,account_kill,fencing_token::text,heartbeat_at FROM private.kalshi_account_worker_lease WHERE execution_account_id=$1",[account])).rows[0];
  await tx.query('BEGIN');await tx.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '1 second'");
  const before=await state();await source.recordHeldPreparationProgress(tx,'entry-parent');const after=await state();
  assert.ok(after.heartbeat_at>before.heartbeat_at);assert.equal(after.arm_requested,false,'STOP stays STOP');
  assert.equal(after.fencing_token,'9');assert.equal(after.account_kill,false);await tx.query('ROLLBACK');
  const refusals=[
   "UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '6 seconds'",
   "UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()+interval '1 second'",
   "UPDATE private.kalshi_account_worker_lease SET state='released'",
   "UPDATE private.kalshi_account_worker_lease SET account_kill=true",
   "UPDATE private.kalshi_account_worker_lease SET fencing_token=10",
   "UPDATE private.kalshi_account_worker_lease SET owner_user_id='22222222-2222-4222-8222-222222222222'",
   "UPDATE public.v13_production_account SET kill_switch=true",
   "UPDATE public.live_execution_config SET manual_kill_switch=true",
   "UPDATE public.v13_production_position SET quantity_hundredths=0",
   "UPDATE public.v13_production_intent SET decision='{}'::jsonb",
  ];
  for(const sql of refusals){
   await tx.query('BEGIN');await tx.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()");
   await tx.query(sql);const prior=await state();
   await assert.rejects(source.recordHeldPreparationProgress(tx,'entry-parent'),/warren_protective_progress_/);
   assert.deepEqual(await state(),prior,sql);await tx.query('ROLLBACK');
  }
  // Age only by real elapsed time AFTER the exact row lock has been acquired.
  await tx.query('BEGIN');await tx.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()-interval '4 seconds'");
  const prior=await state();let locked=false;
  const delayed={query:async(sql:string,args?:unknown[])=>{
   const result=await tx.query(sql,args);
   if(sql.endsWith('FOR UPDATE NOWAIT')){assert.equal(result.rows.length,1);locked=true;await delay(1100);}
   return result;
  }};
  await assert.rejects(source.recordHeldPreparationProgress(delayed as unknown as Parameters<typeof source.recordHeldPreparationProgress>[0],'entry-parent'),/expired_or_changed/);
  assert.equal(locked,true);assert.deepEqual(await state(),prior);await tx.query('ROLLBACK');
  await tx.query("UPDATE private.kalshi_account_worker_lease SET heartbeat_at=clock_timestamp()");
  await peer.query('BEGIN');await peer.query("SELECT execution_account_id FROM private.kalshi_account_worker_lease FOR SHARE");
  await tx.query('BEGIN');await assert.rejects(source.recordHeldPreparationProgress(tx,'entry-parent'),{code:'55P03'});
  await tx.query('ROLLBACK');await peer.query('ROLLBACK');
 }finally{
  await tx.query('ROLLBACK').catch(()=>{});await peer.query('ROLLBACK').catch(()=>{});tx.release();peer.release();await db.end();
  if(oldSha===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;else process.env.RAILWAY_GIT_COMMIT_SHA=oldSha;
  if(oldBrti===undefined)delete process.env.STRATA_LIVE_BRTI_ENABLED;else process.env.STRATA_LIVE_BRTI_ENABLED=oldBrti;
 }
});
