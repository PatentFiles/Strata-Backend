import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {poolConfig} from '../lib/db/src/poolConfig.ts';
import {budgetPlan,runtimeBudget,sharedRuntimeConfig} from '../lib/db/src/sharedSessionBudget.ts';

const replicas={CHAMPION:1,WARREN:1,ROUTER:1,CRYPTO:1};
const steady={replicas,preflight:0,replacing:null,otherSessions:0};
const entry=s=>'/app/dist/'+(s==='CRYPTO'?'cryptoMain':'index')+'.mjs';
const env=s=>({STRATA_SHARED_SESSION_BUDGET:'serialized-v1',RAILWAY_REPLICA_ID:randomUUID(),
  ...(s==='CRYPTO'?{}:{STRATA_EXECUTION_RUNTIME_ROLE:s})});

test('bounded phases refuse extra sessions and unaccounted consumers',()=>{
  assert.deepEqual(budgetPlan(steady),{steady:11,required:11,remaining:4});
  assert.equal(budgetPlan({...steady,preflight:1}).remaining,3);
  for(const [s,n] of Object.entries({CHAMPION:15,WARREN:15,ROUTER:13,CRYPTO:12})){
    assert.equal(budgetPlan({...steady,replacing:s}).required,n);
    assert.throws(()=>budgetPlan({...steady,replacing:s,preflight:1}));
    assert.throws(()=>budgetPlan({...steady,replicas:{...replicas,[s]:2}}));
  }
  for(const extra of [{preflight:2},{otherSessions:1},{replacing:'other'},{replicas:{...replicas,other:1}}])
    assert.throws(()=>budgetPlan({...steady,...extra}));
});
test('off preserves normal pool, narrow opt-in retains TLS and routing',()=>{
  const base=poolConfig('postgresql://db.invalid/db',{});
  assert.equal(sharedRuntimeConfig(base,{},undefined),base);
  assert.equal(base.max,10);
  for(const [s,n] of Object.entries({CHAMPION:3,WARREN:2,ROUTER:2,CRYPTO:1})){
    const e=env(s),c=sharedRuntimeConfig(base,e,entry(s));
    assert.equal(c.max,n);
    assert.match(c.application_name,new RegExp('^strata-'+s+'-[a-f0-9]{8}$'));
    assert.equal(c.ssl,base.ssl);
    assert.equal(c.connectionTimeoutMillis,10000);
    assert.equal(sharedRuntimeConfig(base,{...e,PGAPPNAME:'strata-api:example'},entry(s)).application_name,undefined);
    for(const bad of [{STRATA_EXECUTION_RUNTIME_ROLE:'COMBINED'},{RAILWAY_REPLICA_ID:'missing'},
      {STRATA_SHARED_SESSION_BUDGET:'typo'},{STRATA_TELEMETRY_HEARTBEAT_ENABLED:'true'}])
      assert.throws(()=>runtimeBudget({...e,...bad},entry(s)));
    assert.throws(()=>runtimeBudget(e,entry(s==='CRYPTO'?'CHAMPION':'CRYPTO')));
  }
});

test('PG17 Unix-only disposable runtime, staggered preflight and replacement at role cap', {
  skip: process.env.STRATA_TEST_ISOLATED_POOL!=='true',timeout:45_000
},async()=>{
  assert.equal(process.env.NODE_ENV,'test');
  assert.equal(process.env.STRATA_OFFLINE_ORDERS_DISABLED,'true');
  for(const k of ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED'])
    assert.equal(process.env[k],'false');
  assert.ok(!Object.keys(process.env).some(k=>/DATABASE_URL|^PG(?!TZ$)|KALSHI|SUPABASE/.test(k)));
  const {Pool,Client}=createRequire(new URL('../lib/db/package.json',import.meta.url))('pg');
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'sp-'))),data=join(dir,'db');
  assert.match(dir,/^\/[\w\-./]+$/);
  const run=(f,...args)=>execFileSync(f,args,{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  assert.match(run('postgres','--version'),/ 17\./);
  const server={host:dir,port:49270,database:'postgres',connectionTimeoutMillis:2000};
  const admin=new Client({...server,user:'fixture'});
  const pools=new Set(), held=new Set();
  const open=(s)=>{
    const ctx=env(s), b=runtimeBudget(ctx,entry(s));
    const base={...server,user:'synthetic_session'};
    const primary=new Pool(sharedRuntimeConfig(base,ctx,entry(s)));
    const side=Array.from({length:b.writers},()=>new Pool({...base,max:1}));
    for(const p of [primary,...side])pools.add(p);
    return {primary,side,all:[primary,...side]};
  };
  const hold=async p=>{const c=await p.connect();held.add(c);return c};
  const release=c=>{held.delete(c);c.release()};
  const count=async()=>Number((await admin.query("select count(*) from pg_stat_activity where usename='synthetic_session'")).rows[0].count);
  const close=async ps=>{for(const p of ps){await p.end();pools.delete(p)}};
  let started=false;
  try{
    run('initdb','-D',data,'--auth=trust','--no-sync','-U','fixture','--no-locale','--set=shared_buffers=16MB');
    run('pg_ctl','-D',data,'-l',join(dir,'pg.log'),'-o',"-h '' -k "+dir+" -p 49270",'-w','start');
    started=true;
    await admin.connect();
    await admin.query('CREATE ROLE synthetic_session LOGIN CONNECTION LIMIT 15');
    const fleet=Object.fromEntries(Object.keys(replicas).map(s=>[s,open(s)]));
    const fill=async list=>{
      const cs=await Promise.all(list.flatMap(p=>Array.from({length:p.options.max},()=>hold(p))));
      for(const c of cs)release(c);
    };
    await fill([...pools]);
    assert.equal(await count(),11);
    const pre=new Pool({...server,user:'synthetic_session',max:1});pools.add(pre);
    await fill([pre]);assert.equal(await count(),12);
    await close([pre]);
    const waits=[], peaks=[];
    let completed=0;
    for(const s of ['CHAMPION','WARREN','ROUTER','CRYPTO']){
      const next=open(s);
      await fill(next.all);
      const n=await count();peaks.push(n);assert.equal(n,budgetPlan({...steady,replacing:s}).required);
      if(n===15){
        const extra=new Client({...server,user:'synthetic_session'});
        try{await assert.rejects(extra.connect(),{code:'53300'});}finally{await extra.end()}
      }
      for(let i=0;i<8;i++){
        const {CHAMPION:c,ROUTER:r,WARREN:w}=fleet;
        // Hold an advisory/outer checkout and a nested read, plus history and a worker.
        const cs=await Promise.all([c.primary,c.primary,r.primary,w.primary].map(hold));
        const check=async p=>{
          const t=performance.now(),client=await hold(p);
          waits.push(performance.now()-t);
          try{await client.query('SELECT pg_sleep(0.002)');completed++}finally{release(client)}
        };
        try{
          // Route lookup, control and recovery must each make progress with these holds.
          await Promise.all([c.primary,r.primary,w.primary].map(check));
          await Promise.all([...pools].flatMap(p=>[check(p),check(p),check(p)]));
        }finally{cs.forEach(release)}
        assert.equal(await count(),n);
        for(const p of pools)assert.equal(p.waitingCount,0);
      }
      await close(next.all);
    }
    assert.equal(held.size,0);
    waits.sort((a,b)=>a-b);
    console.log(JSON.stringify({steady:11,predeploy:12,peaks,completed,
      p95Ms:+waits[Math.floor(.95*waits.length)].toFixed(2),maxMs:+waits.at(-1).toFixed(2),orders:0}));
  }finally{
    for(const c of held)c.release(true);
    await close(pools);await admin.end();
    if(started)run('pg_ctl','-D',data,'-m','fast','-w','stop');
    rmSync(dir,{recursive:true,force:true});
  }
});

test('Router history, account list and exports share one bulk slot until query completion',async()=>{
  const require=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url));
  const {build}=require('esbuild');
  const result=await build({entryPoints:[new URL('../artifacts/api-server/src/routes/liveHistoryRouter.ts',import.meta.url).pathname],
    write:false,platform:'node',format:'cjs',bundle:true,external:['express'],plugins:[{name:'synthetic-reads',
    setup(b){b.onResolve({filter:/liveHistory(Export|ReadModel)$/},()=>({path:'reads',namespace:'synthetic'}));
    b.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:`
      export class LiveHistoryRequestError extends Error {}
      export const readLiveHistory=()=>globalThis.read(),readLiveHistoryAccounts=readLiveHistory,readLiveHistoryExportBatch=readLiveHistory;
    `}))}}]});
  const {runInNewContext}=await import('node:vm');
  const mod={exports:{}};
  let unblock,reads=0;
  const env=envForRouter();
  function envForRouter(){return {STRATA_SHARED_SESSION_BUDGET:'serialized-v1',STRATA_EXECUTION_RUNTIME_ROLE:'ROUTER'}}
  const loaded=runInNewContext('(function(require,module,exports){'+result.outputFiles[0].text+'})',
    {process:{env},read:()=>{reads++;return new Promise(r=>{unblock=r})}});
  loaded(require,mod,mod.exports);
  const router=mod.exports.createLiveHistoryRouter(()=>{});
  const handlers=router.stack.map(l=>l.route.stack.at(-1).handle);
  assert.equal(handlers.length,3);
  const response=()=>({statusCode:200,locals:{strata:{subject:randomUUID()}},setHeader(){},
    status(n){this.statusCode=n;return this},json(){}});
  for(const handler of handlers){
    const a=response(),busy=handler({query:{}},a);
    a.destroyed=true;
    for(const second of handlers){
      const b=response();
      await second({query:{}},b);
      assert.equal(b.statusCode,429);
    }
    unblock({});await busy;
  }
  assert.equal(reads,3);
});

test('database entry selects the original default or one verified capped pool before checkout',async()=>{
  const api=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url));
  const db=createRequire(new URL('../lib/db/package.json',import.meta.url));
  const {runInNewContext}=await import('node:vm');
  const {EventEmitter}=await import('node:events');
  const built=await api('esbuild').build({entryPoints:[new URL('../lib/db/src/index.ts',import.meta.url).pathname],
    platform:'node',format:'cjs',packages:'external',bundle:true,write:false});
  const launch=(profile,service='CHAMPION',suffix='')=>{
    const mod={exports:{}},proc=new EventEmitter();
    proc.argv=['node',entry(service)];
    proc.env={...profile,DATABASE_URL:'postgresql://db.invalid/db'+suffix};
    let timers=0;
    const invoke=runInNewContext('(function(require,module,exports){'+built.outputFiles[0].text+'})',
      {URL,process:proc,clearInterval(){},setInterval(){timers++;return {unref(){}}}});
    invoke(db,mod,mod.exports);
    return {pool:mod.exports.pool,timers};
  };
  for(const [config,service,max,timer] of [
    [{},'CHAMPION',10,0],[{STRATA_SHARED_SESSION_BUDGET:'off'},'WARREN',10,0],
    ...Object.entries({CHAMPION:3,WARREN:2,ROUTER:2,CRYPTO:1}).map(([k,n])=>[env(k),k,n,1]),
  ]){
    const {pool,timers}=launch(config,service);
    try{
      assert.equal(pool.totalCount,0);
      assert.equal(pool.options.max,max);
      assert.equal(pool.options.ssl.rejectUnauthorized,true);
      assert.equal(pool.options.ssl.servername,'db.invalid');
      assert.equal(pool.options.connectionTimeoutMillis,10000);
      assert.equal(timers,timer);
      assert.equal(pool.listenerCount('error'),1);
    }finally{await pool.end();}
    assert.throws(()=>launch(config,service,'?sslmode=disable'),/database_tls_verification_required/);
  }
  for(const bad of [{STRATA_SHARED_SESSION_BUDGET:'unknown'}, {STRATA_SHARED_SESSION_BUDGET:''},
    {...env('CHAMPION'),STRATA_TELEMETRY_HEARTBEAT_ENABLED:'true'}])
    assert.throws(()=>launch(bad),/shared_session_inventory_unproven/);
});
