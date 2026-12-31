// Deployment regression only. Use local, network-denied Node 24 with orders disabled.
// The launcher, main, config and serviceReadiness are real. The DB, role check and
// immutable owner result are synthetic. No real credentials, live grant or listener.
import test from 'node:test';
import {createServer} from 'node:net';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,unlinkSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const base=resolve(root,'artifacts/api-server/src/direct-review');
const metadata={revision:'a'.repeat(40),tree:'b'.repeat(40),dirty:false,provenance:'git-at-build',
 sourceSha256:'c'.repeat(64),executionAuthority:'NONE'};
const traps="throw new Error('unexpected_capability')";
const deps={
 pg:`export class Pool {
   constructor(config) {
     this.probe=config.user==="strata_direction_probe";
     if(this.probe && (config.port!==5432||config.database!=="postgres"||config.max!==1||
       config.ssl?.servername!==config.host||config.ssl.rejectUnauthorized!==true||
       config.password!==process.env.STRATA_DIRECTION_PROBE_PASSWORD||
       !config.options.includes("default_transaction_read_only=on"))) throw Error();
   }
   on(){}
   async connect(){
     const {probe}=this;
     let n=0;
     return {
       async query(s,params){
         if(!probe){
           if(!/^(BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY|SET LOCAL |ROLLBACK)/.test(s))throw Error();
           return;
         }
         n++;
         if(n===1&&s==="BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY")return;
         if(n===2&&s.startsWith("SET LOCAL search_path=pg_catalog;"))return;
         if(n===3&&s.startsWith("WITH principals AS (")&&params?.length===2&&
            !s.includes("SELECT private.strata_direction_probe_v2(")){
           return {rowCount:1,rows:[{ok:process.env.PROFILE_TEST_DRIFT!=="1"}]};
         }
         if(n===4&&s==="ROLLBACK")return;
         throw Error();
       },
       release(discard){if(probe&&discard!==true)throw Error();}
     };
   }
   async end(){}
 }`,
 './preflight':'export const checkIssuerRoles=async()=>process.env.SCENARIO!=="roles"',
 './service':'export const preflight=async()=>process.env.SCENARIO==="ready"?{ok:true,reason:"issuer_preflight_only"}:{ok:false,reason:"direct_review_scope_unavailable"};export const reviewApp=()=>{console.error("UNEXPECTED_APP");'+traps+'}',
 './portalIssuer':'export const startPortalIssuer=()=>{console.error("UNEXPECTED_PORTAL");'+traps+'}',
 '../lib/strata/supabaseAuth':'export const remoteJwks=()=>{console.error("UNEXPECTED_JWKS");'+traps+'}',
 './flexOwnerConnection':'export const planFlexOwnerConnection=()=>process.env.SCENARIO==="mixed"?{}:null;export const readFlexOwnerConnection=()=>{console.error("UNEXPECTED_FLEX");'+traps+'}',
 './stagedService':'export const stagedService={projectId:process.env.RAILWAY_PROJECT_ID,serviceId:process.env.RAILWAY_SERVICE_ID,environmentId:process.env.RAILWAY_ENVIRONMENT_ID,authIssuer:process.env.STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN+"/auth/v1"}'
};
async function binary(privateOwner){
 const result=await build({entryPoints:[join(base,'main.ts')],platform:'node',format:'cjs',target:'node22',
  bundle:true,write:false,external:['./direct-held-private.cjs'],
  // Stop this fixture only after the real loopback self-check has completed.
  banner:{js:`if(process.env.SCENARIO==='standby'){
    const original=console.info;
    console.info=(line)=>{original(line);if(JSON.parse(line).event==='direct_review_standby')
      setImmediate(()=>process.emit('SIGTERM'));};
  }`},
  define:{__STRATA_BUILD__:JSON.stringify(metadata),__STRATA_PRIVATE_OWNER_BUILD__:String(privateOwner)},
  plugins:[{name:'synthetic-boundary',setup(b){
    b.onResolve({filter:/.*/},a=>Object.hasOwn(deps,a.path)?{path:a.path,namespace:'fixture'}:undefined);
    b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:deps[a.path]}));
  }}]});
 return result.outputFiles[0].contents;
}
test('held startup admission and immutable bundle checks',async t=>{
 const d=mkdtempSync(join(tmpdir(),'issuer-check-'));
 t.after(()=>rmSync(d,{recursive:true,force:true}));
 const dir=join(d,'artifacts/api-server/dist');
 mkdirSync(dir,{recursive:true});mkdirSync(join(d,'scripts'));
 const launcher=join(d,'scripts/railway-review-launch.mjs');
 copyFileSync(join(root,'scripts/railway-review-launch.mjs'),launcher);
 const files=['direct-review','direct-owner-private','direct-held-private'];
 const bodies=[await binary(false),await binary(true),Buffer.from('console.error("UNEXPECTED_WRITER");'+traps)];
 function install(drift){
  for(let i=0;i<3;i++){
   const path=join(dir,files[i]);
   const data={version:i===2?'STRATA_HELD_PRIVATE_V1':'STRATA_DIRECT_REVIEW_BUNDLE_V1',
    target:['preflight-only','private-owner','private-held-owner'][i],build:i===drift?{...metadata,tree:'d'.repeat(40)}:metadata,
    bundleSha256:createHash('sha256').update(bodies[i]).digest('hex'),...(i===2?{activated:false,executionAuthority:'NONE'}:{})};
   writeFileSync(path+'.cjs',bodies[i]);writeFileSync(path+'-manifest.json',JSON.stringify(data));
  }
 }
 function run(scenario,mode='check',options={}){
  const env={NODE_ENV:'production',RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:metadata.revision,
   RAILWAY_PROJECT_ID:randomUUID(),RAILWAY_SERVICE_ID:randomUUID(),RAILWAY_ENVIRONMENT_ID:randomUUID(),
   STRATA_DIRECT_REVIEW_CUSTODY_ID:randomUUID(),STRATA_DIRECT_REVIEW_DB_PASSWORD:'fixture-only',
   STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
   STRATA_DIRECT_OWNER_RUN_ENABLED:'true',STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'true',
   STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',STRATA_DIRECT_HELD_CASH_ENABLED:'true',
   STRATA_DIRECT_OWNER_PUBLISHABLE_KEY:'fixture-only',SCENARIO:scenario,
   STRATA_OFFLINE_ORDERS_DISABLED:'true',LIVE_EXECUTION_ENABLED:'false',
   V13_PRODUCTION_EXECUTION_ENABLED:'false',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',...options};
  const r=spawnSync(process.execPath,[launcher,mode],{cwd:d,env,encoding:'utf8',timeout:5000});
  assert.ifError(r.error);assert.equal(r.signal,null);
  assert.doesNotMatch(r.stderr+r.stdout,/UNEXPECTED_|direct_review_listening|fixture-only/);
  return {exit:r.status,out:r.stdout,err:r.stderr};
 }
 install();
 const probe={STRATA_DIRECTION_PROBE_SHA:metadata.revision, STRATA_DIRECTION_PROBE_PASSWORD:'fixture-only-reader'};
 await t.test('private direction profile uses the dedicated read-only connection and never issues',()=>{
  const check=run('ready','check',probe);
  assert.equal(check.exit,0);
  const receipt=check.out.trim().split('\n').map(x=>JSON.parse(x)).filter(x=>x.event==='private_direction_profile_verified');
  assert.deepEqual(receipt,[{event:'private_direction_profile_verified',executionAuthority:'NONE',
   ownerDecisionRecorded:false,workerStarted:false,tradingAuthorized:false,directionRunReady:false}]);
  assert.doesNotMatch(run('ready','check').out,/private_direction_profile_verified/);
 });
 await t.test('a request for direction verification never accepts expired custody, even in standby',()=>{
  for(const scenario of ['expired','mixed','roles']){
   const x=run(scenario,'check',{...probe,STRATA_DIRECT_PRIVATE_STANDBY_ENABLED:'true'});
   assert.equal(x.exit,1);assert.doesNotMatch(x.out,/private_direction_profile_verified/);
  }
 });
 await t.test('the profile is preflight only',()=>{
  const x=run('ready','serve',probe);
  assert.equal(x.exit,1);assert.doesNotMatch(x.out,/private_direction_profile_verified/);
 });
 for(const [reason,change] of Object.entries({
  'wrong release':{STRATA_DIRECTION_PROBE_SHA:'d'.repeat(40)},
  'missing release':{STRATA_DIRECTION_PROBE_SHA:undefined},
  'missing identity':{STRATA_DIRECTION_PROBE_PASSWORD:undefined},
  'shared identity':{STRATA_DIRECTION_PROBE_PASSWORD:'fixture-only'},
  'ambient DB':{PGHOST:'fixture.invalid'},
  'missing held profile':{STRATA_DIRECT_HELD_CASH_ENABLED:'false'},
  'other issuer':{STRATA_FLEX_OWNER_PREFLIGHT_SHA:metadata.revision},
  'missing order block':{STRATA_OFFLINE_ORDERS_DISABLED:undefined},
  'missing execution block':{V13_PRODUCTION_EXECUTION_ENABLED:undefined},
  'wrong catalog':{PROFILE_TEST_DRIFT:'1'},
 })){
  await t.test('direction preflight rejects '+reason,()=>{
   const x=run('ready','check',{...probe,...change});
   assert.equal(x.exit,1);assert.doesNotMatch(x.out,/private_direction_profile_verified/);
  });
 }
 await t.test('scope unavailable blocks held pre-deploy, including with healthy infrastructure',()=>{
  const x=run('expired');
  assert.match(x.out,/"ownerReviewReady":false/);assert.match(x.out,/direct_review_scope_unavailable/);
  assert.equal(x.exit,1);assert.match(x.err,/private_held_preflight_refused/);
 });
 await t.test('independent managed serve refuses at second check before loading writer',()=>{
  const x=run('expired','serve');assert.equal(x.exit,1);assert.match(x.out,/"ownerReviewReady":false/);
 });
 const standby={STRATA_DIRECT_PRIVATE_STANDBY_ENABLED:'true'};
 await t.test('explicit standby preflight can only admit the private health host',()=>{
  const x=run('expired','check',standby);
  assert.equal(x.exit,0);assert.match(x.out,/direct_review_standby_preflight/);
  assert.match(x.out,/"ownerReviewReady":false/);assert.match(x.out,/"heldEditorReady":false/);
  assert.match(x.out,/"portalReady":false/);assert.match(x.out,/"executionAuthority":"NONE"/);
  assert.doesNotMatch(x.out,/privateHealthVerified/);
  for(const scenario of ['mixed','roles'])assert.equal(run(scenario,'check',standby).exit,1);
  assert.equal(run('expired','check',{...standby,STRATA_DIRECT_OWNER_PUBLISHABLE_KEY:''}).exit,1);
  assert.equal(run('expired','check',{STRATA_DIRECT_PRIVATE_STANDBY_ENABLED:'1'}).exit,1);
  const ready=run('ready','check',standby);
  assert.equal(ready.exit,0);assert.doesNotMatch(ready.out,/direct_review_standby_preflight/);
 });
 await t.test('managed standby verifies private HTTP and stops without loading the writer or portal',async()=>{
  const probe=createServer().listen(0,'127.0.0.1');await once(probe,'listening');
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const x=run('standby','serve',{...standby,STRATA_C52_OWNER_PORTAL_ENABLED:'true',PORT:String(port)});
  assert.equal(x.exit,0);assert.match(x.out,/"privateHealthVerified":true/);
  assert.match(x.out,/"ownerReviewReady":false/);assert.match(x.out,/"heldEditorReady":false/);
  assert.match(x.out,/"portalReady":false/);assert.match(x.out,/"tradingAuthorized":false/);
 });
 await t.test('valid held check is read-only and cannot listen',()=>{
  const x=run('ready');assert.equal(x.exit,0);assert.match(x.out,/"ownerReviewReady":true/);
  assert.match(x.out,/"executionAuthority":"NONE"/);
 });
 await t.test('ordinary infrastructure remains distinct from owner readiness',()=>{
  const x=run('expired','check',{STRATA_DIRECT_HELD_CASH_ENABLED:'false'});
  assert.equal(x.exit,0);assert.match(x.out,/"ownerReviewReady":false/);
 });
 await t.test('a preflight for a separate connection cannot clear the held listener',()=>{
  const x=run('mixed');assert.equal(x.exit,1);assert.match(x.err,/private_held_preflight_refused/);
 });
 await t.test('a requested private portal requires the held release at check time',()=>{
  const x=run('ready','check',{STRATA_DIRECT_HELD_CASH_ENABLED:'false',STRATA_C52_OWNER_PORTAL_ENABLED:'true'});
  assert.equal(x.exit,1);assert.match(x.err,/direct_review_image_or_launch_refused/);
 });
 await t.test('role refusal remains fatal',()=>{
  const x=run('roles');assert.equal(x.exit,1);assert.match(x.out,/issuer_runtime_permissions_unverified/);
 });
 await t.test('missing publishable configuration is rejected before replacement',()=>{
  const x=run('ready','check',{STRATA_DIRECT_OWNER_PUBLISHABLE_KEY:''});assert.equal(x.exit,1);
  assert.match(x.err,/private_held_preflight_refused/);
 });
 for(const i of [1,2])for(const kind of ['tree','bytes','absent']){
  await t.test(files[i]+' '+kind+' drift fails before launch',()=>{
   install(kind==='tree'?i:undefined);
   const file=join(dir,files[i]+'.cjs');
   if(kind==='bytes')writeFileSync(file,'invalid');
   if(kind==='absent')unlinkSync(file);
   const x=run('ready');assert.equal(x.exit,1);assert.match(x.err,/direct_review_image_or_launch_refused/);
   assert.doesNotMatch(x.out,/direct_review_runtime_source/);
  });
 }
});
