import assert from "node:assert/strict";
import test from "node:test";
import {Sign} from "node:crypto";
import {runEconomicDischargeFullCycle} from "../src/lib/strata/heldSupervisorDispatch.postgres.fixture";

import {recordFinalBrtiCheck} from "../src/lib/strata/fixtures/brtiFinalClock.fixture";
import {waitForDecisionBrti} from "../src/lib/brtiDecisionPublisher";

test("a signed entry loses its pinned BRTI event before the order transport",async t=>{
 const mode=process.env.STRATA_FIXTURE_BRTI_FEE;
 assert.ok(mode==="reviewed"||mode==="durable");
 const orderSigners=new WeakSet();
 const {sign,update}=Sign.prototype;
 let connection,invalidations=0,wire,newer,pinned;
 const scenario=process.env.STRATA_FIXTURE_BRTI_CASE;
 const pause=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.max(0,ms));
 t.after(()=>recordFinalBrtiCheck(undefined));
 t.mock.method(Sign.prototype,"update",function(message,...args){
  if(typeof message==="string" && /^\d+POST\/trade-api\/v2\/portfolio\/events\/orders$/.test(message))orderSigners.add(this);
  return update.call(this,message,...args);
 });
 t.mock.method(Sign.prototype,"sign",function(...args){
  const result=sign.apply(this,args);
  if(orderSigners.has(this)){
   assert.ok(connection);
   pinned=connection.latest();
   if(scenario==="expired"){
    // Keep continuity and deliver another valid event while the signed one ages.
    pause(pinned.sourceTimestampMs+1500-Date.now());
    newer=waitForDecisionBrti(Date.now());
    pause(5);
    connection.publish("100020");
    pause(pinned.sourceTimestampMs+3001-Date.now());
   }else if(scenario==="gap")connection.gap();else connection();
   recordFinalBrtiCheck((event,at,eligible)=>{assert.equal(wire,undefined);wire={event,at,eligible};});
   invalidations++;
  }
  return result;
 });
 await runEconomicDischargeFullCycle({onFeed:value=>{connection=value;},verifyReceipt:(sealed,oldest)=>{
  assert.deepEqual(wire.event,sealed);
  assert.deepEqual(pinned,sealed);
  assert.equal(wire.eligible,false);
  const provider=wire.at-sealed.sourceTimestampMs,receive=wire.at-sealed.receivedAtMs,overall=wire.at-oldest;
  assert.equal(provider-receive,1);
  assert.ok(receive>=0 && overall<=5000);
  assert.ok(scenario==="expired"?provider>3000:provider<=3000);
  t.diagnostic(JSON.stringify({mode,scenario,sequence:sealed.seq,providerMs:provider,receiveMs:receive,overallMs:overall}));
 }},undefined,mode==="durable");
 assert.equal(invalidations,1);
 if(newer){
  const event=await newer;
  assert.equal(event.generation,pinned.generation);
  assert.equal(event.continuity,pinned.continuity);
  assert.ok(event.seq>pinned.seq);
  assert.ok(wire.at-event.sourceTimestampMs<=3000);
 }
});
