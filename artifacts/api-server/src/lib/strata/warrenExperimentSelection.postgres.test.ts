import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {pool,type Pool} from '@workspace/db';
import {createWarrenExperimentService,readWarrenExperiment,WARREN_SELECTION_CONFIRMATION} from '../warren-runtime/v1/experiments/selection';
import {experimentDigest,WARREN_PROFILES} from '../warren-runtime/v1/experiments/profiles';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),'isolated PostgreSQL only');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333',W='warren-buffett-delayed-cross-v1',hash='a'.repeat(64);
async function schema(){await pool.query(`CREATE SCHEMA IF NOT EXISTS private; DROP TABLE IF EXISTS public.v13_production_observation,public.v13_production_position,public.v13_production_intent,public.v13_live_money_policy,public.v13_production_account CASCADE;
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,policy_id text,subaccount integer,exchange_index integer,reserved_micros bigint,blocked_reason text,owner_held_policy jsonb,cash_micros bigint,owner_control_epoch bigint DEFAULT 0);
 CREATE TABLE public.v13_live_money_policy(id text PRIMARY KEY,execution_account_id text,policy_hash text,state text);
 CREATE TABLE private.strata_owner_bot_selection(execution_account_id text PRIMARY KEY,owner_user_id uuid,bot_id text);
 CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text PRIMARY KEY,owner_user_id uuid,state text,arm_requested boolean);
 CREATE TABLE public.v13_production_position(id text PRIMARY KEY,account_id text,quantity_hundredths bigint);
 CREATE TABLE public.v13_production_intent(id text PRIMARY KEY,account_id text,terminal boolean);
 CREATE TABLE public.v13_production_observation(id uuid PRIMARY KEY,account_id text REFERENCES public.v13_production_account(id),kind text,payload jsonb,digest text,observed_at timestamptz DEFAULT clock_timestamp());`);}
async function reset(){await pool.query(`TRUNCATE public.v13_production_observation,public.v13_production_position,public.v13_production_intent,private.kalshi_account_worker_lease,private.strata_owner_bot_selection,public.v13_live_money_policy,public.v13_production_account CASCADE`);
 for(const [owner,account,bot] of [[A,'a',W],[B,'b',W],[C,'c','v13-champion-2-c52-confirm53']]){
 await pool.query("INSERT INTO public.v13_production_account VALUES($1,$2,$1,1,2,0,NULL,NULL,50000000,0)",[account,owner]);
 await pool.query("INSERT INTO public.v13_live_money_policy VALUES($1,$1,$2,'APPROVED')",[account,hash]);
 await pool.query('INSERT INTO private.strata_owner_bot_selection VALUES($1,$2,$3)',[account,owner,bot]);
 await pool.query("INSERT INTO private.kalshi_account_worker_lease VALUES($1,$2,'released',false)",[account,owner]);}}
const body=(profileId='persistent_exit_v1',expectedRevision=0)=>({requestId:randomUUID(),profileId,expectedProfileHash:experimentDigest(WARREN_PROFILES[profileId]),expectedRevision,expectedPolicyHash:hash,confirmation:WARREN_SELECTION_CONFIRMATION});
const service=(db=pool,role='WARREN',active=false)=>createWarrenExperimentService({db,isScheduled:()=>active,runtimeRole:()=>role,calibration:()=>null});
async function money(){return (await pool.query('SELECT id,cash_micros::text,reserved_micros::text,blocked_reason FROM public.v13_production_account ORDER BY id')).rows;}
test('Warren selection native ownership, immutability, isolation and concurrency',async t=>{
 try{await schema();
 await t.test('two owners choose independently; C52 cannot use Warren controls; no money changes',async()=>{
  await reset();const before=await money(),s=service();
  for(const [owner,id] of [[A,'a'],[B,'b']]){const request=body();const out=await s.select(owner,request);assert.equal(out.ok,true);assert.equal((await s.status(owner)).selected,'persistent_exit_v1');
   assert.equal((await readWarrenExperiment(pool,owner,id))?.selectionId,request.requestId);assert.equal(await readWarrenExperiment(pool,owner,id==='a'?'b':'a'),null);
   assert.equal((await s.select(owner,request)).ok,true);}
  await assert.rejects(s.select(C,body()),/warren_selected_owned_account/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.v13_production_observation')).rows[0].n,2);assert.deepEqual(await money(),before);
  assert.deepEqual((await pool.query('SELECT owner_control_epoch::int AS epoch FROM public.v13_production_account ORDER BY id')).rows,[{epoch:1},{epoch:1},{epoch:0}]);
 });
 for(const [name,sql] of [['reserve',"UPDATE public.v13_production_account SET reserved_micros=1 WHERE id='a'"],['hold',"UPDATE public.v13_production_account SET blocked_reason='genuine_hold' WHERE id='a'"],['position',"INSERT INTO public.v13_production_position VALUES('position','a',100)"],['order',"INSERT INTO public.v13_production_intent VALUES('intent','a',false)"],['lease',"UPDATE private.kalshi_account_worker_lease SET state='owned' WHERE execution_account_id='a'"],['armed',"UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='a'"]])
 await t.test(name+' cannot change an experiment or financial state',async()=>{await reset();await pool.query(sql);const before=await money();await assert.rejects(service().select(A,body()));assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.v13_production_observation')).rows[0].n,0);assert.deepEqual(await money(),before);});
 await t.test('running process, combined deployment and missing calibration refuse independently',async()=>{await reset();await assert.rejects(service(pool,'WARREN',true).select(A,body()));await assert.rejects(service(pool,'COMBINED').select(A,body()),/isolated/);await assert.rejects(service().select(A,body('settlement_value_v1')),/calibration/);assert.equal((await service(pool,'COMBINED').select(A,body('baseline_v1'))).ok,true);});
 await t.test('parallel stale revisions have exactly one winner and remain owner isolated',async()=>{await reset();const s=service(),r=await Promise.allSettled([s.select(A,body()),s.select(A,body('baseline_v1'))]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal((await s.status(A)).revision,1);assert.equal((await s.status(B)).revision,0);});
 await t.test('lost COMMIT response has readback but no repeated append',async()=>{
  await reset();const original=pool.connect.bind(pool);const db={query:pool.query.bind(pool),connect:async()=>{const c=await original();return new Proxy(c,{get(t,k){if(k==='query')return async(sql:string,args?:unknown[])=>{const out=await c.query(sql,args);if(sql==='COMMIT')throw Error('lost_commit_response');return out;};const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v;}});}} as unknown as Pool;
  const request=body(),r=await service(db).select(A,request);assert.equal(r.ok,false);assert.equal((r as any).outcomeUnknown,true);
  const read=await service().status(A);assert.equal(read.selectionId,request.requestId);assert.equal((await service().select(A,request)).ok,true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.v13_production_observation')).rows[0].n,1);
 });
 await t.test('forged profile receipt fails readback rather than becoming an executable setting',async()=>{await reset();const r=await service().select(A,body());assert.equal(r.ok,true);await pool.query("UPDATE public.v13_production_observation SET digest=$1",['f'.repeat(64)]);await assert.rejects(readWarrenExperiment(pool,A,'a'),/unverified/);});
 }finally{await pool.end();}
});
