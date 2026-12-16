import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {maintenanceSchema} from './maintenanceSchema.fixture';
test('managed PG17 retires every installed unused maintenance component without elevated application authority',async t=>{
 const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
 assert.equal(url,process.env.DATABASE_URL);assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 const d=new URL(url);
 const connect=(role:string,db='postgres')=>new Pool({host:'127.0.0.1',port:Number(d.port),database:db,user:role,max:1});
 await t.test('bootstrap only the isolated local cluster',async tt=>{await maintenanceSchema(tt,3);});
 const bootstrap=connect('supabase_admin','template1');
 try{
  assert.equal((await bootstrap.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname IN ('postgres',$1)",[d.pathname.slice(1)])).rows[0].n,0);
  await bootstrap.query('ALTER DATABASE postgres RENAME TO untouched_empty_template');
  await bootstrap.query('ALTER DATABASE '+d.pathname.slice(1)+' RENAME TO postgres');
 }finally{await bootstrap.end();}
 const root=connect('supabase_admin');try{
  await root.query(`CREATE ROLE postgres LOGIN INHERIT CREATEROLE NOSUPERUSER NOBYPASSRLS;
   REASSIGN OWNED BY v13_test,unknown_recovery_backend,combined_auth_owner TO postgres;
   GRANT CONNECT ON DATABASE postgres TO postgres;GRANT pg_read_all_stats TO postgres;`);
 }finally{await root.end();}
 const op=connect('postgres'),worker=connect('maintenance_fixture');
 t.after(async()=>{await Promise.all([op.end(),worker.end()]);});
 const sql=(name:string)=>readFileSync('../../docs/qualification/'+name+'.sql','utf8');
 for(const name of ['shared-disable-managed','shared-drain-trust','shared-inventory-inbox','shared-observer-guard','shared-pin-continuation'])await op.query(sql(name));
 const win=randomUUID(),bridge='1'.repeat(40),target='2'.repeat(40);
 for(const phase of ['PIN','RELEASE','CLOSED'])await op.query('SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)',[win,phase,bridge,target]);
 const before=await op.query(`SELECT jsonb_build_object(
 'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a),
 'leases',(SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w),
 'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p),
 'windows',(SELECT jsonb_agg(to_jsonb(m) ORDER BY n) FROM private.strata_maintenance_window_v1 m)) AS value`);
 const migration=readFileSync('../../supabase/migrations/20261216060417_retire_unused_maintenance_workflow.sql','utf8');
 await op.query(migration);
 const after=await op.query(`SELECT jsonb_build_object(
 'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a),
 'leases',(SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w),
 'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p),
 'windows',(SELECT jsonb_agg(to_jsonb(m) ORDER BY n) FROM private.strata_maintenance_window_v1 m)) AS value`);
 assert.deepEqual(after.rows,before.rows);
 assert.equal((await op.query("SELECT count(*)::int n FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure")).rows[0].n,0);
 assert.equal((await op.query("SELECT jsonb_array_length(previous_functions) n FROM private.strata_maintenance_retirement_v1")).rows[0].n,4);
 for(const table of ['strata_drain_plan_v1','strata_drain_trust_v1','strata_drain_observation_v1','strata_inventory_inbox_v1','strata_disable_receipt_v1','strata_boot_hold_v2','strata_pin_continuation_v1'])
  await assert.rejects(op.query('DELETE FROM private.'+table),/deployment_maintenance_retired|retained|immutable/);
 await assert.rejects(op.query('SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)',[randomUUID(),'PIN',bridge,target]),/deployment_maintenance_retired/);
 await assert.rejects(op.query('SELECT private.strata_disable_shared_v1($1,$2,$3,$4,$5)',[win,bridge,target,3,randomUUID()]),/deployment_maintenance_retired/);
 await assert.rejects(op.query('SELECT private.strata_hold_boot_v2($1,$2)',[randomUUID(),'{}']),/deployment_maintenance_retired/);
 assert.equal((await worker.query("SELECT has_any_column_privilege(current_user,'private.strata_owner_maintenance_v1','INSERT,UPDATE') writable")).rows[0].writable,false);
 assert.equal((await op.query("SELECT bool_and(NOT rolcanlogin) off FROM pg_roles WHERE rolname IN ('strata_maintenance_observer','strata_inventory_uploader')")).rows[0].off,true);
 console.log('MANAGED_PG17_UNUSED_MAINTENANCE_FULL_RETIREMENT_PASS');
});
