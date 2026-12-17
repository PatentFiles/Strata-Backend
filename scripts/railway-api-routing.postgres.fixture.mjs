import {strict as assert} from 'node:assert';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {Socket} from 'node:net';
import {request} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {routeEnvironment,admitRoute,routeListener,activateRoute} from './railway-api-routing.mjs';
const {Client}=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url))('pg');
const id=n=>'ad122aff-8bcc-441a-8950-'+String(n).padStart(12,'0');
const manifest={revision:'b'.repeat(40),tree:'c'.repeat(40),sourceSha256:'e'.repeat(64)};
const config=n=>({STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:'true',STRATA_RAILWAY_ROUTED_CUTOVER:'true',
 RAILWAY_DEPLOYMENT_ID:id(n),RAILWAY_SERVICE_ID:id(90),RAILWAY_ENVIRONMENT_ID:id(91),
 RAILWAY_GIT_COMMIT_SHA:manifest.revision,DATABASE_URL:'postgres://db.'+'a'.repeat(20)+'.supabase.co/test'});
const env=n=>routeEnvironment(config(n),manifest);

export async function routingChecks(root,setup,t){
 const saved=Socket.prototype.connect, originalFetch=globalThis.fetch;
 const clients=[];
 let admissions=0,denials=0;
 const deny=async(p,re)=>{await assert.rejects(p,re);denials++;};
 const local=async(n)=>{
  const c=new Client({host:root,user:'fixture_login',database:'postgres',
   application_name:n?env(n).PGAPPNAME:'legacy_api',connectionTimeoutMillis:3000,statement_timeout:3000});
  await c.connect();clients.push(c);return c;
 };
 try{
  // Permit only this test's private PG and HTTP Unix sockets, never IP.
  Socket.prototype.connect=function(...args){
   const first=Array.isArray(args[0])?args[0][0]:args[0];
   const target=typeof first==='string'?first:first?.path;
   assert.ok([join(root,'.s.PGSQL.5432'),join(root,'route.sock')].includes(target),'external socket rejected');
   return saved.apply(this,args);
  };
  globalThis.fetch=()=>{throw Error('fetch blocked');};
  const app=()=>{};
  assert.equal(routeListener(app,null,{}),app);
  assert.deepEqual(routeEnvironment({},{}),{});
  for(const change of [{RAILWAY_DEPLOYMENT_ID:'x'},{STRATA_RAILWAY_ROUTED_CUTOVER:'yes'},
    {DATABASE_URL:'postgres://pooler.supabase.com/db'},
    {DATABASE_URL:config(1).DATABASE_URL+'?application_name=stale'}])
   assert.throws(()=>routeEnvironment({...config(1),...change},manifest));
  const old=await local(0),a=await local(1),b=await local(2),c=await local(3);
  const stage=async(client,n,expected='staged')=>{
   assert.equal(await admitRoute(client,env(n),'stage'),expected);admissions++;
  };
  const serve=async(client,n,expected='switching')=>{
   assert.equal(await admitRoute(client,env(n),'serve'),expected);admissions++;
  };
  await deny(admitRoute(a,env(1),'stage'),/does not exist/);
  setup(`
   CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
   ALTER TABLE private.kalshi_account_worker_lease ADD COLUMN holder_id text,
    ADD COLUMN fencing_token bigint DEFAULT 1;
   GRANT UPDATE ON private.kalshi_account_worker_lease TO strata_api_runtime;
   GRANT INSERT,UPDATE ON private.strata_owner_arm_attempt TO strata_api_runtime;
  `);
  setup(readFileSync(new URL('../docs/qualification/railway-replacement-routing.sql',import.meta.url),'utf8'));
  const lease="UPDATE private.kalshi_account_worker_lease SET ";
  const arm=lease+"arm_requested=true WHERE id='a'";
  const start=lease+"state='owned',holder_id='h',fencing_token=fencing_token+1 WHERE id='a'";
  const stop=lease+"arm_requested=false,state='released' WHERE id='a'";
  const pending="INSERT INTO private.strata_owner_arm_attempt VALUES ('a',7,'PREPARING',now()+interval '15 minutes')";
  await old.query(arm);await old.query(stop); // inert before the first deploy
  await deny(admitRoute(a,env(1),'serve'),/not_staged/);
  await deny(admitRoute(old,env(1),'stage'),/Expected/);
  await deny(a.query('UPDATE private.strata_api_route_head_v1 SET active_id=NULL'),/permission denied/);
  await stage(a,1);
  // Legacy #536 gets the start first. The new route must lose, even with an
  // uncommitted start or an in-flight, currently unarmed preparation.
  await old.query('BEGIN');await old.query(arm);await old.query(start);
  await deny(admitRoute(a,env(1),'serve'),/could not obtain lock/);
  await old.query('COMMIT');await deny(admitRoute(a,env(1),'serve'),/workers_idle/);
  const directServe=()=>a.query('SELECT private.strata_route_image_v1($1,$2,$3,$4,$5,$6,$7)',
   ['serve',id(1),id(91),id(90),manifest.revision,manifest.tree,manifest.sourceSha256]);
  await deny(directServe(),/workers_idle/);
  await old.query(stop);await old.query(pending);
  await deny(admitRoute(a,env(1),'serve'),/starts_idle/);
  await old.query("UPDATE private.strata_owner_arm_attempt SET state='INTERRUPTED' WHERE execution_account_id='a'");
  setup("UPDATE public.v13_production_account SET reserved_micros=100 WHERE id='b'");
  await deny(admitRoute(a,env(1),'serve'),/capital_idle/);
  setup("UPDATE public.v13_production_account SET reserved_micros=0");
  await old.query(arm);await old.query(stop); // prior routing survives failed handoff
  // Hold transaction after fleet read. A legacy START issued under an older
  // snapshot must see the committed destination, never the predecessor.
  let late;
  const beforeCommit={query:async(sql,args)=>{
   if(sql==='COMMIT'){
    late=assert.rejects(old.query(arm),/retired_instance/);
    await waitBlocked(a,old);
   }
   return a.query(sql,args);
  }};
  await serve(beforeCommit,1);await late;denials++;
  await deny(old.query(pending),/retired_instance/);
  await deny(old.query(start),/retired_instance/);
  await deny(admitRoute(a,{...env(1),STRATA_RUNTIME_TREE:'d'.repeat(40)},'serve'),/image_changed/);
  await deny(admitRoute(b,{...env(2),RAILWAY_SERVICE_ID:id(3)},'stage'),/service_changed/);
  await stage(b,2);await stage(c,3);
  await deny(admitRoute(b,env(2),'serve'),/superseded/);
  await deny(admitRoute(b,env(2),'stage'),/superseded/);
  await a.query(arm);await a.query(start);
  await serve(a,1,'current'); // same-image crash recovery
  await deny(admitRoute(c,env(3),'serve'),/workers_idle/);
  await old.query(lease+"heartbeat_at=clock_timestamp() WHERE id='a'");
  await old.query(lease+"arm_requested=false WHERE id='a'");
  await deny(old.query(arm),/retired_instance/);
  await old.query(stop);
  await old.query(lease+"state='killed',account_kill=true WHERE id='b'");
  // Simulate an uncertain commit: state is durable; no implicit retries.
  const lost={query:async(sql,args)=>{
   const answer=await c.query(sql,args);
   if(sql==='COMMIT')throw Error('lost acknowledgement');
   return answer;
  }};
  await deny(admitRoute(lost,env(3),'serve'),/lost acknowledgement/);
  await serve(c,3,'current');
  await deny(admitRoute(a,env(1),'serve'),/superseded/);
  await deny(a.query(arm),/retired_instance/);
  await c.query(arm);await c.query(stop);
  let released=false;
  await deny(activateRoute({connect:async()=>({connection:{stream:{authorized:false,encrypted:true}},release:v=>{released=v;}})},env(3)),/assert/i);
  assert.equal(released,true);
  // Only simulate the already-verified TLS flag for this socket-only HTTP
  // harness. PG logic, restricted login, and routing transaction are real.
  let proceed,callbacks=0,hits=0;
  const hold=new Promise(r=>{proceed=r;});
  const pool={connect:async()=>{await hold;return {query:c.query.bind(c),
   connection:{stream:{authorized:true,encrypted:true}},release:failed=>{assert.equal(failed,false);}};}};
  const path=join(root,'route.sock');
  const server=routeListener((req,res)=>{hits++;res.end('ok');},pool,env(3))
   .listen(path,undefined,err=>{assert.ifError(err);callbacks++;});
  try{
   await once(server,'listening');
   const get=()=>new Promise((ok,no)=>request({socketPath:path,path:'/api/healthz',agent:false},
     res=>{res.resume();ok(res.statusCode);}).on('error',no).end());
   assert.equal(await get(),503);assert.equal(callbacks,0);assert.equal(hits,0);
   proceed();
   for(let i=0;i<100&&callbacks===0;i++)await new Promise(r=>setTimeout(r,10));
   assert.equal(callbacks,1);assert.equal(await get(),200);assert.equal(hits,1);
  }finally{server.close();}
  setup('ALTER TABLE private.kalshi_account_worker_lease DISABLE TRIGGER strata_api_route_worker');
  await deny(admitRoute(c,env(3),'serve'),/Expected/);
  setup('ALTER TABLE private.kalshi_account_worker_lease ENABLE TRIGGER strata_api_route_worker');
  t.diagnostic('routing admissions '+admissions+' denials '+denials+'; Unix-only health 503 -> 200');
 }finally{
  await Promise.all(clients.map(c=>c.end()));
  Socket.prototype.connect=saved;globalThis.fetch=originalFetch;
 }
}
async function waitBlocked(observer,waiter){
 for(let n=0;n<80;n++){
  const rows=await observer.query('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1::integer)) AS waiting',[waiter.processID]);
  if(rows.rows[0].waiting)return;
  await new Promise(r=>setTimeout(r,10));
 }
 throw Error('expected real row lock contention');
}
