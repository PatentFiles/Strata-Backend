import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';

// Real launcher and Git checks, synthetic build commands. Neither fixture is executable as a reader.
function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'reader-build-'));
 t.after(()=>rmSync(dir,{force:true,recursive:true}));
 const env={PATH:[dir,dirname(process.execPath),process.env.PATH].join(process.platform==='win32'?';':':'),
  HOME:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
  RAILWAY_GIT_BRANCH:'main',RAILWAY_GIT_REPO_OWNER:'PatentFiles',RAILWAY_GIT_REPO_NAME:'Strata-Backend'};
 if(process.platform==='win32')env.SystemRoot=process.env.SystemRoot;
 const git=(...args)=>execFileSync('git',args,{cwd:dir,env,encoding:'utf8'}).trim();
 const put=(file,text)=>{mkdirSync(dirname(join(dir,file)),{recursive:true});writeFileSync(join(dir,file),text,{mode:0o755});};
 for(const f of ['scripts/railway-build.mjs','scripts/railway-market-reader-preflight.mjs',
  'artifacts/api-server/src/direct-review/market-reader/readerDeploymentIdentity.mjs']){
  mkdirSync(dirname(join(dir,f)),{recursive:true});
  copyFileSync(new URL('../'+f,import.meta.url),join(dir,f));
 }
 put('.gitignore','artifacts/api-server/dist/\n');
 put('fixture.cjs',`
  const fs=require('node:fs'),assert=require('node:assert/strict'),hash=require('node:crypto').createHash;
  const mode=process.env.FIXTURE;
  const dir='artifacts/api-server/dist/';
  const build={version:'STRATA_BUILD_V1',revision:process.env.RAILWAY_GIT_COMMIT_SHA,
    tree:process.env.FIXTURE_TREE,sourceSha256:'a'.repeat(64),provenance:'git-at-build',dirty:false,executionAuthority:'NONE'};
  if(mode==='other-checkout')build.revision='a'.repeat(40);
  function write(file,value){fs.writeFileSync(dir+file,JSON.stringify(value));}
  exports.api=()=>{
   assert.deepEqual(process.argv.slice(2),['--filter','@workspace/api-server','run','build']);
   console.log('fixture:api');
   if(mode==='api-failed') process.exit(2);
   fs.mkdirSync(dir,{recursive:true});
   write('build-manifest.json',build);
  };
  exports.reader=()=>{
   assert.equal(process.argv.length,2);
   assert.ok(fs.existsSync(dir+'build-manifest.json'));
   console.log('fixture:reader');
   if(mode==='missing')return;
   if(mode==='dirty')fs.writeFileSync('changed.txt','modified');
   if(mode==='other-tree')build.tree='b'.repeat(40);
   if(mode==='fallback')build.provenance='provider-commit-at-build';
   if(mode==='authority')build.executionAuthority='unexpected';
   const bundle='throw Error("reader must never run")';
   write('private-reader-manifest.json',{component:'private-market-reader',build:{...build,sourceSha256:'b'.repeat(64)},
     bundleDigest:hash('sha256').update(bundle).digest('hex')});
   fs.writeFileSync(dir+'private-reader.mjs',mode==='modified'?bundle+'!':bundle);
  };
 `);
 put('fixture-api.cjs',"require('./fixture.cjs').api();");
 put('pnpm','#!/usr/bin/env node\nrequire("./fixture-api.cjs");\n');
 put('pnpm.cmd','@node "%~dp0fixture-api.cjs" %*\r\n');
 put('artifacts/api-server/scripts/build-private-reader.mjs',"import f from '../../../fixture.cjs';f.reader();");
 put('artifacts/api-server/scripts/build-direct-review.mjs',"console.log('fixture:review'+(process.argv[2]??''));");
 git('init','-q');
 git('add','.');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');
 env.RAILWAY_GIT_COMMIT_SHA=git('rev-parse','HEAD');
 env.FIXTURE_TREE=git('rev-parse','HEAD^{tree}');
 const run=(target,extra={})=>{
  const r=spawnSync(process.execPath,['scripts/railway-build.mjs',target],{cwd:dir,env:{...env,...extra},encoding:'utf8'});
  assert.ifError(r.error);
  return {status:r.status,commands:r.stdout.match(/fixture:[^\r\n]+/g)??[],stdout:r.stdout};
 };
 return {run,put,env};
}

test('reader CLI builds API first and verifies exact pair without execution',t=>{
 const {run,env}=fixture(t);
 const r=run('reader');
 assert.equal(r.status,0);
 assert.deepEqual(r.commands,['fixture:api','fixture:reader']);
 const receipt=JSON.parse(r.stdout.trim().split('\n').at(-1));
 assert.equal(receipt.event,'railway_reader_built');
 assert.equal(receipt.revision,env.RAILWAY_GIT_COMMIT_SHA);
 assert.equal(receipt.tree,env.FIXTURE_TREE);
 assert.equal(receipt.executionAuthority,'NONE');
});
test('reader CLI refuses missing, stale, foreign or dirty provenance before build',t=>{
 const {run,put}=fixture(t);
 const refused=extra=>{const r=run('reader',extra);assert.equal(r.status,1);assert.deepEqual(r.commands,[]);};
 for(const e of [{RAILWAY_GIT_BRANCH:'draft'},{RAILWAY_GIT_COMMIT_SHA:undefined},{RAILWAY_GIT_COMMIT_SHA:'f'.repeat(40)},
  {RAILWAY_GIT_REPO_OWNER:'other'},{RAILWAY_GIT_REPO_NAME:'other'}])refused(e);
 put('untracked.txt','dirty');refused({});
});
test('reader CLI stops on failed API, stale pair, bundle mismatch or source change',t=>{
 const {run}=fixture(t);
 for(const mode of ['api-failed','missing','other-tree','other-checkout','fallback','authority','modified','dirty']){
  const r=run('reader',{FIXTURE:mode});
  assert.equal(r.status,1,mode);
  assert.deepEqual(r.commands,mode==='api-failed'?['fixture:api']:['fixture:api','fixture:reader']);
  assert.doesNotMatch(r.stdout,/railway_reader_built/);
 }
});
test('API and direct-review command sequences are unchanged',t=>{
 const {run}=fixture(t);
 for(const [target,expected] of [['api',['fixture:api']],['review',['fixture:review','fixture:review--private-owner']]]){
  const r=run(target,{RAILWAY_GIT_REPO_OWNER:undefined,RAILWAY_GIT_REPO_NAME:undefined});
  assert.equal(r.status,0);
  assert.deepEqual(r.commands,expected);
  assert.doesNotMatch(r.stdout,/railway_reader_built/);
 }
});
