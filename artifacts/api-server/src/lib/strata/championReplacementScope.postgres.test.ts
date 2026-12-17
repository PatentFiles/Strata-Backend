import test from 'node:test';import assert from 'node:assert/strict';import {pool} from '@workspace/db';import pg from 'pg';
import {championIdleSql,idleSql} from '../../../../../scripts/railway-replacement-guard.mjs';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;assert.ok(url&&url===process.env.DATABASE_URL&&/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/.test(url),'disposable only');
const owner='11111111-1111-4111-8111-111111111111';
test('restricted Champion promotion sees Champion risks but does not gate a separate Warren account',async()=>{
 let worker:pg.Client|undefined;
 try{
 await pool.query(`CREATE SCHEMA IF NOT EXISTS private;
 DROP TABLE IF EXISTS public.v13_production_account,public.v13_production_position,public.v13_production_intent,
 private.kalshi_account_worker_lease,private.strata_owner_arm_attempt,private.strata_owner_bot_selection,
 private.strata_emergency_exit_reservations,private.strata_manual_profit_withdrawals,private.strata_auto_withdrawal_maintenance CASCADE;
 DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='strata_api_runtime') THEN CREATE ROLE strata_api_runtime NOLOGIN; END IF; END $$;
 CREATE ROLE scoped_fixture_login LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
 GRANT strata_api_runtime TO scoped_fixture_login;
 GRANT USAGE ON SCHEMA public,private TO strata_api_runtime;
 CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid,owner_control_epoch bigint,reserved_micros bigint);
 CREATE TABLE public.v13_production_position(account_id text,quantity_hundredths bigint,basis_micros bigint);
 CREATE TABLE public.v13_production_intent(account_id text,kind text,state text,terminal boolean,reserved_micros bigint,client_order_id text,exchange_order_id text);
 CREATE TABLE private.kalshi_account_worker_lease(execution_account_id text,state text,arm_requested boolean,account_kill boolean);
 CREATE TABLE private.strata_owner_arm_attempt(execution_account_id text,control_epoch bigint,state text,expires_at timestamptz);
 CREATE TABLE private.strata_owner_bot_selection(execution_account_id text,owner_user_id uuid,bot_id text);
 CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text,client_order_id text);
 CREATE TABLE private.strata_manual_profit_withdrawals(execution_account_id text,state text);
 CREATE TABLE private.strata_auto_withdrawal_maintenance(execution_account_id text,state text);
 CREATE OR REPLACE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
 DO $$ DECLARE r regclass;BEGIN FOR r IN SELECT oid::regclass FROM pg_class WHERE relkind='r' AND relnamespace IN ('private'::regnamespace,'public'::regnamespace) LOOP
 EXECUTE format('GRANT SELECT ON %s TO strata_api_runtime',r);EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',r);
 IF NOT EXISTS(SELECT FROM pg_policy WHERE polrelid=r AND polname='delta_runtime_read') THEN EXECUTE format('CREATE POLICY delta_runtime_read ON %s FOR SELECT TO strata_api_runtime USING(true)',r);END IF;END LOOP;END $$;`);
 await pool.query('INSERT INTO public.v13_production_account VALUES(\'champion\',$1,1,0),(\'warren\',$1,1,100),(\'unknown\',$1,1,0)',[owner]);
 await pool.query('INSERT INTO private.strata_owner_bot_selection VALUES(\'warren\',$1,\'warren-buffett-delayed-cross-v1\')',[owner]);
 await pool.query(`INSERT INTO private.kalshi_account_worker_lease VALUES('champion','released',false,false),('warren','owned',true,false),('unknown','released',false,false);
 INSERT INTO public.v13_production_position VALUES('warren',100,500000);
 INSERT INTO public.v13_production_intent VALUES('warren','ENTRY','UNKNOWN',false,100,'warren-order',NULL);
 INSERT INTO private.strata_owner_arm_attempt VALUES('warren',1,'READY',now()+interval '1 hour');
 INSERT INTO private.strata_emergency_exit_reservations VALUES('warren','UNKNOWN','warren-exit');
 INSERT INTO private.strata_manual_profit_withdrawals VALUES('warren','pending');
 INSERT INTO private.strata_auto_withdrawal_maintenance VALUES('warren','pending');`);
 const connection=new URL(url!);connection.username='scoped_fixture_login';worker=new pg.Client({connectionString:connection.toString()});await worker.connect();
 const read=async(sql=championIdleSql)=>{await worker!.query('BEGIN READ ONLY');try{return (await worker!.query(sql,[true])).rows[0];}finally{await worker!.query('ROLLBACK');}};
 const expected={visible:true,workers_idle:true,starts_idle:true,capital_idle:true,intents_idle:true,protective_idle:true,withdrawals_idle:true};
 assert.deepEqual(await read(),expected);const legacy=await read(idleSql);for(const k of Object.keys(expected).filter(k=>k!=='visible'))assert.equal(legacy[k],false,k);
 for(const account of ['champion','unknown']){
  await pool.query("UPDATE private.kalshi_account_worker_lease SET state='owned',arm_requested=true WHERE execution_account_id=$1",[account]);assert.equal((await read()).workers_idle,false);
  await pool.query("UPDATE private.kalshi_account_worker_lease SET state='released',arm_requested=false WHERE execution_account_id=$1",[account]);
  await pool.query('UPDATE public.v13_production_account SET reserved_micros=1 WHERE id=$1',[account]);assert.equal((await read()).capital_idle,false);
  await pool.query('UPDATE public.v13_production_account SET reserved_micros=0 WHERE id=$1',[account]);
 }
 await pool.query("UPDATE private.strata_owner_bot_selection SET owner_user_id='22222222-2222-4222-8222-222222222222'");assert.equal((await read()).workers_idle,false,'a mismatched owner cannot exclude Warren-labelled rows');
 }finally{await worker?.end();await pool.end();}
});
