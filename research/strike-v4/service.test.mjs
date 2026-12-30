import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { assertRecorderIsolation } from './recorder.mjs';

test('recorder refuses financial credentials and never claims order authority', () => {
  assert.deepEqual(assertRecorderIsolation({ STRIKE_RECORDER_ROOT: '/data' }), {
    ordersSubmitted: 0, financialWrites: 0, credentialsStored: false,
  });
  assert.throws(() => assertRecorderIsolation({ DATABASE_URL: 'postgres://example' }), /financial_credential_refused/);
  assert.throws(() => assertRecorderIsolation({ KALSHI_INDEX2_PRIVATE_KEY: 'nope' }), /financial_credential_refused/);
});

test('BRTI sampling runs on a worker thread so qualification walks cannot skip publisher seconds', () => {
  const service = readFileSync(new URL('./service.mjs', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('./brtiWorker.mjs', import.meta.url), 'utf8');
  assert.match(service, /worker_threads/);
  assert.match(service, /brtiWorker\.mjs/);
  assert.match(worker, /setTimeout\(resolve, 250\)/);
  assert.equal(service.includes('pollBrti'), false);
});

import { once, EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { recorderServer } from './service.mjs';

test('archive work cannot block health or hide stale data and qualification stays private', async t => {
  const clock = 1_800_000_000_000;
  let time = clock;
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads');
    parentPort.on('message', () => {});
    parentPort.once('message', () => {
      parentPort.postMessage({kind:'capture',newestMs:${clock}, files:48000, bytes:1000,
        storage:{bytes:80000000}});
      parentPort.postMessage({kind:'report', atMs:${clock}, report:{matchedMarketCount:4}});
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,8000);
    });
  `, { eval: true });
  t.after(() => worker.terminate());
  const ticks = new EventEmitter();
  const token = 'fixture-only-'.repeat(4);
  const server = recorderServer(worker, ticks, token, () => time);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const read = async (url, expected, auth = false) => {
    const response = await fetch(origin + url, { signal:AbortSignal.timeout(2000),
      headers:auth ? {authorization:'Bearer ' + token} : {} });
    assert.equal(response.status, expected);
    return response.json();
  };
  assert.equal((await read('/healthz',200)).stale,true);
  assert.equal((await read('/health',503)).cycles,0);
  await read('/qualification',401);
  await read('/qualification',503,true);
  const report = new Promise(resolve => worker.on('message', x => { if(x.kind === 'report') resolve(); }));
  ticks.emit('message',{sourceAtMs:clock});
  await report;
  const start=performance.now();
  const responses=await Promise.all(Array.from({length:40},()=>read('/health',200)));
  assert.ok(performance.now()-start<2500);
  for(const row of responses) {
    assert.equal(row.files,48000);
    assert.equal(row.brti,'PRESENT');
    assert.equal(row.ordersSubmitted,0);
    assert.equal(row.financialWrites,0);
    assert.equal(row.stale,false);
  }
  assert.equal((await read('/qualification',200,true)).matchedMarketCount,4);
  time+=3001;
  assert.equal((await read('/health',503)).brti,'MISSING');
  time=clock+120001;
  ticks.emit('message',{sourceAtMs:time});
  assert.equal((await read('/health',503)).stale,true);
  await read('/qualification',503,true);
  await read('/healthz',200);
  worker.emit('message',{kind:'failure',reason:'capture_timeout'});
  assert.equal((await read('/health',503)).lastError,'capture_timeout');
});
