import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

test('operator cash CLI refuses missing scope and incorrect release before opening any database',()=>{
 const root=mkdtempSync(join(tmpdir(),'strata-operator-boundary-'));
 try{
  const outfile=join(root,'operator.cjs');
  buildSync({entryPoints:['src/operatorAccountReadinessMain.ts'],bundle:true,platform:'node',format:'cjs',outfile,
   external:['pg-native','pdfjs-dist','pino','pino-pretty'],logLevel:'silent'});
  const env={};for(const k of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
  for(const args of [[],['--record-matching-cash'],['--record-matching-cash','11111111-1111-4111-8111-111111111111',
    '--account','strata-account-111111111111111111111111','--expected-sha','a'.repeat(40),'--operator','offline-test']]){
   const result=spawnSync(process.execPath,[outfile,...args],{env,encoding:'utf8',timeout:10000});
   assert.equal(result.status,1,result.stdout+result.stderr);
   assert.match(result.stderr,/operator_readiness_failed/);assert.doesNotMatch(result.stderr,/DATABASE_URL|password|private_key|Server listening/);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('operator task is not imported by the API entrypoint and has no write HTTP transport',()=>{
 const source=readFileSync(resolve('src/operatorAccountReadinessMain.ts'),'utf8');
 assert.doesNotMatch(readFileSync(resolve('src/index.ts'),'utf8'),/operatorAccountReadinessMain/);
 assert.match(source,/maintenance_write_transport_denied/);
 assert.match(source,/evidence.initialFundingCandidate,false/);
 assert.match(source,/snapshot.cashMicros,a.cash_micros/);
 assert.match(source,/commitCommissioningCashEvidence/);
 assert.doesNotMatch(source,/holdForOwnerArm|authorizeOwnerShaRelease|startPrepared|executeOwnerTopup|startServer/);
});

test('BRTI image worker probe refuses missing scope before network and isolates all account authority',()=>{
 const root=mkdtempSync(join(tmpdir(),'strata-brti-proof-boundary-'));
 try{
  const outfile=join(root,'brti.cjs');
  buildSync({entryPoints:['src/operatorBrtiWorkerProofMain.ts'],bundle:true,platform:'node',format:'cjs',outfile,external:['pg-native','pdfjs-dist','pdfjs-dist/*','pino','pino-pretty'],logLevel:'silent'});
  const env={};for(const k of ['PATH','Path','SystemRoot','WINDIR','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
  for(const args of [[],['--orders-disabled-worker-proof','--expected-sha','a'.repeat(40)]]){
   const result=spawnSync(process.execPath,[outfile,...args],{env,encoding:'utf8',timeout:10000});
   assert.equal(result.status,1);assert.match(result.stderr,/brti_worker_image_proof_failed/);
   assert.doesNotMatch(result.stderr,/private_key|password|ECONNREFUSED/);
  }
  const source=readFileSync('src/operatorBrtiWorkerProofMain.ts','utf8');
  assert.doesNotMatch(readFileSync('src/index.ts','utf8'),/operatorBrtiWorkerProofMain/);
  for(const text of ['worker_probe_write_transport_denied','worker_probe_other_provider_denied','worker_probe_database_denied','worker_probe_order_dispatch_denied','fixtureAccount:true','customerAccountStarted:false','ProductionWorker','source.capture'])assert.ok(source.includes(text),text);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('operator pricing preparation is not an API capability and denies unscoped use',()=>{
 const root=mkdtempSync(join(tmpdir(),'strata-operator-pricing-'));
 try{
  const outfile=join(root,'operator.cjs');
  buildSync({entryPoints:['src/operatorStoppedPricingPreparationMain.ts'],bundle:true,platform:'node',format:'cjs',outfile,
   external:['pg-native','pdfjs-dist','pdfjs-dist/*','pino','pino-pretty'],logLevel:'silent'});
  const env={};for(const k of ['PATH','Path','SystemRoot','WINDIR','TEMP','TMP'])if(process.env[k])env[k]=process.env[k];
  const result=spawnSync(process.execPath,[outfile],{env,encoding:'utf8',timeout:10000});
  assert.equal(result.status,1);assert.match(result.stderr,/operator_stopped_pricing_refused/);
  const cli=readFileSync('src/operatorStoppedPricingPreparationMain.ts','utf8');
  assert.match(cli,/operator_preparation_http_write_denied/);
  assert.match(cli,/operator_preparation_execution_must_be_off/);
  assert.doesNotMatch(readFileSync('src/index.ts','utf8'),/operatorStoppedPricingPreparation/);
  const core=readFileSync('src/lib/strata/operatorStoppedPricingPreparation.ts','utf8');
  assert.match(core,/OPERATOR_DISABLE_ONLY_NOT_OWNER_CONSENT/);
  assert.match(core,/execution_enabled=false,kill_switch=true/);
  assert.doesNotMatch(core,/SET cash_micros|SET policy_id|SET owner_held_policy|kill_switch=false|execution_enabled=true/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
