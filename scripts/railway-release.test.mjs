import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {ensureBuildCheckout} from './railway-build.mjs';
import {releaseFeatures,releaseEnvironment} from './railway-launch.mjs';
const sha='a'.repeat(40),tree='b'.repeat(40),digest='c'.repeat(64);
const build={revision:sha,tree,sourceSha256:digest,dirty:false,provenance:'git-at-build'};
const env={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:sha};
test('arbitrary future main releases do not require a manually maintained hash',()=>{
 for(const revision of ['d'.repeat(40),'e'.repeat(40)]){
  const old={...env,RAILWAY_GIT_COMMIT_SHA:revision,LIVE_EXECUTION_ENABLED:'false',SECRET_SENTINEL:'retained'};
  for(const [legacy,enabled] of releaseFeatures){old[legacy]=sha;old[enabled]='true';}
  const next=releaseEnvironment(old,{...build,revision});
  for(const [legacy] of releaseFeatures)assert.equal(next[legacy],revision);
  assert.equal(next.LIVE_EXECUTION_ENABLED,'false');assert.equal(next.SECRET_SENTINEL,'retained');
  assert.equal(old.STRATA_LIVE_BRTI_SHA,sha,'input configuration is not mutated');
 }
});
test('disabled or absent features never inherit an old deployment hash as consent',()=>{
 for(const value of [undefined,'false','TRUE','1']){
  const old={...env};for(const [legacy,enabled] of releaseFeatures){old[legacy]=sha;old[enabled]=value;}
  const next=releaseEnvironment(old,build);
  for(const [legacy] of releaseFeatures)assert.equal(next[legacy],undefined);
 }
});
test('build integrity, actual deployment identity and protected branch still fail closed',()=>{
 for(const change of [{revision:'d'.repeat(40)},{dirty:true},{dirty:null},{tree:null},{sourceSha256:'bad'},{provenance:'provider-commit-at-build'}])assert.throws(()=>releaseEnvironment(env,{...build,...change}));
 for(const change of [{NODE_ENV:'test'},{RAILWAY_GIT_BRANCH:'feature'},{RAILWAY_GIT_COMMIT_SHA:'unknown'}])assert.throws(()=>releaseEnvironment({...env,...change},build));
});
test('real local Git build proof accepts a new commit and rejects modified source',()=>{
 const dir=mkdtempSync(join(tmpdir(),'strata-release-test-'));
 const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  git('init','-q');git('config','user.email','offline@example.invalid');git('config','user.name','Offline test');
  writeFileSync(join(dir,'source.txt'),'first\n');git('add','.');git('commit','-qm','first');
  const first=git('rev-parse','HEAD');assert.equal(ensureBuildCheckout(dir,{...env,RAILWAY_GIT_COMMIT_SHA:first}).revision,first);
  writeFileSync(join(dir,'source.txt'),'second\n');assert.throws(()=>ensureBuildCheckout(dir,{...env,RAILWAY_GIT_COMMIT_SHA:first}));
  git('add','.');git('commit','-qm','second');const second=git('rev-parse','HEAD');
  assert.equal(ensureBuildCheckout(dir,{...env,RAILWAY_GIT_COMMIT_SHA:second}).revision,second);
  assert.throws(()=>ensureBuildCheckout(dir,{...env,RAILWAY_GIT_COMMIT_SHA:first}));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('release scripts contain no fixed Git literals or account-maintenance gates',()=>{
 for(const file of ['railway-build.mjs','railway-launch.mjs','railway-preflight.mjs','railway-preflight-connect.mjs']){
  const text=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.doesNotMatch(text,/['"][0-9a-f]{40}['"]/);
  assert.doesNotMatch(text,/strata_maintenance_|strata_pin_fence|owner_maintenance|UPDATE\s+(?:public\.)?v13_production_account|DELETE\s+FROM|INSERT\s+INTO/i);
 }
});

import {checkReplacement, idleSql} from './railway-replacement-guard.mjs';
const clear = {visible:true,workers_idle:true,starts_idle:true,capital_idle:true,
 intents_idle:true,protective_idle:true,withdrawals_idle:true};

test('replacement only: every check must be literally true, rollback even on refusal',async()=>{
 const cases=[[],[clear,clear],[{}],[{...clear,visible:1}],Error('cancelled'),
  ...Object.keys(clear).flatMap(k=>[false,null,undefined].map(v=>[{...clear,[k]:v}]))];
 for(const rows of cases){
  const statements=[];
  await assert.rejects(checkReplacement({async query(sql,args){
   statements.push(sql);
   if(sql===idleSql){
    assert.deepEqual(args,[false]);
    if(rows instanceof Error)throw rows;
    return {rows};
   }
  }},{}));
  assert.equal(statements[0],'BEGIN READ ONLY');
  assert.equal(statements.at(-1),'ROLLBACK');
  assert.equal(statements.filter(s=>s===idleSql).length,1);
 }
});
test('replacement only: deployment check is called before success and never on API cold boot',async()=>{
 for(const enabled of ['true','false','TRUE',undefined]){
  let n=0;
  assert.deepEqual(await checkReplacement({async query(sql,args){
   if(sql===idleSql){n++;assert.deepEqual(args,[enabled==='true']);return {rows:[clear]};}
  }},{STRATA_ECONOMIC_EXIT_FINALITY_ENABLED:enabled}),clear);
  assert.equal(n,1);
 }
 const preflight=readFileSync(new URL('railway-preflight.mjs',import.meta.url),'utf8');
 assert.match(preflight,/await checkReplacement\(client,process.env\)[\s\S]*event:'railway_readiness'/);
 assert.doesNotMatch(readFileSync(new URL('railway-launch.mjs',import.meta.url),'utf8'),/checkReplacement/);
});

import {createRequire} from 'node:module';
import {routeEnvironment,routeListener} from './railway-api-routing.mjs';
test('opt-in uses the shared pg client startup tag without changing disabled launches',()=>{
 const {Client}=createRequire(new URL('../artifacts/api-server/package.json',import.meta.url))('pg');
 const identity='11111111-1111-4111-8111-111111111111';
 const e={...env,RAILWAY_ENVIRONMENT_ID:identity,RAILWAY_SERVICE_ID:identity,RAILWAY_DEPLOYMENT_ID:identity,
  DATABASE_URL:'postgres://db.'+'a'.repeat(20)+'.supabase.co/test'};
 const enabled={...e,STRATA_RAILWAY_ROUTED_CUTOVER:'true'};
 const tagged=routeEnvironment(releaseEnvironment(enabled,build),build);
 assert.equal(e,routeEnvironment(e,build));
 const app=()=>{};assert.equal(routeListener(app,null,e),app);
 const previous=process.env.PGAPPNAME;
 try{
  process.env.PGAPPNAME=tagged.PGAPPNAME;
  // Inspect the driver parameters without connecting to any host.
  const pg=new Client({connectionString:e.DATABASE_URL});
  assert.equal(pg.getStartupConf().application_name,'strata-api:'+identity);
 }finally{if(previous===undefined)delete process.env.PGAPPNAME;else process.env.PGAPPNAME=previous;}
 for(const change of [{RAILWAY_DEPLOYMENT_ID:undefined},{RAILWAY_SERVICE_ID:undefined},
   {RAILWAY_ENVIRONMENT_ID:undefined},{DATABASE_URL:e.DATABASE_URL+'?options=-cfoo=1'}])
  assert.throws(()=>routeEnvironment({...enabled,...change},build));
});

test('Warren and router never activate Champion cutover even with an inherited switch',()=>{
 for(const role of ['WARREN','ROUTER']){
  const e={...env,STRATA_EXECUTION_RUNTIME_ROLE:role,STRATA_RAILWAY_ROUTED_CUTOVER:'true'};
  const app=()=>{};assert.equal(routeEnvironment(e,build),e);assert.equal(routeListener(app,null,e),app);
 }
 const source=readFileSync(new URL('railway-preflight.mjs',import.meta.url),'utf8');
 assert.match(source,/if\(championRuntime\)\{[\s\S]*await checkReplacement\(client,process.env\)/);
});

test('Champion replacement scope excludes only exact owned Warren accounts without changing legacy query',async()=>{
 const {championIdleSql,idleSql,replacementReadSql}=await import('./railway-replacement-guard.mjs');
 assert.equal(replacementReadSql({}),idleSql);assert.equal(replacementReadSql({STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION'}),championIdleSql);
 assert.match(championIdleSql,/b.owner_user_id=a.owner_user_id/);
 assert.match(championIdleSql,/WHERE b.bot_id='warren-buffett-delayed-cross-v1'/);
 assert.equal((championIdleSql.match(/NOT EXISTS\(SELECT FROM excluded_warren w/g)??[]).length,8);
 for(const token of ['workers_idle','starts_idle','capital_idle','intents_idle','protective_idle','withdrawals_idle'])assert.ok(championIdleSql.includes(token));
});

import {classifyReadinessError,connectReadinessClient,launchFailureReason,sanitizedReadinessFailure} from './railway-preflight-connect.mjs';

test('session pool exhaustion is classified without echoing connection secrets',()=>{
 const secret='postgresql://runtime:super-secret@db.example.supabase.co:5432/postgres';
 const pool=classifyReadinessError(Object.assign(Error('(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15 '+secret),{code:'XX000'}));
 assert.deepEqual(pool,{retryable:true,stage:'database_pool',code:'EMAXCONNSESSION'});
 const tls=classifyReadinessError(Error('unable to verify the first certificate'));
 assert.equal(tls.retryable,false);assert.equal(tls.stage,'database_tls');
 const auth=classifyReadinessError(Error('password authentication failed for user runtime'));
 assert.equal(auth.stage,'database_auth');assert.equal(auth.retryable,false);
 const logged=JSON.stringify(sanitizedReadinessFailure('database_connect',Error('EMAXCONNSESSION '+secret)));
 assert.match(logged,/database_pool/);assert.match(logged,/EMAXCONNSESSION/);
 assert.doesNotMatch(logged,/super-secret|postgresql:|DATABASE_URL/);
 assert.equal(launchFailureReason(Object.assign(Error('ENOENT: '+secret),{code:'ENOENT'})),'build_manifest_missing');
 assert.equal(launchFailureReason(Object.assign(Error('identity'),{code:'ERR_ASSERTION'})),'identity_assertion');
});

test('preflight retries session-pool exhaustion and still fails closed on TLS errors',async()=>{
 let created=0,ended=0;
 const sleeps=[];
 const client=await connectReadinessClient(()=>{
  created++;
  return {async connect(){if(created<3)throw Error('(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15');},async end(){ended++;}};
 },{attempts:5,delayMs:1,sleep:async ms=>{sleeps.push(ms);}});
 assert.equal(created,3);assert.equal(ended,2);assert.deepEqual(sleeps,[1,1]);
 assert.equal(typeof client.connect,'function');
 await assert.rejects(connectReadinessClient(()=>({async connect(){throw Error('unable to verify the first certificate');},async end(){}}),{attempts:4,delayMs:1,sleep:async()=>{}}),/unable to verify/);
 let attempts=0;
 await assert.rejects(connectReadinessClient(()=>{attempts++;return {async connect(){throw Error('(ECHECKOUTFAILED) checkout failed due to max clients');},async end(){}};},{attempts:3,delayMs:1,sleep:async()=>{}}),/ECHECKOUTFAILED/);
 assert.equal(attempts,3);
 const preflight=readFileSync(new URL('railway-preflight.mjs',import.meta.url),'utf8');
 const launch=readFileSync(new URL('railway-launch.mjs',import.meta.url),'utf8');
 assert.match(preflight,/connectReadinessClient/);
 assert.match(preflight,/sanitizedReadinessFailure/);
 assert.match(launch,/launchFailureReason/);
 assert.doesNotMatch(preflight,/DATABASE_URL\}/);
});


import {checkOwnerActivationReadbackSchema} from './owner-activation-readback-preflight.mjs';
test('Warren deployment refuses missing or invalid ARM lookup indexes and progress schema',async()=>{
 const ready={activation_lookup_index:true,strike_decision_lookup_index:true,arm_progress_column:true,arm_progress_trigger:true};
 assert.deepEqual(await checkOwnerActivationReadbackSchema({query:async()=>({rows:[ready]})}),ready);
 for(const field of Object.keys(ready))
  await assert.rejects(checkOwnerActivationReadbackSchema({query:async()=>({rows:[{...ready,[field]:false}]})}),
   /owner_activation_readback_schema_unverified/);
 await assert.rejects(checkOwnerActivationReadbackSchema({query:async()=>({rows:[]})}),/owner_activation_readback_schema_unverified/);
 const preflight=readFileSync(new URL('railway-preflight.mjs',import.meta.url),'utf8');
 assert.match(preflight,/STRATA_EXECUTION_RUNTIME_ROLE==='WARREN'[\s\S]*checkOwnerActivationReadbackSchema\(client\)/);
});

test('retry admission leaves time for unchanged checks under slow transient failures',async()=>{
 let elapsed=0,calls=0,ends=0;
 const run=()=>connectReadinessClient(()=>({
  async connect(){calls++;elapsed+=10_000;throw Error('timeout expired');},
  async end(){ends++;elapsed+=1500;},
 }),{now:()=>elapsed,random:()=>0.99,sleep:async ms=>{elapsed+=ms;}});
 await assert.rejects(run(),/timeout expired/);
 assert.equal(calls,4);assert.equal(ends,calls);
 assert.equal(elapsed,75850);
 assert.ok(elapsed<90_000);
});
test('staggered admission waits, oversleep and expiry never invite a late connection',async()=>{
 for(const jitter of [0,0.5,0.999]){
  let elapsed=0,calls=0,ends=0;const waits=[];
  await assert.rejects(connectReadinessClient(()=>({
   async connect(){calls++;throw Object.assign(Error('pool'),{code:'EMAXCONNSESSION'});},
   async end(){ends++;},
  }),{now:()=>elapsed,random:()=>jitter,sleep:async ms=>{waits.push(ms);elapsed+=ms;if(calls===2)elapsed+=90_000;}}),/database_connect_budget/);
  assert.deepEqual(waits,[3000+Math.floor(jitter*3000),6000+Math.floor(jitter*6000)]);
  assert.equal(calls,2);assert.equal(ends,2);
 }
 let calls=0,ends=0,elapsed=0;
 await assert.rejects(connectReadinessClient(()=>({
  async connect(){calls++;elapsed=90_001;},async end(){ends++;}
 }),{now:()=>elapsed}),/database_connect_budget/);
 assert.equal(calls,1);assert.equal(ends,1);
});
test('failed close aborts admission before a second client is created',async()=>{
 let calls=0;
 await assert.rejects(connectReadinessClient(()=>({
  async connect(){calls++;throw Error('EMAXCONNSESSION');},
  async end(){throw Error('close failed');}
 })),/close failed/);
 assert.equal(calls,1);
});
test('permanent failures win over transient text and no diagnostic echoes opaque values',async()=>{
 for(const [code,message] of [['ERR_TLS_CERT_ALTNAME_INVALID','connection timeout'],['28P01','EMAXCONNSESSION'],
   ['42501','max clients reached in session mode'],['','database_tls_ca_invalid secret private'],['PRIVATE_DATA','timeout detail private']]){
  let calls=0;
  const error=Object.assign(Error(message),{code});
  await assert.rejects(connectReadinessClient(()=>({
   async connect(){calls++;throw error;},async end(){}
  })),e=>e===error);
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(sanitizedReadinessFailure('database_connect',error)),/private/i);
 }
 assert.equal(sanitizedReadinessFailure('candidate_routing',Error('EMAXCONNSESSION')).stage,'candidate_routing');
});
test('driver and close watchdogs terminate a hung attempt without overlapping a retry',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 for(const hang of ['connect','end']){
  let calls=0,destroys=0;
  const run=connectReadinessClient(()=>({
   connection:{stream:{destroy(){destroys++;}}},
   async connect(){calls++;if(hang==='connect')return new Promise(()=>{});throw Error('EMAXCONNSESSION');},
   async end(){if(hang==='end')return new Promise(()=>{});}
  }));
  const check=assert.rejects(run,/database_connect_budget/);
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(hang==='connect'?10_500:2000);
  await check;assert.equal(calls,1);assert.equal(destroys,1);
 }
});
