// Synthetic identities only. Run with no network and frozen workspace dependencies.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {copyFileSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const identity={version:'STRATA_BUILD_V1',revision:'a'.repeat(40),tree:'b'.repeat(40),dirty:false,
  provenance:'git-at-build',sourceSha256:'c'.repeat(64),executionAuthority:'NONE'};
const fixed={serviceId:randomUUID(),environmentId:randomUUID(),projectId:randomUUID(),authIssuer:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co/auth/v1'};
const deps={
  './stagedService':'export const stagedService='+JSON.stringify(fixed),
  './preflight':'export const checkIssuerRoles=async(c,run,held)=>c.queries===3&&run&&held&&process.env.SCENARIO!=="drift"',
  pg:`export class Pool{
    constructor(db){
      if(db.max!==1||db.ssl.rejectUnauthorized!==true||db.ssl.servername!==db.host||
         !db.options.includes('default_transaction_read_only=on'))throw Error();
    }
    on(){}
    async connect(){
      if(process.env.SCENARIO==='connect')throw Error();
      const p=this;
      return {queries:0,async query(q){
        if(q!==['BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY',"SET LOCAL lock_timeout='2s'","SET LOCAL statement_timeout='5s'",'ROLLBACK'][this.queries++])throw Error();
        if(process.env.SCENARIO==='rollback'&&q==='ROLLBACK')throw Error();
      },release(destroy){p.closed=destroy&&this.queries===4}};
    }
    async end(){if(!this.closed||process.env.SCENARIO==='end')throw Error();}
  }`
};
test('isolated issuer evidence cannot be used for serving',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'image-only-'));
  t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const dist=join(temp,'artifacts/api-server/dist');
  mkdirSync(dist,{recursive:true});mkdirSync(join(temp,'scripts'));
  for(const name of ['railway-review-launch.mjs','railway-review-image.mjs'])
    copyFileSync(join(root,'scripts',name),join(temp,'scripts',name));
  const r=await build({absWorkingDir:root,entryPoints:['artifacts/api-server/src/direct-review/imageEvidence.ts'],
    platform:'node',format:'cjs',target:'node22',write:false,bundle:true,define:{__STRATA_BUILD__:JSON.stringify(identity)},
    plugins:[{name:'isolated',setup(b){
      b.onResolve({filter:/.*/},a=>Object.hasOwn(deps,a.path)?{path:a.path,namespace:'synthetic'}:undefined);
      b.onLoad({filter:/.*/,namespace:'synthetic'},a=>({contents:deps[a.path]}));
    }}]});
  const names=['direct-review','direct-owner-private','direct-held-private','direct-image'];
  function install(change,index){
    for(const [i,name] of names.entries()){
      const base=join(dist,name);
      const bytes=i===3?r.outputFiles[0].contents:Buffer.from("throw Error('NEVER_EXECUTE')");
      const meta={version:['STRATA_DIRECT_REVIEW_BUNDLE_V1','STRATA_DIRECT_REVIEW_BUNDLE_V1','STRATA_HELD_PRIVATE_V1','STRATA_IMAGE_EVIDENCE_V1'][i],
        target:['preflight-only','private-owner','private-held-owner','catalog-only'][i],
        build:i===index&&change==='tree'?{...identity,tree:'d'.repeat(40)}:identity,
        bundleSha256:createHash('sha256').update(bytes).digest('hex'),...(i===2?{activated:false,executionAuthority:'NONE'}:{})};
      writeFileSync(base+'.cjs',i===index&&change==='bytes'?'x':bytes);
      writeFileSync(base+'-manifest.json',JSON.stringify(meta));
    }
  }
  const run=async (phase,extra={},pass=false)=>{
    const ordinary=['check','serve'].includes(phase);
    const env={NODE_ENV:'production',RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend',
      RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_COMMIT_SHA:identity.revision,RAILWAY_SERVICE_ID:fixed.serviceId,
      RAILWAY_ENVIRONMENT_ID:fixed.environmentId,RAILWAY_PROJECT_ID:fixed.projectId,RAILWAY_DEPLOYMENT_ID:randomUUID(),
      STRATA_DIRECT_REVIEW_CUSTODY_ID:randomUUID(),STRATA_DIRECT_REVIEW_DB_PASSWORD:'fixture-only',
      STRATA_DIRECT_REVIEW_SUPABASE_ORIGIN:fixed.authIssuer.split('/auth')[0],STRATA_DIRECT_OWNER_RUN_ENABLED:'true',
      STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED:'true',STRATA_DIRECT_OWNER_REVIEW_ENABLED:'true',
      STRATA_DIRECT_HELD_CASH_ENABLED:'true',STRATA_REVIEW_IMAGE_ONLY_SHA:identity.revision,
      STRATA_REVIEW_IMAGE_UNTIL:new Date(Date.now()+60000).toISOString(),
      LIVE_EXECUTION_ENABLED:'false',STRATA_OFFLINE_ORDERS_DISABLED:'true',V13_PRODUCTION_EXECUTION_ENABLED:'false',
      FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'false',...extra};
    const filename=ordinary?'railway-review-launch.mjs':'railway-review-image.mjs';
    const child=spawn(process.execPath,[join(temp,'scripts',filename),phase],{env,cwd:temp,timeout:5000});
    let out='',err='';
    child.stdout.on('data',d=>{out+=d;if(phase==='image-hold'&&out.includes('\n'))child.kill('SIGTERM')});
    child.stderr.on('data',d=>{err+=d});
    const [code,sig]=await new Promise((ok,no)=>{child.once('error',no);child.once('close',(code,sig)=>ok([code,sig]))});
    assert.doesNotMatch(out+err,/fixture-only|NEVER_EXECUTE|direct_review_listening|direct_review_runtime_source/);
    if(!pass){assert.equal(code,1);assert.equal(sig,null);assert.equal(out,'');return;}
    assert.equal(err,'');
    if(phase==='image-hold')assert.equal(sig,'SIGTERM');else assert.equal(code,0);
    if(phase==='image-check'){assert.equal(out,'issuer_image_check_only\n');return;}
    const v=JSON.parse(out);
    assert.equal(v.event,'issuer_image_evidence_only');assert.equal(v.phase,phase);
    assert.equal(v.deployment,env.RAILWAY_DEPLOYMENT_ID);assert.equal(v.tree,identity.tree);
    assert.equal(v.revision,identity.revision);assert.equal(v.catalogVerified,true);
    for(const name of ['preflight','held','owner','proof'])assert.match(v[name],/^[a-f0-9]{64}$/);
    for(const name of ['workerStarted','ownerReviewReady','reviewRecorded','ownerChecked','listener'])assert.equal(v[name],false);
    assert.equal(v.executionAuthority,'NONE');
  };
  install();
  for(const mode of ['image-check','image-hold'])await t.test(mode,()=>run(mode,{},true));
  for(const mode of ['check','serve','unknown'])await t.test('cannot enter '+mode,()=>run(mode));
  for(const scenario of ['connect','drift','rollback','end'])await t.test('reject '+scenario,()=>run('image-check',{SCENARIO:scenario}));
  const cases={noPin:{STRATA_REVIEW_IMAGE_ONLY_SHA:undefined},wrongPin:{STRATA_REVIEW_IMAGE_ONLY_SHA:'d'.repeat(40)},
    expired:{STRATA_REVIEW_IMAGE_UNTIL:new Date(0).toISOString()},unbounded:{STRATA_REVIEW_IMAGE_UNTIL:new Date(Date.now()+3600000).toISOString()},
    wrongService:{RAILWAY_SERVICE_ID:randomUUID()},wrongProject:{RAILWAY_PROJECT_ID:randomUUID()},wrongEnv:{RAILWAY_ENVIRONMENT_ID:randomUUID()},
    noDeployment:{RAILWAY_DEPLOYMENT_ID:undefined},wrongOrg:{RAILWAY_GIT_REPO_OWNER:'other'},wrongBranch:{RAILWAY_GIT_BRANCH:'other'},
    wrongBuild:{RAILWAY_GIT_COMMIT_SHA:'e'.repeat(40)},wrongProfile:{STRATA_DIRECT_HELD_CASH_ENABLED:'false'},
    ambientDatabase:{DATABASE_URL:'fixture-only'},lostTls:{NODE_TLS_REJECT_UNAUTHORIZED:'0'},
    flex:{STRATA_FLEX_OWNER_PREFLIGHT_SHA:identity.revision},signer:{STRATA_STOPPED_SIGNER_SHA:identity.revision},
    flag:{STRATA_OFFLINE_ORDERS_DISABLED:undefined},live:{LIVE_EXECUTION_ENABLED:'true'},
    production:{V13_PRODUCTION_EXECUTION_ENABLED:'true'},worker:{FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'true'}};
  for(const [name,env] of Object.entries(cases))await t.test('reject '+name,()=>run('image-check',env));
  for(const [index,file] of names.entries())for(const change of ['tree','bytes'])
    await t.test('reject '+file+' '+change,()=>{install(change,index);return run('image-check')});
});
