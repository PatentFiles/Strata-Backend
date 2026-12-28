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

import { EventEmitter } from 'node:events';
import { compileFunction } from 'node:vm';

function fixture() {
  const src=readFileSync(new URL('./service.mjs',import.meta.url),'utf8');
  const start=src.indexOf('function startBrtiWorker(');
  const end=src.indexOf('async function run()',start);
  assert.ok(start>=0 && end>start);
  const workers=[],timers=[],warnings=[];
  let refuse=false;
  class StubWorker extends EventEmitter {
    constructor(){super();if(refuse) throw Error('private fixture');workers.push(this);}
  }
  const boot=compileFunction(`
    let brtiCycles=0, brtiPollFailures=0, brtiDuplicatesSkipped=0;
    const root='/unused';
    ${src.slice(start,end).replaceAll('import.meta.url',JSON.stringify(import.meta.url))}
    return {startBrtiWorker,stats:()=>[brtiCycles,brtiPollFailures,brtiDuplicatesSkipped]};
  `,['Worker','process','setTimeout','console'])(StubWorker,{env:{}},
    (run,delay)=>timers.push({run,delay}),{warn:(...args)=>warnings.push(args)});
  return {...boot,workers,timers,warnings,refuse:value=>{refuse=value;}};
}

test('a BRTI worker error stays local, restarts once on exit and preserves sample counters',()=>{
  const f=fixture();
  f.startBrtiWorker();
  const [first]=f.workers;
  first.emit('message',{brtiCycles:4,brtiPollFailures:2,brtiDuplicatesSkipped:1});
  assert.doesNotThrow(()=>first.emit('error',Error('private fixture')));
  assert.equal(f.timers.length,0);
  first.emit('exit',1);
  assert.equal(f.timers.length,1);
  assert.equal(f.timers[0].delay,1000);
  assert.deepEqual(f.stats(),[4,3,1]);
  f.timers.shift().run();
  f.workers[1].emit('message',{brtiCycles:1,brtiPollFailures:0,brtiDuplicatesSkipped:0});
  assert.deepEqual(f.stats(),[5,3,1]);
  assert.equal(f.warnings.length,1);
  assert.doesNotMatch(JSON.stringify(f.warnings),/private fixture/);
});

test('an unexpected clean exit and subsequent construction errors retry with bounded backoff',()=>{
  const f=fixture();
  f.startBrtiWorker();f.workers[0].emit('exit',0);
  f.refuse(true);
  for(const delay of [1000,2000,4000,8000,16000,30000,30000]){
    assert.equal(f.timers.length,1);
    assert.equal(f.timers[0].delay,delay);
    assert.doesNotThrow(()=>f.timers.shift().run());
  }
  f.refuse(false);f.timers.shift().run();
  assert.equal(f.workers.length,2);
  assert.equal(f.timers.length,0);
  assert.deepEqual(f.stats(),[0,8,0]);
  assert.doesNotMatch(JSON.stringify(f.warnings),/private fixture/);
});
