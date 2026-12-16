import test from 'node:test';
import assert from 'node:assert/strict';
import {ProductionWorker} from './worker';

const drain=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const executor=()=>({exchange:{mode:'SIMULATION'},independentSourceBound:true,
 ledger:{readAccount:async()=>({}),transaction:async(fn:(tx:unknown,a:unknown)=>Promise<void>)=>fn({}, {})},
 reconcile:async()=>undefined,gate:async()=>undefined});

test('24 virtual hours keep one serialized scheduler through recoverable errors, with no order transport',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1_800_000_000_000});
 let ticks=0,reports=0,inFlight=0,maximum=0;
 const errors=['kalshi_read_failed','kalshi_read_rate_limited','brti_decision_timeout',
  'production_settlement_cash_visibility_pending','entry_metadata_stale'];
 const worker=new ProductionWorker(executor() as never,2500,()=>{reports++;});
 worker.runLifecycle=work=>work();
 worker.tick=async()=>{
  ticks++;maximum=Math.max(maximum,++inFlight);
  try{await Promise.resolve();if(ticks%97===0)throw Error(errors[Math.floor(ticks/97)%errors.length]);}
  finally{inFlight--;}
 };
 try{
  await Promise.all([worker.start(),worker.start()]);
  t.mock.timers.tick(0);await drain();
  for(let i=0;i<34560;i++){t.mock.timers.tick(2500);await drain();assert.equal(worker.isScheduled(),true);}
  assert.equal(ticks,34561);assert.ok(reports>350);assert.equal(maximum,1);
  worker.stop();t.mock.timers.tick(86400000);await drain();assert.equal(ticks,34561);
  assert.equal(worker.isScheduled(),false);
 }finally{worker.stop();t.mock.timers.reset();}
});

test('a throwing diagnostic sink cannot terminate a healthy owned loop',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:1_800_000_000_000});let ticks=0;
 const worker=new ProductionWorker(executor() as never,2500,()=>{throw Error('diagnostic_sink_unavailable');});
 worker.runLifecycle=work=>work();worker.tick=async()=>{ticks++;if(ticks===1)throw Error('kalshi_read_rate_limited');};
 try{await worker.start();t.mock.timers.tick(0);await drain();assert.equal(worker.isScheduled(),true);
  t.mock.timers.tick(2500);await drain();assert.equal(ticks,2);
 }finally{worker.stop();t.mock.timers.reset();}
});
for(const reason of ['stale_worker_fence','account_kill_switch','personal_exchange_history_unreconciled']){
 test(reason+' still stops unsafe execution; no endless order retries',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1_800_000_000_000});let ticks=0;
  const worker=new ProductionWorker(executor() as never,2500,()=>{});
  worker.runLifecycle=work=>work();worker.tick=async()=>{ticks++;throw Error(reason);};
  try{await worker.start();t.mock.timers.tick(0);await drain();assert.equal(worker.isScheduled(),false);
   t.mock.timers.tick(86400000);await drain();assert.equal(ticks,1);
  }finally{worker.stop();t.mock.timers.reset();}
 });
}
