import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = file => readFileSync(new URL(file, import.meta.url),'utf8');
const retired = fileURLToPath(new URL('../dist/paperWorkerMain.mjs',import.meta.url));

test('API starts without a simulation scheduler', () => {
  const api=source('../src/index.ts');
  assert.doesNotMatch(api,/startServerForwardTestWorker\s*\(|startForwardTestWorker\s*\(/);
  assert.match(api,/activatePaperFreeApiRuntime\(\);[\s\S]*app\.listen\(/);
});

test('compiled historical entrypoint has no exchange, database or worker implementation',()=>{
  const bundle=source('../dist/paperWorkerMain.mjs');
  assert.match(bundle,/LEGACY_SIMULATION_RETIRED/);
  assert.doesNotMatch(bundle,/startServerForwardTestWorker|processMicroLiveForwardTestCycle|notifyCommittedForwardSignal|DATABASE_URL|private_key/);
});

test('all attempt configurations refuse to start with exactly the retirement reason',()=>{
  const cases=[
    {},
    {NODE_ENV:'production',FORWARD_TEST_PRODUCTION_WORKER_ENABLED:'true'},
    {NODE_ENV:'production',DATABASE_URL:'do-not-read-api-database',STRATA_PAPER_DATABASE_URL:'do-not-read-paper-database'},
    {NODE_ENV:'development',FORWARD_TEST_WORKER_ENABLED:'true'}
  ];
  for(const env of cases){
    const result=spawnSync(process.execPath,[retired],{env,encoding:'utf8',timeout:4000});
    assert.equal(result.error,undefined);
    assert.equal(result.status,1);
    assert.match(result.stderr,/LEGACY_SIMULATION_RETIRED/);
    assert.doesNotMatch(result.stderr,/do-not-read/);
  }
});
