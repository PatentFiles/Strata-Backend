import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
/** Reconstruct build provenance from the commit Railway actually checked out.
 * There is deliberately no approved-commit list, old tree hash, maintenance
 * flag, account lookup or deployment permission here. Never replace source
 * files: the fetched index must match the existing build context byte-for-byte.
 */
export function ensureBuildCheckout(directory=root,env=process.env){
 assert.equal(env.RAILWAY_GIT_BRANCH,'main','Production follows protected main');
 return ensureExactBuildCheckout(directory,env);
}
/** Exact code provenance only. This helper grants no execution authority.
 * The orders-disabled hosted qualifier is the sole non-production caller. */
export function ensureExactBuildCheckout(directory=root,env=process.env){
 const sha=env.RAILWAY_GIT_COMMIT_SHA;
 assert.match(sha??'',/^[a-f0-9]{40}$/,'Railway Git commit is unavailable');

 const git=(...args)=>execFileSync('git',args,{cwd:directory,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 if(!existsSync(join(directory,'.git'))){
  const scratch=mkdtempSync(join(tmpdir(),'strata-build-git-'));
  const cleanEnv={PATH:env.PATH??env.Path,HOME:scratch,SystemRoot:env.SystemRoot,
   GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
   GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https'};
  const clean=(...args)=>execFileSync('git',['-C',scratch,...args],{env:cleanEnv,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  try{
   clean('init','-q');
   clean('fetch','--quiet','--no-tags','--depth=1','https://github.com/PatentFiles/Strata-Backend.git',sha);
   clean('checkout','-q','--detach','FETCH_HEAD');
   assert.equal(clean('rev-parse','HEAD'),sha);
   execFileSync('git',[`--git-dir=${join(scratch,'.git')}`,`--work-tree=${directory}`,'diff','--no-ext-diff','--no-textconv','--quiet','HEAD','--'],{env:cleanEnv,stdio:'pipe'});
   renameSync(join(scratch,'.git'),join(directory,'.git'));
  }finally{rmSync(scratch,{recursive:true,force:true});}
 }
 assert.equal(git('rev-parse','HEAD'),sha,'Build context differs from deployment metadata');
 assert.equal(git('status','--porcelain','--untracked-files=normal'),'','Build context has uncommitted source');
 return {revision:sha,tree:git('rev-parse','HEAD^{tree}')};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const target=process.argv[2];assert.ok(['api','review','reader'].includes(target)&&process.argv.length===3);
  if(target==='reader'){
   assert.equal(process.env.RAILWAY_GIT_REPO_OWNER,'PatentFiles');
   assert.equal(process.env.RAILWAY_GIT_REPO_NAME,'Strata-Backend');
  }
  const identity=ensureBuildCheckout();
  console.log(JSON.stringify({event:'railway_build_source',...identity,fixedCommitPin:false}));
  const commands=target!=='review'?[[process.platform==='win32'?'pnpm.cmd':'pnpm',['--filter','@workspace/api-server','run','build']]]:
   [[process.execPath,['artifacts/api-server/scripts/build-direct-review.mjs']],
    [process.execPath,['artifacts/api-server/scripts/build-direct-review.mjs','--private-owner']]];
  // The API build clears dist. Always build the separate private artifact last.
  if(target==='reader')commands.push([process.execPath,['artifacts/api-server/scripts/build-private-reader.mjs']]);
  for(const [command,args] of commands){const r=spawnSync(command,args,{cwd:root,env:process.env,stdio:'inherit',shell:command.endsWith('.cmd')});if(r.error||r.status!==0)throw Error('build_command_failed');}
  if(target==='reader'){
   assert.deepEqual(ensureBuildCheckout(),identity);
   const {assertReaderArtifacts}=await import('./railway-market-reader-preflight.mjs');
   const dir=resolve(root,'artifacts/api-server/dist');
   const api=JSON.parse(readFileSync(join(dir,'build-manifest.json'),'utf8'));
   const reader=JSON.parse(readFileSync(join(dir,'private-reader-manifest.json'),'utf8'));
   assert.equal(api.revision,identity.revision);
   assert.equal(api.tree,identity.tree);
   assertReaderArtifacts(api,reader,readFileSync(join(dir,'private-reader.mjs')));
   console.log(JSON.stringify({event:'railway_reader_built',...identity,bundleDigest:reader.bundleDigest,executionAuthority:'NONE'}));
  }
 }catch(error){console.error(error instanceof Error?error.message:'railway_build_failed');process.exitCode=1;}
}
