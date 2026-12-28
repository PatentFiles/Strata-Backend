import assert from "node:assert/strict";
import test from "node:test";
import pg from "pg";
import {startTelemetryCaptureHeartbeat} from "./captureHeartbeat";

const enabled={NODE_ENV:"production",STRATA_TELEMETRY_HEARTBEAT_ENABLED:"true",
 DATABASE_URL:"postgres://localhost:1/offline"};
test("optional heartbeat stays disabled by default",async()=>{
 const disabled=startTelemetryCaptureHeartbeat({NODE_ENV:"production"});
 assert.equal(disabled.enabled,false);
 await disabled.stop();
});

test("idle telemetry failures are contained, sanitized and do not stop later pulses",async t=>{
 t.mock.timers.enable({apis:["setInterval","setTimeout"]});
 const warnings:unknown[][]=[];
 t.mock.method(console,"warn",(...args:unknown[])=>{warnings.push(args);});
 let pool:pg.Pool|undefined,attempts=0;
 t.mock.method(pg.Pool.prototype,"query",async function(this:pg.Pool){
  pool=this;
  if(++attempts===1)throw Error("sensitive synthetic failed query");
  return {rows:[]};
 });
 const pulse=startTelemetryCaptureHeartbeat(enabled);
 try{
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  assert.ok(pool);
  const idleError=()=>pool!.emit("error",Error("sensitive synthetic idle disconnect"));
  assert.doesNotThrow(idleError);
  assert.deepEqual(warnings,[["strata_telemetry_capture_heartbeat_failed"],
    ["strata_telemetry_capture_pool_error"]]);
  t.mock.method(console,"warn",()=>{throw Error("logger unavailable");});
  assert.doesNotThrow(idleError);
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  assert.equal(attempts,2);
 }finally{await pulse.stop();}
 t.mock.timers.tick(60_000);
 assert.equal(attempts,2);
});

test("telemetry waits are bounded on both sides and the timer remains single flight",async t=>{
 t.mock.timers.enable({apis:["setInterval","setTimeout"]});
 let attempts=0,config:pg.PoolConfig|undefined;
 let release!:()=>void;
 const stalled=new Promise<void>(resolve=>{release=resolve;});
 t.mock.method(pg.Pool.prototype,"query",async function(this:pg.Pool){
  attempts++;
  config=this.options;
  await stalled;
  return {rows:[]};
 });
 const pulse=startTelemetryCaptureHeartbeat(enabled);
 try{
  t.mock.timers.tick(60_000);
  assert.equal(attempts,1);
  assert.equal(config?.max,1);
  const server=Number(config?.statement_timeout),client=Number(config?.query_timeout);
  assert.ok(server>0&&server<client&&client<30_000);
  release();
  await new Promise<void>(resolve=>setImmediate(resolve));
  t.mock.timers.tick(30_000);
  assert.equal(attempts,2);
 }finally{release();await pulse.stop();}
});
