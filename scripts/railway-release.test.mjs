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
 for(const file of ['railway-build.mjs','railway-launch.mjs','railway-preflight.mjs']){
  const text=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.doesNotMatch(text,/['"][0-9a-f]{40}['"]/);
  assert.doesNotMatch(text,/strata_maintenance_|strata_pin_fence|owner_maintenance|UPDATE\s+(?:public\.)?v13_production_account|DELETE\s+FROM|INSERT\s+INTO/i);
 }
});
