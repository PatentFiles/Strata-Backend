import test from 'node:test';import assert from 'node:assert/strict';import {Pool} from 'pg';import express from 'express';import {once} from 'node:events';import type {AddressInfo} from 'node:net';
import {createIndependentWarrenStatus} from '../warren-value/v3/ownerStatus';import {warrenIndependentRouter} from '../../routes/warrenIndependent';
const url=process.env.V13_DISPOSABLE_DATABASE_URL;assert.ok(url);const parsed=new URL(url);assert.equal(parsed.hostname,'127.0.0.1');assert.match(parsed.pathname,/^\/(v13_runtime_|v13_disposable_|strata_disposable_)[A-Za-z0-9_]+$/);
const pool=new Pool({connectionString:url,max:2}),a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
test('independent status is owner-bound, read-only, no-orders and cannot turn evaluation into live selection',async t=>{
 let server:ReturnType<express.Express['listen']>|undefined;const c=await pool.connect();
 try{
  await c.query(`DROP SCHEMA IF EXISTS private CASCADE;CREATE SCHEMA private;DROP TABLE IF EXISTS public.v13_production_account CASCADE;CREATE TABLE public.v13_production_account(id text PRIMARY KEY,owner_user_id uuid NOT NULL,subaccount integer,exchange_index integer);
   CREATE TABLE private.strata_owner_bot_selection(execution_account_id text PRIMARY KEY,owner_user_id uuid NOT NULL,bot_id text);
   CREATE ROLE wv3_status_reader;GRANT USAGE ON SCHEMA public,private TO wv3_status_reader;GRANT SELECT ON public.v13_production_account,private.strata_owner_bot_selection TO wv3_status_reader;`);
  await c.query(`INSERT INTO public.v13_production_account VALUES('owned-a',$1,1,2),('owned-b',$2,1,2)`,[a,b]);
  await c.query(`INSERT INTO private.strata_owner_bot_selection VALUES('owned-a',$1,'warren-buffett-delayed-cross-v1'),('owned-b',$2,'v13-champion-2-c52-confirm53')`,[a,b]);
  await c.query('BEGIN READ ONLY');await c.query('SET LOCAL ROLE wv3_status_reader');
  let loaded=0;const service=createIndependentWarrenStatus({db:c,runtimeRole:()=> 'WARREN',qualification:()=>{loaded++;return null;}});
  const status=await service.status(a);assert.equal(status.ok,true);assert.equal(status.accountId,'owned-a');assert.equal(status.liveActivationReady,false);assert.equal(status.selectedForLiveTrading,false);assert.equal(status.ordersSubmitted,0);
  await assert.rejects(service.status(b),/owned_warren_account_required/);await assert.rejects(service.status('bad-id'),/owner_identity_invalid/);assert.equal(loaded,1);
  await assert.rejects(createIndependentWarrenStatus({db:c,runtimeRole:()=> 'CHAMPION',qualification:()=>assert.fail('no artifact read')}).status(a),/isolated_runtime_required/);
  const app=express();app.use(express.json());app.use('/independent',warrenIndependentRouter((req,res,next)=>{
   if(req.get('authorization')!=='Bearer fixture-verified-aal2')return void res.status(401).json({error:'Unauthorized'});res.locals.strata={subject:a};next();},service));
  server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port+'/independent';
  await t.test('status request takes owner only from authenticated middleware, never query/body',async()=>{
   assert.equal((await fetch(origin)).status,401);const headers={authorization:'Bearer fixture-verified-aal2'};
   const r=await fetch(origin,{headers});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal((await r.json() as {accountId:string}).accountId,'owned-a');
   for(const query of ['?owner='+b,'?accountId=owned-b','?activate=true'])assert.equal((await fetch(origin+query,{headers})).status,400);
   for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal((await fetch(origin,{method,headers:{...headers,'content-type':'application/json'},body:'{}'})).status,405);
  });
  assert.equal((await c.query('SELECT count(*)::int AS n FROM public.v13_production_account')).rows[0].n,2);
  await c.query('ROLLBACK');await c.query('BEGIN');await c.query('SET LOCAL ROLE wv3_status_reader');
  await assert.rejects(c.query("UPDATE public.v13_production_account SET id='changed'"),/permission denied/);
 }finally{try{await c.query('ROLLBACK');}catch{}c.release();if(server){server.close();await once(server,'close');}await pool.end();}
});
