import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const features=Object.freeze([
 ['STRATA_DIRECT_OWNER_RUN_ENABLED','STRATA_DIRECT_OWNER_RUN_SHA'],
 ['STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED','STRATA_DIRECT_CHAMPION_IOC_V2_SHA'],
]);
/** Pin the bytes to the actual deployment, not to an operator-maintained past
 * release. Feature intent remains explicit. This does not renew custody,
 * approval, run consent or account policy, or give this service an order path. */
export function reviewEnvironment(env,manifest,bundle,target){
 assert.equal(env.NODE_ENV,'production');assert.equal(env.RAILWAY_GIT_BRANCH,'main');
 assert.match(env.RAILWAY_GIT_COMMIT_SHA??'',/^[a-f0-9]{40}$/);
 assert.equal(manifest?.version,'STRATA_DIRECT_REVIEW_BUNDLE_V1');assert.equal(manifest.target,target);
 const b=manifest.build;assert.equal(b?.revision,env.RAILWAY_GIT_COMMIT_SHA);
 assert.equal(b.dirty,false);assert.equal(b.provenance,'git-at-build');assert.equal(b.executionAuthority,'NONE');
 assert.match(b.tree??'',/^[a-f0-9]{40}$/);assert.match(b.sourceSha256??'',/^[a-f0-9]{64}$/);
 assert.equal(createHash('sha256').update(bundle).digest('hex'),manifest.bundleSha256);
 const next={...env};
 for(const [enabled,legacy] of features){
  assert.ok(env[enabled]==='true'||env[enabled]==='false','explicit_direct_review_feature_state_required');
  delete next[legacy];if(env[enabled]==='true')next[legacy]=b.revision;
 }
 assert.ok(env.STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED!=='true'||env.STRATA_DIRECT_OWNER_RUN_ENABLED==='true');
 const held=env.STRATA_DIRECT_HELD_CASH_ENABLED;
 assert.ok(held===undefined||held==='false'||held==='true','invalid_held_selection');
 if(env.STRATA_C52_OWNER_PORTAL_ENABLED==='true')assert.equal(held,'true','portal_needs_held_editor');
 const link=env.STRATA_DIRECT_HELD_LINK_SHA;
 assert.ok(link===undefined||(held==='true'&&link===b.revision),'conflicting_held_link_revision');
 const supplied=env.STRATA_DIRECT_HELD_CASH_SHA;
 assert.ok(supplied===undefined||(held==='true'&&supplied===b.revision),'conflicting_held_revision');
 if(held==='true'){
  assert.equal(next.STRATA_DIRECT_OWNER_RUN_SHA,b.revision);
  assert.equal(next.STRATA_DIRECT_CHAMPION_IOC_V2_SHA,b.revision);
  assert.equal(env.STRATA_DIRECT_OWNER_REVIEW_ENABLED,'true');
  next.STRATA_DIRECT_HELD_CASH_SHA=b.revision;
 }
 return next;
}
// Check the companion owner module before loading the private listener.
export function verifyHeldModule(owner,held,bytes){
 assert.equal(owner.target,'private-owner');
 assert.equal(held.version,'STRATA_HELD_PRIVATE_V1');
 assert.equal(held.target,'private-held-owner');
 assert.equal(held.executionAuthority,'NONE');
 assert.equal(held.activated,false);
 assert.deepEqual(held.build,owner.build);
 assert.equal(held.bundleSha256,createHash('sha256').update(bytes).digest('hex'));
}
export async function runReview(mode,env=process.env){
 assert.ok(mode==='check'||mode==='serve');
 const stem=mode==='serve'?'direct-owner-private':'direct-review',target=mode==='serve'?'private-owner':'preflight-only';
 const file=resolve(root,'artifacts/api-server/dist',stem+'.cjs');
 const manifest=JSON.parse(readFileSync(resolve(root,'artifacts/api-server/dist',stem+'-manifest.json'),'utf8'));
 const derived=reviewEnvironment(env,manifest,readFileSync(file),target);
 if(mode==='serve')assert.equal(env.STRATA_DIRECT_OWNER_REVIEW_ENABLED,'true');
 // Check the private siblings before promoting a held release. Check never
 // imports either executable. Serve verifies the bytes independently again.
 if(derived.STRATA_DIRECT_HELD_CASH_SHA){
  const dir=resolve(root,'artifacts/api-server/dist');
  const owner=mode==='serve'?manifest:
    JSON.parse(readFileSync(resolve(dir,'direct-owner-private-manifest.json'),'utf8'));
  if(mode==='check'){
   reviewEnvironment(env,owner,readFileSync(resolve(dir,'direct-owner-private.cjs')),'private-owner');
   assert.deepEqual(owner.build,manifest.build);
  }
  verifyHeldModule(owner,
   JSON.parse(readFileSync(resolve(dir,'direct-held-private-manifest.json'),'utf8')),
   readFileSync(resolve(dir,'direct-held-private.cjs')));
 }
 console.log(JSON.stringify({event:'direct_review_runtime_source',revision:manifest.build.revision,tree:manifest.build.tree,
  sourceDigest:manifest.build.sourceSha256,target,fixedCommitPin:false,executionAuthority:'NONE',workerStarted:false}));
 const child=spawn(process.execPath,[file,mode==='serve'?'--serve-managed':'--service-preflight'],{cwd:root,env:derived,stdio:'inherit'});
 const stop=signal=>{if(child.exitCode===null&&!child.killed)child.kill(signal);};
 const term=()=>stop('SIGTERM'),interrupt=()=>stop('SIGINT');process.once('SIGTERM',term);process.once('SIGINT',interrupt);
 try{return await new Promise((yes,no)=>{child.once('error',no);child.once('exit',(code,signal)=>yes(code??(signal==='SIGTERM'?143:1)));});}
 finally{process.off('SIGTERM',term);process.off('SIGINT',interrupt);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{assert.equal(process.argv.length,3);process.exitCode=await runReview(process.argv[2]);}
 catch{console.error('direct_review_image_or_launch_refused');process.exitCode=1;}
}
