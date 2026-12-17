// Run explicitly with PG_BINDIR pointing to local PostgreSQL tools. This
// creates and removes its own scratch cluster. No service URL is accepted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {checkReplacement,idleSql} from './railway-replacement-guard.mjs';

test('replacement admission on isolated native Postgres with a real restricted login',async t=>{
 const bin=process.env.PG_BINDIR;
 assert.ok(bin && process.env.STRATA_OFFLINE_ORDERS_DISABLED==='true');
 const root=mkdtempSync(join(tmpdir(),'idle-'));
 const data=join(root,'pg');
 const run=(cmd,args,input)=>execFileSync(join(bin,cmd),args,{
  input,timeout:15000,encoding:'utf8',stdio:['pipe','pipe','pipe'],
  env:{PATH:process.env.PATH,HOME:root,LC_ALL:'C'}});
 const psql=(user,sql)=>run('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-h',root,
  '-U',user,'-d','postgres'],sql);
 const setup=sql=>psql('fixture_admin',sql);
 const ctl=(...args)=>run('pg_ctl',['-D',data,'-w',...args]);
 let started=false;
 try {
  run('initdb',['-D',data,'-U','fixture_admin','--auth-local=trust','--auth-host=reject','--no-sync']);
  ctl('-o',"-c listen_addresses='' -k '"+root+"' -c unix_socket_permissions=0700",'-l',join(root,'pg.log'),'start');
  started=true;
  assert.equal(setup('SHOW listen_addresses;').trim(),'');
  t.diagnostic(setup('SHOW server_version;').trim()+' local Unix socket only');
  setup(`
   CREATE SCHEMA private;
   CREATE ROLE strata_api_runtime NOLOGIN;
   CREATE ROLE fixture_login LOGIN IN ROLE strata_api_runtime;
   GRANT USAGE ON SCHEMA private TO strata_api_runtime;
   CREATE TABLE public.v13_production_account(id text, owner_control_epoch bigint, reserved_micros bigint);
   CREATE TABLE private.kalshi_account_worker_lease(id text,state text,arm_requested boolean,account_kill boolean,heartbeat_at timestamptz);
   CREATE TABLE private.strata_owner_arm_attempt(execution_account_id text,control_epoch bigint,state text,expires_at timestamptz);
   CREATE TABLE public.v13_production_position(quantity_hundredths bigint,basis_micros bigint);
   CREATE TABLE public.v13_production_intent(account_id text,kind text,state text,terminal boolean,reserved_micros bigint,client_order_id text,exchange_order_id text);
   CREATE TABLE private.strata_emergency_exit_reservations(execution_account_id text,state text,client_order_id text);
   CREATE TABLE private.strata_manual_profit_withdrawals(state text);
   CREATE TABLE private.strata_auto_withdrawal_maintenance(state text);
   -- Stub only the existing canonical discharge predicate. Test the guard's
   -- treatment of true, false and NULL, not the independent ledger verifier.
   CREATE FUNCTION private.strata_has_economic_exit_discharge(text,text) RETURNS boolean
    LANGUAGE sql STABLE AS $$ SELECT CASE WHEN $2='missing' THEN NULL ELSE $1='b' AND $2='retired' END $$;
   DO $$ DECLARE rel regclass; BEGIN
    FOR rel IN SELECT oid::regclass FROM pg_class WHERE relnamespace IN ('private'::regnamespace,'public'::regnamespace)
      AND relkind='r' LOOP
     EXECUTE format('GRANT SELECT ON %s TO strata_api_runtime',rel);
     EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',rel);
     EXECUTE format('CREATE POLICY runtime ON %s TO strata_api_runtime USING (true)',rel);
    END LOOP;
   END $$;
   INSERT INTO public.v13_production_account VALUES ('a',7,0),('b',9,0);
   INSERT INTO private.kalshi_account_worker_lease VALUES ('a','released',false,false,now()),('b','killed',false,true,now());
  `);
  // Replay the guard's transaction verbatim in one psql session, with a
  // single bound boolean and no node TCP/socket client or server secrets.
  const check=async(enabled=false,login='fixture_login')=>{
   const commands=[];
   return checkReplacement({async query(sql,args){
    if(sql!==idleSql){commands.push(sql);return;}
    assert.deepEqual(args,[enabled]);
    const result=psql(login,commands.join(';')+'; PREPARE probe(boolean) AS SELECT row_to_json(q) FROM ('+
     sql+') q; EXECUTE probe('+enabled+'); ROLLBACK;');
    return {rows:[JSON.parse(result.trim())]};
   }},{STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:String(enabled)});
  };
  await check();
  await assert.rejects(check(false,'fixture_admin'),assert.AssertionError);
  const reject=async col=>assert.rejects(check(true),err=>err instanceof assert.AssertionError&&err.actual[0][col]===false);
  const lease='UPDATE private.kalshi_account_worker_lease SET ';
  for(const values of ["state='owned',account_kill=false,arm_requested=true",
    "state='owned',account_kill=false,arm_requested=false,heartbeat_at=now()-interval '1 year'",
    "state='released',account_kill=false,arm_requested=true"]){
   setup(lease+values+" WHERE id='b'");await reject('workers_idle');
  }
  setup(lease+"state='killed',account_kill=true,arm_requested=false WHERE id='b'");
  setup("INSERT INTO private.strata_owner_arm_attempt VALUES ('b',8,'READY',now()+interval '1 hour'),('b',9,'READY',now()-interval '1 hour')");
  await check();
  for(const state of ['PREPARING','STARTING','READY']){
   setup("UPDATE private.strata_owner_arm_attempt SET state='"+state+"', expires_at=now()+interval '1 hour' WHERE control_epoch=9");
   await reject('starts_idle');
  }
  setup("UPDATE private.strata_owner_arm_attempt SET state='STARTED'; UPDATE public.v13_production_account SET reserved_micros=1 WHERE id='b'");
  await reject('capital_idle');
  setup('UPDATE public.v13_production_account SET reserved_micros=0; INSERT INTO public.v13_production_position VALUES (1,0)');
  await reject('capital_idle');
  setup('UPDATE public.v13_production_position SET quantity_hundredths=0,basis_micros=1');
  await reject('capital_idle');
  setup('UPDATE public.v13_production_position SET basis_micros=0');
  for(const state of ['PREPARED','DISPATCHED','UNKNOWN']){
   setup("TRUNCATE public.v13_production_intent; INSERT INTO public.v13_production_intent VALUES ('b','ENTRY','"+state+"',false,0,'retired',NULL)");
   await reject('intents_idle');
  }
  setup("UPDATE public.v13_production_intent SET kind='EXIT',client_order_id='missing'");
  await reject('intents_idle');
  setup("UPDATE public.v13_production_intent SET client_order_id='retired',reserved_micros=1");
  await reject('intents_idle');
  setup("UPDATE public.v13_production_intent SET reserved_micros=0; INSERT INTO private.strata_emergency_exit_reservations VALUES ('b','UNKNOWN','missing')");
  await reject('protective_idle');
  setup("UPDATE private.strata_emergency_exit_reservations SET client_order_id='retired'");
  await assert.rejects(check(false),assert.AssertionError);
  await check(true);
  for(const state of ['prepared','attempted','pending','uncertain']){
   setup("INSERT INTO private.strata_manual_profit_withdrawals VALUES ('"+state+"')");
   await reject('withdrawals_idle');setup("TRUNCATE private.strata_manual_profit_withdrawals");
  }
  for(const state of ['pause_requested','waiting_flat','ready_to_transfer','reconciling','resume_requested','blocked']){
   setup("INSERT INTO private.strata_auto_withdrawal_maintenance VALUES ('"+state+"')");
   await reject('withdrawals_idle');setup("TRUNCATE private.strata_auto_withdrawal_maintenance");
  }
  await check(true);
  const {routingChecks}=await import('./railway-api-routing.postgres.fixture.mjs');
  await routingChecks(root,setup,t);
  setup("CREATE POLICY hide ON private.kalshi_account_worker_lease AS RESTRICTIVE FOR SELECT USING (id='a')");
  await reject('visible');
  setup("DROP POLICY hide ON private.kalshi_account_worker_lease; ALTER POLICY runtime ON private.kalshi_account_worker_lease USING (id='a')");
  await reject('visible');
  setup("DROP VIEW private.strata_api_route_busy_v1; DROP TABLE private.kalshi_account_worker_lease");
  await assert.rejects(check(true),/psql/);
 } finally {
  if(started)ctl('stop','-m','fast');
  rmSync(root,{recursive:true,force:true});
 }
});
