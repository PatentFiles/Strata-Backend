/** Additional isolated failure-injection tests. Nothing contacts Kalshi. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {constants,createVerify,generateKeyPairSync,randomUUID} from 'node:crypto';
import type {PoolClient} from '@workspace/db';
import {dedicatedSignerFingerprint} from '../../strata/commissioning';
import {fixture,pool,clone} from './native.test-support';
import {WarrenV3NativeExecution} from './native';
import {canonical,digest} from '../../warren-value/v3/spec';
import {OwnerSignedV3Transport} from './signedTransport';
import type {NativeAdmission,NativeWireGate} from './contracts';

async function wireEnvironment(fn:()=>Promise<void>){
 const values={NODE_ENV:'production',LIVE_EXECUTION_ENABLED:'true',V13_PRODUCTION_EXECUTION_ENABLED:'true',
  KALSHI_API_ENVIRONMENT:'production',NODE_TLS_REJECT_UNAUTHORIZED:'1'};
 const previous=Object.fromEntries(Object.keys(values).map(k=>[k,process.env[k]]));
 try{Object.assign(process.env,values);await fn();}finally{
  for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;
 }
}
export function registerHardeningTests(){
 test('the final raw-wire check refuses a book that expires during asynchronous preparation',async()=>{
  const f=await fixture();await f.engine.prepare(f.plan());const c=await f.engine.claimSubmit();
  f.beforeWire=async()=>{f.advance(1001);};
  assert.equal((await f.engine.execute(c.command!)).status,'UNKNOWN');assert.equal(f.posts.length,0);
  await f.conservation();
 });
 test('STOP/KILL and policy revocation after claim still prevent the first POST',async t=>{
  for(const mode of ['STOP','KILL','REVOKED'])await t.test(mode,async()=>{
   const f=await fixture();await f.engine.prepare(f.plan());const c=await f.engine.claimSubmit();
   if(mode==='STOP')await pool.query('UPDATE private.kalshi_account_worker_lease SET arm_requested=false WHERE execution_account_id=$1',[f.scope.accountId]);
   else if(mode==='KILL')await pool.query('UPDATE public.v13_production_account SET kill_switch=true WHERE id=$1',[f.scope.accountId]);
   else await pool.query("UPDATE public.v13_live_money_policy SET state='REVOKED' WHERE execution_account_id=$1",[f.scope.accountId]);
   assert.equal((await f.engine.execute(c.command!)).status,'UNKNOWN');assert.equal(f.posts.length,0);
   assert.notEqual((await f.account()).reserved_micros,'0');await f.conservation();
  });
 });
 for(const mode of ['delayed','immediate','replaced'] as const)test(
  mode==='delayed'?'a native PostgreSQL connection loss immediately before the wire prevents POST':
  mode==='immediate'?'a termination acknowledgment without a driver wait prevents POST':
  'a replaced transaction on the same live connection prevents POST',async()=>{
  let injected=false;
  const f=await fixture();let finalTx:PoolClient|undefined;
  const auth:NativeAdmission={fees:f.auth.fees.bind(f.auth),async lock(tx,a,purpose,plan,at){
   const proof=await f.auth.lock(tx,a,purpose,plan,at);if(purpose==='SUBMIT')finalTx=tx;return proof;
  }};
  const engine=new WarrenV3NativeExecution(f.ledger,f.scope,auth,f.reader,f.transport,()=>f.at);
  await engine.prepare(f.plan());const c=await engine.claimSubmit();
  f.beforeWire=async()=>{
   if(mode==='replaced'){
    await finalTx!.query('ROLLBACK; BEGIN; SELECT pg_current_xact_id()');injected=true;return;
   }
   const result=await finalTx!.query('SELECT pg_backend_pid() AS pid');
   injected=(await pool.query('SELECT pg_terminate_backend($1) AS terminated',[result.rows[0].pid])).rows[0]?.terminated===true;
   if(mode==='delayed')await new Promise(resolve=>setTimeout(resolve,10));
  };
  const outcome=await engine.execute(c.command!);
  assert.equal(injected,true);assert.equal(outcome.status,'UNKNOWN');assert.equal(f.posts.length,0);
  assert.notEqual((await f.account()).reserved_micros,'0');
  await assert.rejects(engine.execute(c.command!),/capability_missing_or_spent/);
  await f.conservation();
 });
 test('a replaced transaction cannot invoke DELETE or spend the cancellation twice',async()=>{
  const f=await fixture();await f.send();f.advance();await f.engine.reconcile();
  const cancel=await f.engine.tick(false,null);assert.ok(cancel.command);
  let replaced=false;
  f.beforeWire=async()=>{
   await f.ledger.currentTransaction()!.query('ROLLBACK; BEGIN; SELECT pg_current_xact_id()');replaced=true;
  };
  const outcome=await f.engine.execute(cancel.command);
  assert.equal(replaced,true);assert.equal(outcome.status,'UNKNOWN');assert.equal(f.cancels.length,0);
  await assert.rejects(f.engine.execute(cancel.command),/capability_missing_or_spent/);
  assert.notEqual((await f.account()).reserved_micros,'0');await f.conservation();
 });
 test('the original freshness clock is checked after the last database round trip',async()=>{
  const f=await fixture();let probed=false;
  const transport={execute:async(request:import('./contracts').WireRequest,gate:NativeWireGate)=>
   f.transport.execute(request,async send=>{
    const pending=gate(send);
    // Advance during the probe, after the call and before its result is processed.
    f.advance(1001);probed=true;
    return pending;
   })};
  const engine=new WarrenV3NativeExecution(f.ledger,f.scope,f.auth,f.reader,transport,()=>f.at);
  await engine.prepare(f.plan());const c=await engine.claimSubmit();
  assert.equal((await engine.execute(c.command!)).status,'UNKNOWN');
  assert.equal(probed,true);assert.equal(f.posts.length,0);await f.conservation();
 });
 test('account changes while the provider read is in flight invalidate the snapshot',async()=>{
  const f=await fixture();await f.send();
  f.afterRead=async()=>{await pool.query('UPDATE public.v13_production_account SET revision=revision+1 WHERE id=$1',[f.scope.accountId]);};
  await assert.rejects(f.engine.reconcile(),/snapshot_revision_changed/);
  assert.notEqual((await f.account()).reserved_micros,'0');await f.conservation();
 });
 test('late terminal contradictions retain their evidence and cannot authorize a new entry',async()=>{
  const f=await fixture();await f.send();f.terminal();f.advance();await f.engine.reconcile();
  f.advance();f.fill(100,'0',true,0);
  await assert.rejects(f.engine.reconcile(),/late_fill_requires_recovery/);
  assert.equal((await f.account()).blocked_reason,'wv3_native_reconciliation_required');
  const observed=(await pool.query("SELECT payload FROM public.v13_production_observation WHERE account_id=$1 AND kind='WV3_RECONCILE_REFUSED'",[f.scope.accountId])).rows;
  assert.equal(observed.length,1);assert.equal(observed[0].payload.snapshot.orders[0].fills.length,1);
  f.advance(6000);await assert.rejects(f.engine.prepare(f.plan()),/entries_not_authorized/);
  assert.equal(f.posts.length,1);await f.conservation();
 });
 test('a newer complete proof automatically clears only this binding financial-evidence refusal',async()=>{
  const f=await fixture();await f.send();const good=clone(f.snapshot);
  f.snapshot.cashMicros='99999999';f.snapshot.spendableCashMicros=String(BigInt(f.snapshot.cashMicros)-BigInt(f.snapshot.restingReserveMicros));
  f.advance();await assert.rejects(f.engine.reconcile(),/signed_cash_does_not_reconcile/);
  assert.equal((await f.account()).blocked_reason,'wv3_native_reconciliation_required');
  f.snapshot=good;f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).blocked_reason,null);
  await pool.query("UPDATE public.v13_production_account SET blocked_reason='unrelated_financial_reason' WHERE id=$1",[f.scope.accountId]);
  f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).blocked_reason,'unrelated_financial_reason');await f.conservation();
 });
 test('ordinary repeated fill snapshots do not duplicate financial events or cash movements',async()=>{
  const f=await fixture();await f.send();f.advance();f.fill(50,'1200',false);await f.engine.reconcile();
  const cash=(await f.account()).cash_micros;f.advance();await f.engine.reconcile();
  assert.equal((await f.account()).cash_micros,cash);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM public.v13_production_event WHERE account_id=$1 AND kind='FILL'",[f.scope.accountId])).rows[0].n,1);
  await f.conservation();
 });
 test('NO-side GTC and cancellation use owner-bound RSA signatures, exact shard and no redirects',async()=>{
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const material={keyId:randomUUID(),privateKey:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
  const f=await fixture({keyFingerprint:dedicatedSignerFingerprint(material.keyId,material.privateKey)!});
  const calls:{url:URL;body:Record<string,unknown>|null;method:string}[]=[];
  const mock:typeof fetch=async(input,init)=>{
   const url=new URL(String(input)),method=String(init!.method),headers=new Headers(init!.headers);
   assert.equal(url.origin,'https://external-api.kalshi.com');assert.equal(init!.redirect,'error');
   const verifier=createVerify('sha256');verifier.update(headers.get('KALSHI-ACCESS-TIMESTAMP')!+method+url.pathname);verifier.end();
   assert.equal(verifier.verify({key:publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},
    Buffer.from(headers.get('KALSHI-ACCESS-SIGNATURE')!,'base64')),true);
   assert.equal(headers.get('KALSHI-ACCESS-KEY'),material.keyId);
   const body=init!.body?JSON.parse(String(init!.body)) as Record<string,unknown>:null;calls.push({url,body,method});
   const row=(await pool.query(method==='POST'?
    'SELECT id FROM public.v13_production_intent WHERE account_id=$1 AND client_order_id=$2':
    'SELECT id FROM public.v13_production_intent WHERE account_id=$1 AND exchange_order_id=$2',
    [f.scope.accountId,method==='POST'?body!.client_order_id:url.pathname.split('/').at(-1)])).rows[0];
   const reply=await f.transport.execute({operation:method==='POST'?'SUBMIT':'CANCEL',intentId:row.id,
    market:method==='POST'?String(body!.ticker):url.searchParams.get('market_ticker')!,
    orderId:method==='POST'?null:url.pathname.split('/').at(-1)!,body:body??{}},async send=>send());
   return new Response(method==='POST'?JSON.stringify({order_id:reply.orderId,client_order_id:body!.client_order_id}):'{}',
    {status:method==='POST'?201:200,headers:{'Content-Type':'application/json'}});
  };
  const signed=new OwnerSignedV3Transport(f.scope,material,mock,()=>f.at);
  await assert.rejects(signed.execute({operation:'SUBMIT',intentId:'fake',market:f.plan().market,orderId:null,body:{}},async send=>send()),
   /opaque_wire_fence_required/);
  const engine=new WarrenV3NativeExecution(f.ledger,f.scope,f.auth,f.reader,signed,()=>f.at);
  await wireEnvironment(async()=>{
   await engine.prepare(f.plan({side:'NO',priceMicros:300000}));const c=await engine.claimSubmit();
   assert.equal((await engine.execute(c.command!)).status,'ACKNOWLEDGED');
   assert.equal(calls[0]!.body!.price,'0.7000');assert.equal(calls[0]!.body!.side,'ask');
   assert.equal(calls[0]!.body!.post_only,true);assert.equal(calls[0]!.body!.reduce_only,false);
   assert.equal(calls[0]!.body!.subaccount,1);assert.equal(calls[0]!.body!.exchange_index,2);
   f.advance();await engine.reconcile();const cancel=await engine.tick(false,null);
   assert.equal((await engine.execute(cancel.command!)).status,'ACKNOWLEDGED');
   assert.equal(calls[1]!.method,'DELETE');assert.equal(calls[1]!.url.searchParams.get('subaccount'),'1');
   assert.equal(calls[1]!.url.searchParams.get('exchange_index'),'2');
   assert.equal(calls[1]!.url.searchParams.get('market_ticker'),f.plan().market);
   await assert.rejects(engine.execute(cancel.command!),/capability_missing_or_spent/);
  });
  assert.equal(calls.length,2);await f.conservation();
 });
 test('HTTP failure is not retried and no acknowledgment can release funds',async()=>{
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const material={keyId:randomUUID(),privateKey:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
  const f=await fixture({keyFingerprint:dedicatedSignerFingerprint(material.keyId,material.privateKey)!});
  let calls=0;const transport=new OwnerSignedV3Transport(f.scope,material,async()=>{
   calls++;return new Response('{}',{status:500});
  },()=>f.at);
  const engine=new WarrenV3NativeExecution(f.ledger,f.scope,f.auth,f.reader,transport,()=>f.at);
  await engine.prepare(f.plan());const c=await engine.claimSubmit();
  await wireEnvironment(async()=>{assert.equal((await engine.execute(c.command!)).status,'UNKNOWN');});
  await assert.rejects(engine.claimSubmit(),/send_not_admitted/);assert.equal(calls,1);
  assert.notEqual((await f.account()).reserved_micros,'0');await f.conservation();
 });

 test('an active wire fence cannot be replayed with another owner signer or altered body',async t=>{
  const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const material={keyId:randomUUID(),privateKey:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
  const fingerprint=dedicatedSignerFingerprint(material.keyId,material.privateKey)!;
  for(const mode of ['foreign-owner','changed-body'])await t.test(mode,async()=>{
   const f=await fixture({keyFingerprint:fingerprint}),g=await fixture({keyFingerprint:fingerprint});
   let calls=0;
   const signed=new OwnerSignedV3Transport(mode==='foreign-owner'?g.scope:f.scope,material,
    async()=>{calls++;return new Response('{}',{status:500});},()=>f.at);
   const transport={execute:async(request:import('./contracts').WireRequest,lastCheck:NativeWireGate)=>
    signed.execute(mode==='changed-body'?{...request,body:{...request.body,count:'2.00'}}:request,lastCheck)};
   const engine=new WarrenV3NativeExecution(f.ledger,f.scope,f.auth,f.reader,transport,()=>f.at);
   await engine.prepare(f.plan());const c=await engine.claimSubmit();
   await wireEnvironment(async()=>{assert.equal((await engine.execute(c.command!)).status,'UNKNOWN');});
   assert.equal(calls,0);assert.equal((await g.account()).reserved_micros,'0');
   await f.conservation();await g.conservation();
  });
 });

 test('SQL rejects omitted required JSON identity fields instead of accepting CHECK null',async()=>{
  const f=await fixture(),plan=f.plan();await f.engine.prepare(plan);
  const sourceId=randomUUID(),badPlan={...plan} as Partial<typeof plan>;delete badPlan.version;
  await assert.rejects(pool.query(`INSERT INTO private.strata_warren_v3_source
   (id,account_id,owner_user_id,crossing_key,plan_bytes,plan_digest) VALUES($1,$2,$3,$4,$5,$6)`,
   [sourceId,f.scope.accountId,f.scope.ownerId,plan.market+':wv3:'+sourceId,canonical(badPlan),digest(badPlan)]),{code:'23514'});
  const runtime=(await f.engine.status())!;
  const badState={...runtime.state,revision:runtime.state.revision+1} as Partial<typeof runtime.state>;
  delete badState.version;
  await assert.rejects(pool.query(`UPDATE private.strata_warren_v3_runtime
   SET revision=revision+1,state_bytes=$2,state_digest=$3 WHERE account_id=$1`,
   [f.scope.accountId,canonical(badState),digest(badState)]),{code:'23514'});
  const badEvent={type:'STOP',atMs:f.at};
  await assert.rejects(pool.query(`INSERT INTO private.strata_warren_v3_event
   (account_id,event_id,revision,event_bytes,event_digest,state_digest) VALUES($1,$2,900,$3,$4,$5)`,
   [f.scope.accountId,randomUUID(),canonical(badEvent),digest(badEvent),digest(runtime.state)]),{code:'23514'});
  assert.equal((await f.engine.status())!.state.revision,runtime.state.revision);await f.conservation();
 });
}
