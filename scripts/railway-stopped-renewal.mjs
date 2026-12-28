import assert from 'node:assert/strict';
import {heldWorkerSelected} from './held-worker-preflight.mjs';
import {routingEnabled} from './railway-api-routing.mjs';

// The held pin selects the installed schema for preflight. This process
// must never start the held reader, the regular application or a worker.
export function stoppedRenewalPort(env,build){
 assert.ok(build?.version==='STRATA_BUILD_V1'&&build.executionAuthority==='NONE'&&
   build.provenance==='git-at-build'&&build.dirty===false&&
   /^[a-f0-9]{40}$/.test(build.tree??'')&&/^[a-f0-9]{64}$/.test(build.sourceSha256??'')&&
   build.revision===env.RAILWAY_GIT_COMMIT_SHA);
 assert.ok(heldWorkerSelected(env,'CHAMPION'));
 assert.ok(env.STRATA_DIRECT_HELD_CASH_SHA===build.revision&&
   env.STRATA_STOPPED_SIGNER_SHA===build.revision);
 assert.ok(!routingEnabled(env));
 // A new entry is not enrolled in the serialized pool profile.
 assert.ok(env.STRATA_SHARED_SESSION_BUDGET===undefined||env.STRATA_SHARED_SESSION_BUDGET==='off');
 assert.ok(env.STRATA_OFFLINE_ORDERS_DISABLED==='true'&&
   ['LIVE_EXECUTION_ENABLED','V13_PRODUCTION_EXECUTION_ENABLED','FORWARD_TEST_PRODUCTION_WORKER_ENABLED']
     .every(key=>env[key]==='false'));
 assert.ok(/^[1-9][0-9]{0,4}$/.test(env.PORT??'')&&Number(env.PORT)<=65535);
 return Number(env.PORT);
}

export function renewalHealthStatus(ready,method,url){
 if(method!=='GET'||url!=='/api/healthz')return 404;
 return ready===true?200:503;
}
