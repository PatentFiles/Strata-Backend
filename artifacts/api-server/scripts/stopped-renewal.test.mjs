import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync,realpathSync,copyFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import {releaseEnvironment} from '../../../scripts/railway-launch.mjs';
import {stoppedRenewalPort,renewalHealthStatus} from '../../../scripts/railway-stopped-renewal.mjs';

const revision='a'.repeat(40);
const manifest=Object.freeze({version:'STRATA_BUILD_V1',executionAuthority:'NONE',revision,
 tree:'b'.repeat(40),sourceSha256:'c'.repeat(64),dirty:false,provenance:'git-at-build'});
const input=Object.freeze({NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',
 RAILWAY_GIT_COMMIT_SHA:revision,STRATA_EXECUTION_RUNTIME_ROLE:'CHAMPION',
 STRATA_STOPPED_SIGNER_SHA:revision,STRATA_DIRECT_HELD_CASH_ENABLED:'true',
 STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'true',STRATA_DIRECT_FIRST_READ_BATCH_ENABLED:'true',
 STRATA_NATIVE_ZERO_RECROSS_ENABLED:'true',STRATA_DIRECT_PRECISION_ENABLED:'true',
 STRATA_DIRECT_OWNER_RUN_ENABLED:'true',STRATA_LIVE_BRTI_ENABLED:'true',
 LIVE_EXECUTION_ENABLED:'false',V13_PRODUCTION_EXECUTION_ENABLED:'false',
 FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',STRATA_OFFLINE_ORDERS_DISABLED:'true',PORT:'8080'});
const env=Object.freeze(releaseEnvironment(input,manifest));
test('only a clean, explicitly stopped Champion with the installed profile can select renewal',()=>{
 assert.equal(stoppedRenewalPort(env,manifest),8080);
 for(const key of Object.keys(env))assert.throws(()=>stoppedRenewalPort({...env,[key]:undefined},manifest),key);
 for(const patch of [{STRATA_STOPPED_SIGNER_SHA:'b'.repeat(40)},{STRATA_DIRECT_HELD_CASH_SHA:'d'.repeat(40)},
    {STRATA_EXECUTION_RUNTIME_ROLE:'WARREN'},{STRATA_EXECUTION_RUNTIME_ROLE:'ROUTER'},
    {RAILWAY_GIT_BRANCH:'preview'},{PORT:'65536'},{STRATA_SHARED_SESSION_BUDGET:'serialized-v1'},
    {STRATA_RAILWAY_ROUTED_CUTOVER:'true'},{STRATA_OFFLINE_ORDERS_DISABLED:'false'},
    {LIVE_EXECUTION_ENABLED:'true'},{V13_PRODUCTION_EXECUTION_ENABLED:'true'},
    {FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'true'}])assert.throws(()=>stoppedRenewalPort({...env,...patch},manifest));
 for(const patch of [{dirty:null},{executionAuthority:'LIVE'},{provenance:'provider-commit-at-build'},
    {tree:null},{sourceSha256:null},{revision:'d'.repeat(40)}])assert.throws(()=>stoppedRenewalPort(env,{...manifest,...patch}));
});
test('no API, query parameter, method or account input is accepted',()=>{
 assert.equal(renewalHealthStatus(false,'GET','/api/healthz'),503);
 assert.equal(renewalHealthStatus(true,'GET','/api/healthz'),200);
 for(const [method,url] of [['POST','/api/healthz'],['GET','/api/healthz?a=b'],['GET','/'],
    ['POST','/api/start'],['GET','/c52/config']])assert.equal(renewalHealthStatus(true,method,url),404);
});

// Execute the real module and boot sequence in memory. No sockets, PG client,
// wallet, provider, operator request or accepted observation can exist here.
const root=new URL('../src/',import.meta.url);
const host=readFileSync(new URL('lib/strata/stoppedSignerHost.ts',root),'utf8');
const pins=Object.fromEntries([...host.matchAll(/e\.(RAILWAY_(?:PROJECT_ID|ENVIRONMENT_ID|SERVICE_ID|GIT_REPO_OWNER|GIT_REPO_NAME))==='([^']+)'/g)]
 .map(([,k,v])=>[k,v]));
const bundle=await build({
 entryPoints:[fileURLToPath(new URL('stoppedRenewalMain.ts',root))],
 platform:'node',format:'cjs',bundle:true,write:false,metafile:true,logLevel:'silent',
 define:{__STRATA_BUILD__:JSON.stringify(manifest)},
 plugins:[{name:'offline-boundaries',setup(b){
   b.onResolve({filter:/^(pg|node:http)$|\/stoppedSigner(Evidence|Route)$/},args=>({path:args.path,external:true}));
 }}],
});
const require=createRequire(import.meta.url);
for(const path of Object.keys(bundle.metafile.inputs))
 assert.doesNotMatch(path,/\/(?:index|app|heldCashQueueReader|executor|ownerArmPreparation)\.ts$/);

async function boot(options={}){
 const db=new EventEmitter(),http=new EventEmitter();
 const state={events:[],listens:[],boot:0,connections:0,destroyed:false,closed:false,ended:false};
 const process={env:{...env,...pins,RAILWAY_DEPLOYMENT_ID:'00000000-0000-4000-8000-000000000000',...options.env}};
 let handler;
 const health=()=>{
  let status;
  handler?.({method:'GET',url:'/api/healthz'},{writeHead(code){status=code},end(){}});
  return status;
 };
 db.query=async sql=>{
   if(sql.includes('AS ready'))return {rowCount:1,rows:[{ready:!options.wrongRole}]};
   if(sql.startsWith('SELECT set_config'))return {};
   if(sql.startsWith('LISTEN ')){state.listens.push(sql);return {}}
   if(sql.startsWith('INSERT INTO private.stopped_signer_boot_v1')){
     state.beforeBoot=health();
     state.boot++;
     if(options.duplicate)throw Error('synthetic duplicate');
     return {rowCount:1};
   }
   throw Error('unexpected operator SQL');
 };
 db.release=destroy=>{state.destroyed=destroy};
 http.listen=()=>queueMicrotask(()=>http.emit('listening'));
 http.close=()=>{state.closed=true};
 http.closeAllConnections=()=>{};
 const log=line=>state.events.push(JSON.parse(line).event);
 const mocks={
  'node:http':{createServer:fn=>{handler=fn;return http}},
  pg:{Pool:class{async connect(){state.connections++;return db}async end(){state.ended=true}}},
  './lib/strata/stoppedSignerRoute':{stoppedSignerConnection:()=>({})},
  './stoppedSignerEvidence':{prepareStoppedEvidence(){throw Error('no evidence input')}},
 };
 runInNewContext(bundle.outputFiles[0].text,{
   process,console:{info:log,error:log},setTimeout,clearTimeout,queueMicrotask,
   require:name=>{
    if(Object.hasOwn(mocks,name))return mocks[name];
    assert.ok(['node:events','node:assert/strict','node:crypto','node:fs','node:url','node:path'].includes(name),name);
    return require(name);
   }
 });
 await new Promise(resolve=>setImmediate(resolve));
 return {db,state,health,process};
}
test('unique database boot follows both subscriptions, disconnect retires health and destroys the session',async()=>{
 const {db,state,health,process}=await boot();
 assert.deepEqual(state.listens,['LISTEN strata_stopped_prepare_v1','LISTEN strata_stopped_signer_v1']);
 assert.equal(state.beforeBoot,503);
 assert.equal(health(),200);
 assert.deepEqual(state.events,['stopped_signer_ready']);
 db.emit('error',Error('synthetic disconnect'));
 assert.equal(health(),503);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(health(),503);
 assert.deepEqual(state.events,['stopped_signer_ready','stopped_renewal_unavailable']);
 assert.equal(process.exitCode,1);
 assert.ok(state.destroyed&&state.closed&&state.ended);
 assert.equal(state.connections,1);
 assert.equal(state.boot,1);
});
test('wrong service, wrong login and replayed boot refuse without fallback or retry',async()=>{
 for(const [options,count] of [[{env:{RAILWAY_SERVICE_ID:'wrong'}},0],[{wrongRole:true},0],[{duplicate:true},1]]){
  const {state,health,process}=await boot(options);
  assert.equal(health(),503);
  assert.equal(state.boot,count);
  assert.ok(state.closed);
  assert.equal(process.exitCode,1);
  assert.deepEqual(state.events,['stopped_renewal_unavailable']);
  assert.equal(state.connections,options.env?0:1);
  if(state.connections)assert.ok(state.destroyed&&state.ended);
 }
});

test('launcher requires successful foreground preflight and never falls back to API',()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),'stopped-launch-'));
 try{
  const scripts=join(dir,'scripts'),dist=join(dir,'artifacts/api-server/dist');
  mkdirSync(scripts);
  mkdirSync(dist,{recursive:true});
  for(const file of ['railway-launch','railway-stopped-renewal','held-worker-preflight','railway-api-routing',
    'railway-replacement-guard','railway-preflight-connect']){
   copyFileSync(new URL('../../../scripts/'+file+'.mjs',import.meta.url),join(scripts,file+'.mjs'));
  }
  writeFileSync(join(dist,'build-manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(scripts,'railway-preflight.mjs'),
   "console.log('fixture-preflight');process.exitCode=Number(process.env.TEST_RESULT)");
  writeFileSync(join(dist,'stoppedRenewalMain.mjs'),
   "if(process.env.STRATA_DIRECT_HELD_CASH_SHA!==process.env.STRATA_STOPPED_SIGNER_SHA)process.exit(2);console.log('fixture-renewal')");
  writeFileSync(join(dist,'index.mjs'),"console.log('fixture-api')");
  const run=(mode,patch)=>spawnSync(process.execPath,[join(scripts,'railway-launch.mjs'),mode],
    {cwd:dir,env:{...input,TEST_RESULT:'0',...patch},encoding:'utf8',timeout:5000});
  const yes=run('stopped-renewal');
  assert.equal(yes.status,0);
  assert.deepEqual(yes.stdout.trim().split(/\r?\n/),['fixture-preflight','fixture-renewal']);
  const rejected=run('stopped-renewal',{TEST_RESULT:'1'});
  assert.equal(rejected.status,1);
  assert.equal(rejected.stdout.trim(),'fixture-preflight');
  for(const [mode,patch] of [['api',{}],['stopped-renewal',{STRATA_STOPPED_SIGNER_SHA:''}],
     ['stopped-renewal',{LIVE_EXECUTION_ENABLED:'true'}],['stopped-renewal',{STRATA_RAILWAY_ROUTED_CUTOVER:'true'}]]){
    const result=run(mode,patch);
    assert.equal(result.status,1);
    assert.equal(result.stdout,'');
  }
  const ordinary=run('api',{STRATA_STOPPED_SIGNER_SHA:''});
  assert.equal(ordinary.status,0);
  assert.match(ordinary.stdout,/fixture-api/);
  assert.doesNotMatch(ordinary.stdout,/fixture-renewal/);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
