import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {maintenanceSchema} from './maintenanceSchema.fixture';
test('unused maintenance retires atomically without changing finances or ordinary safety',async t=>{
 const {setup,worker,owners}=await maintenanceSchema(t,3);
 const migration=readFileSync('../../supabase/migrations/20261216060417_retire_unused_maintenance_workflow.sql','utf8');
 const absent=async()=>assert.equal((await setup.query("SELECT to_regclass('private.strata_maintenance_retirement_v1') r")).rows[0].r,null);
 const state=async()=> (await setup.query(`SELECT jsonb_build_object(
 'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a),
 'leases',(SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w),
 'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p),
 'positions',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_production_position p),
 'intents',(SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM public.v13_production_intent i),
 'events',(SELECT jsonb_agg(to_jsonb(e) ORDER BY event_id) FROM public.v13_production_event e),
 'guards',(SELECT jsonb_agg(jsonb_build_array(t.oid,pg_get_triggerdef(t.oid),pg_get_functiondef(t.tgfoid)) ORDER BY t.oid)
 FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid IN ('public.v13_production_account'::regclass,
 'private.kalshi_account_worker_lease'::regclass,'private.strata_owner_arm_attempt'::regclass,'public.v13_production_intent'::regclass)
 AND t.tgfoid<>'private.strata_pin_fence_v1()'::regprocedure)) AS value`)).rows[0].value;
 const before=await state();
 await assert.rejects(worker.query(migration),/maintenance_retirement_operator_required|permission denied/);
 await worker.query('ROLLBACK');await absent();assert.deepEqual(await state(),before);
 const id=randomUUID(),bridge='1'.repeat(40),target='2'.repeat(40);
 const phase=(p:string)=>setup.query("SELECT private.strata_maintenance_phase_v1($1,$2,$3,$4)",[id,p,bridge,target]);
 await phase('PIN');
 await assert.rejects(setup.query(migration),/maintenance_retirement_requires_closed_stopped_flat/);
 await setup.query('ROLLBACK');await absent();assert.deepEqual(await state(),before);
 await phase('RELEASE');await phase('CLOSED');
 await setup.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=true WHERE execution_account_id='fixture-0'");
 await assert.rejects(setup.query(migration),/maintenance_retirement_requires_closed_stopped_flat/);
 await setup.query('ROLLBACK');await absent();
 await setup.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='fixture-0'");
 assert.deepEqual(await state(),before);
 const windows=(await setup.query('SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n')).rows;
 const serial=(await setup.query('SELECT * FROM private.strata_maintenance_serial_v1')).rows;
 await setup.query(migration);assert.deepEqual(await state(),before);
 assert.deepEqual((await setup.query('SELECT * FROM private.strata_maintenance_window_v1 ORDER BY n')).rows,windows);
 assert.deepEqual((await setup.query('SELECT * FROM private.strata_maintenance_serial_v1')).rows,serial);
 assert.equal((await setup.query("SELECT count(*)::int n FROM pg_trigger WHERE tgfoid='private.strata_pin_fence_v1()'::regprocedure")).rows[0].n,0);
 assert.equal((await setup.query('SELECT automatic_resume FROM private.strata_maintenance_retirement_v1')).rows[0].automatic_resume,false);
 await assert.rejects(phase('PIN'),/deployment_maintenance_retired/);
 await assert.rejects(setup.query('UPDATE private.strata_maintenance_serial_v1 SET generation=generation+1'),/deployment_maintenance_retired/);
 await assert.rejects(setup.query('DELETE FROM private.strata_maintenance_window_v1'),/deployment_maintenance_retired|append_only|immutable|retained/);
 await assert.rejects(setup.query('TRUNCATE private.strata_maintenance_retirement_v1'),/deployment_maintenance_retired/);
 assert.equal((await worker.query("SELECT has_any_column_privilege(current_user,'private.strata_owner_maintenance_v1','INSERT,UPDATE') writable")).rows[0].writable,false);
 await assert.rejects(setup.query(migration),/maintenance_retirement_requires_unused_schema/);
 await setup.query('ROLLBACK');assert.deepEqual(await state(),before);
 await setup.query('BEGIN');
 await setup.query("UPDATE public.v13_production_account SET kill_switch=true,execution_enabled=false WHERE id='fixture-0'");
 await setup.query("UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id='fixture-0'");
 await setup.query('ROLLBACK');assert.deepEqual(await state(),before);
 assert.equal(owners.length,3);console.log('UNUSED_MAINTENANCE_RETIRED_NO_FINANCIAL_CHANGES');
});
