/**
 * Credential-isolated exact-source ProductionWorker/BRTI scheduler rehearsal.
 * This runner deliberately has NO production transport, database, venue key,
 * exchange sender, KILL override or trading authority. Hosted authenticated
 * BRTI / actual account-worker proof remains a distinct release gate.
 */
import {build} from 'esbuild';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const api=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const out=join(api,'dist/brti-orders-off-production-worker.test.cjs');
const fence=join(api,'dist/brti-orders-off-network-fence.cjs');
const identity=Object.fromEntries(
 ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','COMSPEC']
 .filter(k=>process.env[k]).map(k=>[k,process.env[k]])
);
const env={...identity,NODE_ENV:'test',LIVE_EXECUTION_ENABLED:'false',
  V13_PRODUCTION_EXECUTION_ENABLED:'false',
  DATABASE_URL:'postgresql://orders_off:orders_off@127.0.0.1:1/unreachable'};
try{
 await build({absWorkingDir:api,entryPoints:['src/lib/v13-production/brtiOrdersOffProductionWorker.test.ts'],
  bundle:true,platform:'node',format:'cjs',outfile:out,
  external:['pg-native','pdfjs-dist','pino','pino-pretty'],logLevel:'warning'});
 writeFileSync(fence,`"use strict";
 const deny=()=>{throw Error('ORDERS_OFF_EXTERNAL_NETWORK_FORBIDDEN')};
 const net=require('node:net');net.Socket.prototype.connect=deny;
 for(const name of ['node:http','node:https']){const m=require(name);m.request=deny;m.get=deny;}
 const tls=require('node:tls');tls.connect=deny;
 globalThis.fetch=deny;globalThis.WebSocket=class{constructor(){deny()}};
 `);
 const result=spawnSync(process.execPath,['--unhandled-rejections=strict','--require',fence,'--test',out],
  {cwd:api,env,stdio:'inherit',timeout:30000,windowsHide:true});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('brti_orders_off_worker_rehearsal_failed');
 console.log(JSON.stringify({scope:'SYNTHETIC_BRTI_ACTUAL_WORKER_SCHEDULER_RESTART',
  result:'PASS',ordersSent:0,authenticatedKalshiLiveWorkerProven:false,
  feeModesExternallyVerified:false,productionRestartProven:false,
  emergencyExitPolicyApproved:false}));
}catch(error){console.error('BRTI_ORDERS_OFF_REHEARSAL_FAILED',error instanceof Error?error.message:'unknown');process.exitCode=1;}
