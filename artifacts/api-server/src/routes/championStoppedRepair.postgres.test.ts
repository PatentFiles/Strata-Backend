import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {Pool} from 'pg';
import {maintenanceSchema} from './maintenanceSchema.fixture';
import {checkPriceIssuer} from '../direct-review/pricePreflight';
import {runCustodyTests} from '../direct-review/managedCustody.fixture';

test('Champion one-time stopped reconciliation with managed PG17 and no trading',async t=>{
 const url=process.env.V13_DISPOSABLE_DATABASE_URL!;
 assert.equal(url,process.env.DATABASE_URL);
 assert.match(url,/^postgresql:\/\/v13_test@127\.0\.0\.1:\d+\/v13_disposable_\d+$/);
 assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
 for(const name of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
   assert.equal(process.env[name],'false');
 const d=new URL(url);
 const connect=(user:string,database='postgres')=>new Pool({host:'127.0.0.1',port:Number(d.port),database,user,max:1});
 const marker=process.env.STRATA_STOPPED_TEST_CLUSTER!;
 assert.match(marker,/^ephemeral_[a-f0-9]{32}$/);
 const probe=connect('v13_test',d.pathname.slice(1));
 try{
   assert.equal((await probe.query(`SELECT current_setting('cluster_name')=$1 AND current_database()=$2
    AND current_user='v13_test' AND current_setting('server_version_num')::int/10000=17
    AND host(inet_server_addr())='127.0.0.1' AND host(inet_client_addr())='127.0.0.1'
    AND EXISTS(SELECT FROM pg_roles WHERE oid=10 AND rolname='supabase_admin')
    AND NOT EXISTS(SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres',$2)) AS disposable`,
    [marker,d.pathname.slice(1)])).rows[0].disposable,true);
 }finally{await probe.end();}
 const file=(n:string)=>readFileSync('../../docs/qualification/'+n+'.sql','utf8');
 const inventory=file('champion-stopped-inventory').split('-- query begins\n')[1]!.split('-- query ends')[0]!;
 const original=file('champion-v2-install');
 const render=(digest:string,n:string)=>execFileSync(process.execPath,
   ['../../docs/qualification/champion-stopped-plan.mjs',digest,n],
   {encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000});
 await t.test('isolated standard owners and managed schema',async tt=>{await maintenanceSchema(tt,5);});
 const bootstrap=connect('supabase_admin','template1');
 try{
   assert.equal((await bootstrap.query("SELECT current_setting('cluster_name') AS marker")).rows[0].marker,marker);
   assert.equal((await bootstrap.query("SELECT count(*)::int n FROM pg_stat_activity WHERE datname IN ('postgres',$1)",[d.pathname.slice(1)])).rows[0].n,0);
   await bootstrap.query('ALTER DATABASE postgres RENAME TO untouched_empty_template');
   await bootstrap.query('ALTER DATABASE '+d.pathname.slice(1)+' RENAME TO postgres');
 }finally{await bootstrap.end();}
 const root=connect('supabase_admin');
 try{
   await root.query(`CREATE ROLE postgres LOGIN INHERIT CREATEROLE NOSUPERUSER NOBYPASSRLS;
   REASSIGN OWNED BY v13_test,unknown_recovery_backend,combined_auth_owner TO postgres;
   GRANT CONNECT ON DATABASE postgres TO postgres; GRANT pg_read_all_stats TO postgres;`);
 }finally{await root.end();}
 const op=connect('postgres'),worker=connect('maintenance_fixture'),race=connect('postgres');
 t.after(async()=>{await Promise.all([op.end(),worker.end(),race.end()]);});
 assert.equal((await op.query(`SELECT count(*)::int n FROM pg_roles WHERE rolname=current_user AND current_user=session_user
  AND current_user='postgres' AND NOT rolsuper AND NOT rolbypassrls AND current_database()='postgres'
  AND current_setting('server_version_num')::int/10000=17 AND host(inet_server_addr())='127.0.0.1'
  AND host(inet_client_addr())='127.0.0.1' AND EXISTS(SELECT FROM pg_database WHERE datname='untouched_empty_template')`)).rows[0].n,1);
 await op.query(file('20261216060417_retire_unused_maintenance_workflow'));
 await runCustodyTests(t,op,worker);
 // No real credential, decision or signing key. An expired synthetic service
 // record exercises the managed target check, never the approval procedure.
 const historical=JSON.parse(original.match(/service_binding @> '(\{[^']+\})'/)![1]!);
 const schema=file('direct-rounding-custody');
 const constraint=schema.slice(schema.indexOf('CONSTRAINT direct_review_evidence_v1'),schema.indexOf(',\n  account_id text'));
 const diagnostic={deploymentId:randomUUID(),disposable:true};
 await op.query('ALTER TABLE private.strata_direct_review_custody_v1 DROP CONSTRAINT direct_review_evidence_v1, ADD '+
   constraint.replace(/\{"deploymentId":"[^']+?\}/,JSON.stringify(diagnostic)));
 const fake={...historical,diagnostic,documentationPolicyDigest:constraint.match(/documentationPolicyDigest'='([a-f0-9]+)'/)![1]};
 await op.query(`INSERT INTO private.strata_direct_review_custody_v1(id,service_binding,account_id,owner_user_id,financial_account_id,
   provider_connection_id,execution_fingerprint,verification_fingerprint,configured_at,valid_until)
   SELECT gen_random_uuid(),$1,execution_account_id,owner_user_id,financial_account_id,provider_connection_id,
    credential_fingerprint,repeat('3',64),now()-interval '2 days',now()-interval '1 day'
   FROM private.kalshi_account_worker_lease WHERE execution_account_id='fixture-0'`,[fake]);
 await op.query(`UPDATE public.v13_production_account SET owner_control_epoch=4, revision=7;
   UPDATE public.v13_production_account SET execution_enabled=false,kill_switch=true WHERE id NOT IN ('fixture-0','fixture-1');
   DELETE FROM private.kalshi_account_worker_lease WHERE execution_account_id='fixture-4'`);
 const snapshot=async()=> (await op.query(`SELECT jsonb_build_object(
  'accounts',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.v13_production_account a),
  'leases',(SELECT jsonb_agg(to_jsonb(w) ORDER BY execution_account_id) FROM private.kalshi_account_worker_lease w),
  'policies',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.v13_live_money_policy p),
  'attempts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY request_id) FROM private.strata_owner_arm_attempt r),
  'custody',(SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM private.strata_direct_review_custody_v1 c),
  'approvals',(SELECT count(*) FROM private.strata_direct_rounding_authority),
  'fills',(SELECT count(*) FROM public.v13_production_event),
  'intents',(SELECT count(*) FROM public.v13_production_intent)
 ) AS value`)).rows[0].value;
 await op.query('SET search_path=pg_catalog');
 const inspect=async()=> (await op.query(inventory)).rows[0];
 const apply=async(plan:string,db=op)=>{const c=await db.connect();try{await c.query(plan);}
   catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 const none=async()=>assert.equal((await op.query(`SELECT to_regclass('private.strata_champion_repair_v1') IS NULL
 AND to_regclass('private.strata_class_review_v2') IS NULL AND to_regrole('strata_champion_policy_writer') IS NULL AS ok`)).rows[0].ok,true);
 const initial=await inspect();assert.equal(initial.total,'5');assert.equal(initial.affected,'2');assert.equal(initial.eligible,true);
 const before=await snapshot();
 const plan=render(initial.inventory,'2');
 await t.test('the unmodified installer reproduces the refusal; generated plan contains all original gates',async()=>{
  await assert.rejects(apply(original),/drained_baseline_required/);await none();
  let rest=plan;
  for(const line of original.trim().split('\n')){const i=rest.indexOf(line+'\n');assert.ok(i>=0,line);rest=rest.slice(i+line.length+1);}
  assert.equal(plan.match(/^COMMIT;$/gm)?.length,1);
  assert.throws(()=>render(initial.inventory,'0'));
  assert.throws(()=>render('unbound','2'));
  assert.throws(()=>render(initial.inventory,'2;COMMIT;'));
 });
 await t.test('restricted application identity and mismatched inventory both refuse',async()=>{
  await assert.rejects(apply(plan,worker),/managed_installer_or_bound_service_missing|permission denied|row-level security policy for table "strata_direct_review_custody_v1"/);
  await assert.rejects(apply(render(initial.inventory,'3')),/stopped_inventory_changed_or_ineligible/);
  await assert.rejects(apply(render('0'.repeat(64),'2')),/stopped_inventory_changed_or_ineligible/);
  await none();assert.deepEqual(await snapshot(),before);
 });
 const denied:Record<string,string>={
  owned:"UPDATE private.kalshi_account_worker_lease SET state='owned',released_at=NULL,arm_requested=true WHERE execution_account_id='fixture-0'",
  killed:"UPDATE private.kalshi_account_worker_lease SET state='killed',account_kill=true WHERE execution_account_id='fixture-1'",
  missing:"DELETE FROM private.kalshi_account_worker_lease WHERE execution_account_id='fixture-0'",
  hold:"UPDATE public.v13_production_account SET blocked_reason='synthetic_hold' WHERE id='fixture-3'",
  reserve:"UPDATE public.v13_production_account SET reserved_micros=1000 WHERE id='fixture-2'",
  funding:`WITH rule AS (INSERT INTO private.strata_auto_profit_withdrawal_rules
    (owner_user_id,execution_account_id,trigger_cents,withdraw_cents,retain_cents)
    SELECT owner_user_id,id,2000,1000,1000 FROM public.v13_production_account WHERE id='fixture-1' RETURNING *)
    INSERT INTO private.strata_auto_withdrawal_maintenance(execution_account_id,owner_user_id,rule_id,rule_revision,state)
    SELECT execution_account_id,owner_user_id,id,revision,'resume_requested' FROM rule`,
  expired_ready:`INSERT INTO private.strata_owner_arm_attempt(request_id,owner_user_id,execution_account_id,
    control_epoch,scope_digest,release_commit_sha,state,stage,reason,created_at,expires_at)
    SELECT gen_random_uuid(),owner_user_id,id,owner_control_epoch,repeat('6',64),repeat('5',40),
     'PREPARING','starting','test_fixture',now()-interval '5 minutes',now()-interval '1 minute'
    FROM public.v13_production_account WHERE id='fixture-0';
    UPDATE private.strata_owner_arm_attempt SET state='READY',final_policy_hash=repeat('8',64),
     final_fee_digest=repeat('7',64),final_key_fingerprint=repeat('4',64),final_stake_cents=1500`
 };
 denied.future=denied.expired_ready+"; UPDATE public.v13_production_account SET owner_control_epoch=3 WHERE id='fixture-0'";
 for(const [name,mutation] of Object.entries(denied)){
  await t.test(name+' refuses even with an up-to-date inspection hash',async()=>{
   const c=await op.connect();
   try{
    await c.query('BEGIN');await c.query(mutation);
    const row=(await c.query(inventory)).rows[0];
    assert.equal(row.eligible,false);
    await assert.rejects(c.query(render(row.inventory,'2')),/stopped_inventory_changed_or_ineligible/);
   }finally{await c.query('ROLLBACK');c.release();}
   await none();assert.deepEqual(await snapshot(),before);
  });
 }
 await t.test('a trigger changing an out-of-scope field fails the transaction',async()=>{
   const c=await op.connect();
   try{
    await c.query(`BEGIN;
     CREATE FUNCTION private.simulated_unrelated_write() RETURNS trigger LANGUAGE plpgsql AS $trigger$
     BEGIN NEW.revision:=NEW.revision+1; RETURN NEW; END $trigger$;
     CREATE TRIGGER injected_delta BEFORE UPDATE ON public.v13_production_account
       FOR EACH ROW EXECUTE FUNCTION private.simulated_unrelated_write()`);
    await assert.rejects(c.query(plan),/stopped_inventory_changed_or_ineligible/);
   }finally{await c.query('ROLLBACK');c.release();}
   await none();assert.deepEqual(await snapshot(),before);
 });
 await t.test('unexpected mutation after the correction rolls back before commit',async()=>{
   const bad=plan.replace("SET CONSTRAINTS ALL IMMEDIATE;", "UPDATE public.v13_production_account SET revision=revision+1 WHERE id='fixture-3'; SET CONSTRAINTS ALL IMMEDIATE;");
   await assert.rejects(apply(bad),/stopped_reconciliation_final_proof_failed/);
   await none();assert.deepEqual(await snapshot(),before);
 });
 await t.test('a later installer failure rolls the complete correction back',async()=>{
   const injection="DO $$ BEGIN IF (SELECT count(*) FROM public.v13_production_account WHERE execution_enabled)<>0 THEN RAISE EXCEPTION 'repair_missing'; END IF; RAISE EXCEPTION 'fault_after_install'; END $$;";
   await assert.rejects(apply(plan.replace(/^COMMIT;$/m,()=>injection+'\nCOMMIT;')),/fault_after_install/);
   await none();assert.deepEqual(await snapshot(),before);
 });
 await t.test('an earlier competing writer makes the scoped operation refuse after lock admission',async()=>{
   const c=await race.connect();
   try{
    await c.query('BEGIN');await c.query("UPDATE public.v13_production_account SET revision=revision+1 WHERE id='fixture-0'");
    const pending=assert.rejects(apply(plan),/stopped_inventory_changed_or_ineligible/);
    let waiting=false;
    for(let i=0;i<50&&!waiting;i++){
      await c.query('SELECT pg_stat_clear_snapshot()');
      waiting=(await c.query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid)) AND wait_event_type='Lock') ok")).rows[0].ok;
      if(!waiting)await new Promise(r=>setTimeout(r,10));
    }
    await c.query('COMMIT');await pending;assert.equal(waiting,true);
   }finally{await c.query('ROLLBACK');c.release();}
   await none();const state=await snapshot();assert.equal(state.accounts[0].execution_enabled,true);
   assert.equal(state.accounts[0].revision,8);
 });
 await t.test('only two stopped pairs and their counters change; no financial, authority or owner history writes',async()=>{
   // Old history survives and cannot become a current request.
   await op.query(denied.expired_ready+"; UPDATE public.v13_production_account SET owner_control_epoch=5 WHERE id='fixture-0'");
   const expected=await snapshot();const check=await inspect();
   assert.equal(expected.attempts[0].state,'READY');assert.equal(check.eligible,true);
   for (const a of expected.accounts.slice(0,2)){
    assert.equal(a.execution_enabled,true);assert.equal(a.kill_switch,false);
    a.execution_enabled=false;a.kill_switch=true;a.owner_control_epoch++;a.revision++;
   }
   const ready=render(check.inventory,check.affected);
   await apply(ready);
   assert.deepEqual(await snapshot(),expected);
   assert.equal((await op.query('SELECT count(*)::int n FROM private.strata_champion_clear_v2')).rows[0].n,5);
   assert.equal((await op.query('SELECT count(*)::int n FROM private.strata_class_review_v2')).rows[0].n,0);
   assert.equal((await op.query('SELECT count(*)::int n FROM private.strata_class_revocation_v2')).rows[0].n,0);
   const receipt=await op.query(`SELECT affected,inventory_hash FROM private.strata_champion_repair_v1`);
   assert.deepEqual(receipt.rows,[{affected:'2',inventory_hash:check.inventory}]);
   await assert.rejects(apply(ready),/stopped_inventory_changed_or_ineligible/);
   assert.deepEqual(await snapshot(),expected);
   assert.equal((await op.query(`SELECT count(*)::int n FROM public.v13_production_account
    WHERE (owner_control_epoch=5 AND id='fixture-0') OR (owner_control_epoch=4 AND id='fixture-1')`)).rows[0].n,0);
   assert.deepEqual((await worker.query(`SELECT has_function_privilege(current_user,
    'private.strata_champion_policy_gate_v2(uuid,jsonb,uuid,text,jsonb)','EXECUTE') AS can_issue,
    has_table_privilege(current_user,'private.strata_champion_repair_v1','SELECT,INSERT,DELETE,UPDATE') AS can_access`)).rows[0],{can_issue:false,can_access:false});
   await assert.rejects(worker.query("SELECT * FROM private.strata_champion_repair_v1"),/permission denied/);
   await assert.rejects(op.query("DELETE FROM private.strata_champion_repair_v1"),/immutable_champion_repair/);
 });
 await t.test('managed statistics views require extension identity and no usable writer access',async()=>{
   const admin=connect('supabase_admin');
   const issuer=connect('strata_direct_review_service');
   const check=async(expected:boolean,description:string)=>{
     const c=await issuer.connect();
     try{
       await c.query('BEGIN READ ONLY');
       assert.equal(await checkPriceIssuer(c),expected,description);
     }finally{await c.query('ROLLBACK');c.release();}
   };
   try{
     await admin.query(`ALTER ROLE strata_direct_review_service LOGIN;
       ALTER SCHEMA extensions OWNER TO postgres;
       REVOKE ALL ON SCHEMA extensions FROM PUBLIC;
       CREATE EXTENSION pg_stat_statements WITH SCHEMA extensions;
       ALTER VIEW extensions.pg_stat_statements OWNER TO postgres;
       ALTER VIEW extensions.pg_stat_statements_info OWNER TO postgres;`);
     await check(true,'extension PUBLIC reads are unreachable');
     const writer='strata_champion_policy_writer';
     const view='extensions.pg_stat_statements_info';
     for(const [privilege,object] of [['USAGE','SCHEMA extensions'],['SELECT',view],
         ['SELECT (dealloc)',view],['UPDATE',view],['REFERENCES',view]] as const){
       await admin.query('GRANT '+privilege+' ON '+object+' TO '+writer);
       await check(false,'reject '+privilege);
       await admin.query('REVOKE '+privilege+' ON '+object+' FROM '+writer);
       await check(true,'restored after '+privilege);
     }
     await admin.query('ALTER EXTENSION pg_stat_statements DROP VIEW '+view);
     await check(false,'unowned lookalike');
     await admin.query('ALTER EXTENSION pg_stat_statements ADD VIEW '+view);
     await admin.query('CREATE VIEW extensions.other AS SELECT 1; GRANT SELECT ON extensions.other TO PUBLIC');
     await check(false,'unlisted view');
   }finally{
     await issuer.end();
     await admin.query('ALTER ROLE strata_direct_review_service NOLOGIN');
     await admin.end();
   }
 });
 await t.test('pre-consent down retains the correction, protected records and one-time receipt',async()=>{
   const expected=await snapshot();
   await apply(file('champion-v2-preconsent-down'));
   assert.deepEqual(await snapshot(),expected);
   assert.equal((await op.query('SELECT count(*)::int n FROM private.strata_champion_repair_v1')).rows[0].n,1);
 });
});
