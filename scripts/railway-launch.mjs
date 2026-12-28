import assert from 'node:assert/strict';
import {heldWorkerSelected} from './held-worker-preflight.mjs';
import {stoppedRenewalPort} from './railway-stopped-renewal.mjs';
import {routeEnvironment} from './railway-api-routing.mjs';
import {launchFailureReason} from './railway-preflight-connect.mjs';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
/** Compatibility fields used by existing per-order code are populated from the
 * running image, never operator-maintained Git allowlists. Feature switches
 * remain explicit; this neither enables a feature nor grants owner consent.
 * Account, policy, fees, current lease and one-use order checks stay unchanged.
 */
export const releaseFeatures=Object.freeze([
 ['STRATA_PUBLIC_SELF_SERVICE_QUALIFIED_SHA','STRATA_PUBLIC_SELF_SERVICE_ENABLED'],
 ['STRATA_LIVE_BRTI_SHA','STRATA_LIVE_BRTI_ENABLED'],
 ['STRATA_WARREN_BUFFETT_LIVE_SHA','STRATA_WARREN_BUFFETT_LIVE_ENABLED'],
 ['STRATA_WARREN_DIRECT_PRECISION_SHA','STRATA_WARREN_DIRECT_PRECISION_ENABLED'],
 ['STRATA_DIRECT_PRECISION_RELEASE_SHA','STRATA_DIRECT_PRECISION_ENABLED'],
 ['STRATA_NATIVE_ZERO_RECROSS_SHA','STRATA_NATIVE_ZERO_RECROSS_ENABLED'],
 ['STRATA_DIRECT_OWNER_RUN_SHA','STRATA_DIRECT_OWNER_RUN_ENABLED'],
 ['STRATA_DIRECT_CHAMPION_IOC_V2_SHA','STRATA_DIRECT_CHAMPION_IOC_V2_ENABLED'],
 ['STRATA_DIRECT_FIRST_READ_BATCH_SHA','STRATA_DIRECT_FIRST_READ_BATCH_ENABLED'],
 ['STRATA_DIRECT_PRICE_RETRY_V1_SHA','STRATA_DIRECT_PRICE_RETRY_V1_ENABLED'],
 ['STRATA_ECONOMIC_SETTLEMENT_RECOVERY_SHA','STRATA_ECONOMIC_SETTLEMENT_RECOVERY_ENABLED'],
 ['STRATA_ECONOMIC_EXIT_DISCHARGE_SHA','STRATA_ECONOMIC_EXIT_FINALITY_ENABLED'],
 ['STRATA_PROTECTIVE_HISTORY_PREVIEW_SHA','STRATA_PROTECTIVE_HISTORY_PREVIEW_ENABLED'],
 ['STRATA_OWNER_SETTLED_CASH_RECOVERY_SHA','STRATA_OWNER_SETTLED_CASH_RECOVERY_ENABLED'],
]);
export function releaseEnvironment(env,build){
 assert.equal(env.NODE_ENV,'production');
 assert.match(env.RAILWAY_GIT_COMMIT_SHA??'',/^[a-f0-9]{40}$/);
 assert.equal(env.RAILWAY_GIT_BRANCH,'main');
 assert.equal(build.revision,env.RAILWAY_GIT_COMMIT_SHA);
 assert.equal(build.dirty,false);assert.equal(build.provenance,'git-at-build');
 assert.match(build.tree??'',/^[a-f0-9]{40}$/);assert.match(build.sourceSha256??'',/^[a-f0-9]{64}$/);
 const next={...env};
 for(const [legacy,enabled] of releaseFeatures){
  // Missing/false never inherits a stale hash as implicit feature consent.
  delete next[legacy];
  if(env[enabled]==='true')next[legacy]=build.revision;
 }
 if(heldWorkerSelected(next,'CHAMPION')){
  assert.equal(build.executionAuthority,'NONE');
  next.STRATA_DIRECT_HELD_CASH_SHA=build.revision;
 }
 return next;
}
export async function runChild(file,args,env){
 const child=spawn(process.execPath,[file,...args],{cwd:root,env,stdio:'inherit'});
 const forward=signal=>{if(child.exitCode===null&&!child.killed)child.kill(signal);};
 const term=()=>forward('SIGTERM'),interrupt=()=>forward('SIGINT');
 process.once('SIGTERM',term);process.once('SIGINT',interrupt);
 try{return await new Promise((yes,no)=>{child.once('error',no);child.once('exit',(code,signal)=>yes(code??(signal==='SIGTERM'?143:1)));});}
 finally{process.off('SIGTERM',term);process.off('SIGINT',interrupt);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const mode=process.argv[2];assert.ok(['api','check','stopped-renewal','feed-proof','market-reader-preflight','crypto'].includes(mode)&&process.argv.length===3);
  const build=JSON.parse(readFileSync(resolve(root,'artifacts/api-server/dist/build-manifest.json'),'utf8'));
  if(mode==='market-reader-preflight'){
   const {marketReaderPreflight}=await import('./railway-market-reader-preflight.mjs');
   const manifest=JSON.parse(readFileSync(resolve(root,'artifacts/api-server/dist/private-reader-manifest.json'),'utf8'));
   const bundle=readFileSync(resolve(root,'artifacts/api-server/dist/private-reader.mjs'));
   console.log(JSON.stringify(marketReaderPreflight(process.env,build,manifest,bundle)));
  }
  else {
  const verified=releaseEnvironment(process.env,build);
  if(mode==='stopped-renewal'||(verified.STRATA_DIRECT_HELD_CASH_SHA&&verified.STRATA_STOPPED_SIGNER_SHA)){
   assert.ok(mode==='check'||mode==='stopped-renewal');
   stoppedRenewalPort(verified,build);
  }
  if(mode==='stopped-renewal'){
   // Run the unchanged restricted, read-only replacement checks before boot.
   // A failed preflight must never open either reader or fall back to the API.
   assert.equal(await runChild('scripts/railway-preflight.mjs',[],verified),0);
   process.exitCode=await runChild('artifacts/api-server/dist/stoppedRenewalMain.mjs',[],verified);
  }else{
   const env=mode==='feed-proof'?verified:routeEnvironment(verified,build);
   const file=mode==='api'?'artifacts/api-server/dist/index.mjs':mode==='crypto'?'artifacts/api-server/dist/cryptoMain.mjs':mode==='check'?'scripts/railway-preflight.mjs':'artifacts/api-server/dist/operatorBrtiWorkerProofMain.mjs';
   const args=mode==='feed-proof'?['--orders-disabled-worker-proof','--expected-sha',build.revision]:[];
   console.log(JSON.stringify({event:'railway_runtime_source',revision:build.revision,fixedCommitPin:false,mode,workerStarted:false}));
   process.exitCode=await runChild(file,args,env);
  }
  }
 }catch(error){console.error(JSON.stringify({event:'railway_image_identity_or_runtime_failed',reason:launchFailureReason(error)}));process.exitCode=1;}
}
