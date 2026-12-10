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
