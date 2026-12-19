import assert from 'node:assert/strict';
import {registerHardeningTests} from './hardening.test-support';
import {before,after,test} from 'node:test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import type {Pool as ProductionPool} from '@workspace/db';
import {ProductionLedger} from '../../v13-production/ledger';
import {WarrenV3NativeExecution} from './native';
import {pool,fixture,clone,admission} from './native.test-support';
import type {NativeScope,NativeSnapshot} from './contracts';

if(process.env.WV3_NATIVE_CRASH_SCOPE){
 const scope=JSON.parse(process.env.WV3_NATIVE_CRASH_SCOPE) as NativeScope;
 const at=Number(process.env.WV3_NATIVE_CRASH_AT);
 const engine=new WarrenV3NativeExecution(new ProductionLedger(pool,scope.accountId),scope,admission(scope,()=>at),
  {read:async()=>{throw Error('child must not read venue');}},
  {execute:async()=>{throw Error('child must never reach transport');}},()=>at);
 engine.claimSubmit().then(result=>{
  assert.ok(result.command);
  process.stdout.write('WV3_DURABLE_CLAIM_COMMITTED\n',()=>process.exit(73));
 }).catch(error=>{process.stderr.write(String(error));process.exit(74);});
}else{
 before(async()=>{
  await pool.query(readFileSync('../../sql/strata_warren_v3_native_execution.sql','utf8'));
  await pool.query(`CREATE TABLE private.kalshi_account_worker_lease(
   execution_account_id text PRIMARY KEY,owner_user_id uuid,holder_id text,fencing_token bigint,
   state text,heartbeat_at timestamptz,account_kill boolean,arm_requested boolean,credential_fingerprint text);
   CREATE TABLE private.strata_owner_bot_selection(
    execution_account_id text PRIMARY KEY,owner_user_id uuid,bot_id text,policy_hash text);
   INSERT INTO public.live_execution_config(id,mode,live_execution_enabled,manual_kill_switch)
    VALUES('singleton','V13_PRODUCTION',true,false);
   CREATE ROLE wv3_browser_test;GRANT USAGE ON SCHEMA private TO wv3_browser_test;`);
 });
 after(()=>pool.end());
 registerHardeningTests();

 test('reservations use the shared ledger atomically, never a parallel balance',async()=>{
  const f=await fixture(),plan=f.plan(),id=randomUUID();
  const first=await f.engine.prepare(plan,id),again=await f.engine.prepare(plan,id);
  assert.equal(first.state.phase,'PLANNED');assert.equal(again.duplicate,true);assert.equal(first.command,null);
  const a=await f.account();assert.equal(a.cash_micros,'100000000');assert.equal(a.reserved_micros,plan.reserveMicros);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.v13_production_intent WHERE account_id=$1',[f.scope.accountId])).rows[0].n,1);
  assert.equal(f.posts.length,0);await f.conservation();
 });

 test('concurrent prepares and submission claims allow one durable intent and one POST',async()=>{
  const f=await fixture(),p=f.plan();
  const prepared=await Promise.allSettled([f.engine.prepare(p),f.engine.prepare(p)]);
  assert.equal(prepared.filter(x=>x.status==='fulfilled').length,1);
  const claims=await Promise.allSettled([f.engine.claimSubmit(),f.engine.claimSubmit()]);
  const won=claims.filter(x=>x.status==='fulfilled');
  assert.equal(won.length,1);
  const command=(won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof f.engine.claimSubmit>>>).value.command;
  assert.ok(command);assert.equal(f.posts.length,0);
  assert.equal((await f.engine.execute(command)).status,'ACKNOWLEDGED');
  await assert.rejects(f.engine.execute(command),/capability_missing_or_spent/);
  await assert.rejects(f.engine.execute({}),/capability_missing_or_spent/);
  assert.equal(f.posts.length,1);
  assert.equal((await f.account()).reserved_micros,p.reserveMicros);
  await f.conservation();
 });

 test('a real child-process exit after committed claim cannot authorize a second POST',async()=>{
  const f=await fixture();await f.engine.prepare(f.plan());
  const child=spawnSync(process.execPath,[__filename],{env:{...process.env,
   WV3_NATIVE_CRASH_SCOPE:JSON.stringify(f.scope),WV3_NATIVE_CRASH_AT:String(f.at)},encoding:'utf8',timeout:30000});
  assert.equal(child.status,73,child.stderr);assert.match(child.stdout,/WV3_DURABLE_CLAIM_COMMITTED/);
  const cold=f.create();await assert.rejects(cold.claimSubmit(),/send_not_admitted/);
  await assert.rejects(cold.reconcile(),/submitted_order_absent/);
  assert.equal(f.posts.length,0);assert.notEqual((await f.account()).reserved_micros,'0');
  await f.conservation();
 });

 test('a committed-but-unacknowledged COMMIT cannot mint a send capability',async()=>{
  const f=await fixture();await f.engine.prepare(f.plan());
  let fault=true;
  const wrapped={
   query:pool.query.bind(pool),
   async connect(){
    const client=await pool.connect();
    return new Proxy(client,{get(target,key){
     if(key==='query')return async(...args:unknown[])=>{
      const result=await Reflect.apply(target.query,target,args);
      if(fault&&args[0]==='COMMIT'){fault=false;throw Error('SYNTHETIC_COMMIT_ACK_LOST');}
      return result;
     };
     const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
   },
  } as unknown as ProductionPool;
  await assert.rejects(f.create(new ProductionLedger(wrapped,f.scope.accountId)).claimSubmit(),/SYNTHETIC_COMMIT_ACK_LOST/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM private.strata_warren_v3_wire_claim WHERE account_id=$1',[f.scope.accountId])).rows[0].n,1);
  await assert.rejects(f.create().claimSubmit(),/send_not_admitted/);assert.equal(f.posts.length,0);
 });

 test('timeout after acceptance reconciles the same client ID and never resends',async()=>{
  const f=await fixture();f.throwPost=true;await f.send();
  assert.equal((await f.engine.status())!.state.phase,'UNKNOWN');
  f.advance();const restored=await f.create().reconcile();
  assert.equal(restored.state.phase,'RESTING');assert.equal(f.posts.length,1);
  await assert.rejects(f.create().claimSubmit(),/send_not_admitted/);await f.conservation();
 });
 test('cancel ACK is not finality; partial fills and cancel/fill race preserve accounting',async()=>{
  const f=await fixture();await f.send();f.advance();await f.engine.reconcile();
  const canceled=await f.engine.tick(false,null);assert.ok(canceled.command);
  f.advance();f.fill(40,'1000',false);
  assert.equal((await f.engine.execute(canceled.command)).status,'ACKNOWLEDGED');
  assert.equal(f.cancels.length,1);assert.equal((await f.account()).cash_micros,'100000000');
  f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).cash_micros,'99799000');
  assert.notEqual((await f.account()).reserved_micros,'0');
  f.advance();f.fill(60,'1500',true);await f.engine.reconcile();
  assert.equal((await f.engine.status())!.state.phase,'HELD');
  assert.equal((await f.account()).cash_micros,'99497500');
  assert.equal(f.posts.length,1);await f.conservation();
 });
 test('cancel timeout never releases reserve or creates a duplicate cancellation',async()=>{
  const f=await fixture();await f.send();f.advance();await f.engine.reconcile();
  const cancel=await f.engine.tick(false,null);f.throwCancel=true;
  assert.equal((await f.engine.execute(cancel.command!)).status,'UNKNOWN');
  f.advance();await f.engine.reconcile();
  const retry=await f.engine.tick(false,null);assert.equal(retry.command,null);assert.equal(f.cancels.length,1);
  assert.notEqual((await f.account()).reserved_micros,'0');
  f.terminal();f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).reserved_micros,'0');await f.conservation();
 });
 test('STOP retains an unsent reserve until authenticated flat/cash evidence',async()=>{
  const f=await fixture();const p=f.plan();await f.engine.prepare(p);
  const stopped=await f.engine.control('STOP');assert.equal(stopped.command,null);
  assert.equal((await f.account()).reserved_micros,p.reserveMicros);
  f.advance();const reconciled=await f.engine.reconcile();
  assert.equal(reconciled.state.phase,'FLAT');assert.equal((await f.account()).reserved_micros,'0');
  assert.equal(f.posts.length,0);await f.conservation();
 });
 test('STOP blocks entry but an authorized reduce-only exit realizes exact P&L',async()=>{
  const f=await fixture();await f.send();f.advance();f.fill(100,'2500',true);await f.engine.reconcile();
  await f.engine.control('STOP');f.advance();
  const exit=f.plan({action:'SELL',mode:'IOC',priceMicros:600000,expiresAtMs:f.at+1000});
  await f.send(exit);f.advance();f.fill(100,'4200',true);await f.engine.reconcile();
  const a=await f.account();assert.equal(a.cash_micros,'100093300');assert.equal(a.reserved_micros,'0');
  assert.equal((await f.engine.status())!.state.netPnlMicros,'93300');
  f.advance(6000);await assert.rejects(f.engine.prepare(f.plan()),/order_or_control_prevents_plan/);
  await f.conservation();
 });
 test('same-market reentry requires terminal evidence, zero reserve, cooldown and fresh decision',async()=>{
  const f=await fixture();const first=f.plan();await f.send(first);f.terminal();f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).reserved_micros,'0');
  f.advance(4999);await assert.rejects(f.engine.prepare(f.plan()),/fresh_reconciled_reentry_required/);
  f.advance(1);const next=f.plan();await f.send(next);
  assert.equal(f.posts.length,2);
  const keys=(await pool.query('SELECT crossing_key FROM public.v13_production_intent WHERE account_id=$1 ORDER BY created_at',[f.scope.accountId])).rows;
  assert.equal(new Set(keys.map(x=>x.crossing_key)).size,2);await f.conservation();
 });
 test('settlement cannot credit the same payout twice, and cash must match exactly',async()=>{
  const f=await fixture(),p=f.plan();await f.send(p);f.advance();f.fill(100,'2500',true);await f.engine.reconcile();
  f.at=p.closeMs+1;f.settle(true);
  await pool.query('UPDATE private.kalshi_account_worker_lease SET heartbeat_at=$2 WHERE execution_account_id=$1',[f.scope.accountId,new Date(f.at)]);
  await f.engine.reconcile();assert.equal((await f.account()).cash_micros,'100497500');
  f.advance();await f.engine.reconcile();assert.equal((await f.account()).cash_micros,'100497500');
  assert.equal((await f.account()).reserved_micros,'0');await f.conservation();
 });
 test('wrong owner, legacy selection and stale worker fence cannot prepare',async()=>{
  const f=await fixture(),p=f.plan(),g=await fixture();
  const foreign=new WarrenV3NativeExecution(f.ledger,{...f.scope,ownerId:g.scope.ownerId},f.auth,f.reader,f.transport,()=>f.at);
  await assert.rejects(foreign.prepare(p),/native_owner_scope_changed/);
  await pool.query("UPDATE private.strata_owner_bot_selection SET bot_id='warren-buffett-delayed-cross-v1' WHERE execution_account_id=$1",[f.scope.accountId]);
  await assert.rejects(f.engine.prepare(p),/v3_not_owner_selected/);
  await pool.query("UPDATE private.strata_owner_bot_selection SET bot_id='warren-independent-value-v3' WHERE execution_account_id=$1",[f.scope.accountId]);
  await pool.query('UPDATE private.kalshi_account_worker_lease SET fencing_token=8 WHERE execution_account_id=$1',[f.scope.accountId]);
  await assert.rejects(f.engine.prepare(p),/lease_fence_changed/);
  assert.equal((await f.account()).reserved_micros,'0');assert.equal((await g.account()).reserved_micros,'0');
 });
 test('altered reservation, stale price and final-wire expiry all refuse safely',async()=>{
  const f=await fixture();
  await assert.rejects(f.engine.prepare(f.plan({reserveMicros:'1'})),/reservation_not_funded_or_exact/);
  const stale=f.plan();f.advance(1001);await assert.rejects(f.engine.prepare(stale),/order_plan_scope_price_or_expiry_invalid/);
  const fresh=f.plan();await f.engine.prepare(fresh);const claim=await f.engine.claimSubmit();f.advance(1001);
  assert.equal((await f.engine.execute(claim.command!)).status,'UNKNOWN');
  assert.equal(f.posts.length,0);assert.notEqual((await f.account()).reserved_micros,'0');await f.conservation();
 });

 test('complete history, exact cash, exact fills and owned account identity are mandatory',async t=>{
  const cases:{name:string;mutate(s:NativeSnapshot):void;reason:RegExp}[]=[
   {name:'foreign identity',mutate:s=>{s.accountBinding='f'.repeat(64);},reason:/snapshot_not_complete_owned_or_fresh/},
   {name:'incomplete pagination',mutate:s=>{s.complete=false as true;},reason:/snapshot_not_complete_owned_or_fresh/},
   {name:'wrong shard',mutate:s=>{s.exchangeIndex=3 as 2;},reason:/snapshot_not_complete_owned_or_fresh/},
   {name:'missing order',mutate:s=>{s.orders=[];},reason:/submitted_order_absent/},
   {name:'missing fills',mutate:s=>{s.orders[0]!.filledHundredths=10;},reason:/fill_coverage_incomplete/},
   {name:'unexplained cash',mutate:s=>{s.cashMicros='99999999';s.spendableCashMicros=String(BigInt(s.cashMicros)-BigInt(s.restingReserveMicros));},reason:/signed_cash_does_not_reconcile/},
   {name:'wrong balance meaning',mutate:s=>{s.cashMicros=s.spendableCashMicros;},reason:/resting_cash_partition_unproven/},
  ];
  for(const c of cases)await t.test(c.name,async()=>{
   const f=await fixture();await f.send();const before=await f.account();c.mutate(f.snapshot);f.advance();
   await assert.rejects(f.engine.reconcile(),c.reason);
   const after=await f.account();assert.equal(after.cash_micros,before.cash_micros);assert.equal(after.reserved_micros,before.reserved_micros);
   assert.equal(f.posts.length,1);await f.conservation();
  });
 });
 test('native source, claim and journal are append-only; browser roles cannot read them',async()=>{
  const f=await fixture();await f.send();
  for(const table of ['strata_warren_v3_source','strata_warren_v3_event','strata_warren_v3_wire_claim'])
   await assert.rejects(pool.query('DELETE FROM private.'+table+' WHERE account_id=$1',[f.scope.accountId]),/append_only_record/);
  await assert.rejects(pool.query('UPDATE public.v13_production_intent SET request=request||$2::jsonb WHERE account_id=$1',
   [f.scope.accountId,JSON.stringify({priceMicros:400000})]),/identity_immutable/);
  const c=await pool.connect();try{
   await c.query('SET ROLE wv3_browser_test');
   for(const table of ['strata_warren_v3_source','strata_warren_v3_runtime','strata_warren_v3_event','strata_warren_v3_wire_claim'])
    await assert.rejects(c.query('SELECT * FROM private.'+table),/permission denied/);
  }finally{await c.query('RESET ROLE');c.release();}
  await f.conservation();
 });
}
