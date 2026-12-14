import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {parseKalshiFastBrtiTick} from "../cfBenchmarksFastReference";

test("live decision reader waits for authenticated post-request tick; no cached/other provider fallback",async t=>{
 const prior=process.env.RAILWAY_GIT_COMMIT_SHA;
 process.env.RAILWAY_GIT_COMMIT_SHA="f".repeat(40);
 let now=Math.ceil(performance.timeOrigin)+12000;
 t.mock.method(Date,"now",()=>now);
 try {
  const {openDecisionBrtiConnection,isCurrentDecisionBrti,decisionBrtiStatus} = await import("../brtiDecisionPublisher");
  const {createDecisionBrtiReader} = await import("./brtiDecisionFeed");
  const read=createDecisionBrtiReader();
  await assert.rejects(read(),/brti_decision_unavailable/);
  const socket=openDecisionBrtiConnection();
  socket.observe({type:"subscribed",id:3,msg:{sid:9,channel:"cfbenchmarks_value_5hz"}},now);
  socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,
    msg:{index_ids:["BRTI"]}},now);

  const publish=(seq:number,price="99999.22")=>{
    now+=200;
    const row={type:"cfbenchmarks_value_5hz",sid:9,seq,
      msg:{index_id:"BRTI",source_ts_ms:now-2,received_at:now-1,
        value_usd:price,
        data:JSON.stringify({type:"value",id:"BRTI",time:now-2,value:price})}};
    socket.observe(row,now,parseKalshiFastBrtiTick(row,now));
  };
  publish(1); // Priming alone cannot be used as order evidence.
  const pending=read();
  publish(2);
  const first=await pending;
  assert.equal(first.price,99999.22);
  assert.ok(first.brti && isCurrentDecisionBrti(first.brti));
  assert.equal(first.brti.tradingAuthority,false);
  assert.equal(first.brti.settlementAuthority,false);
  assert.equal(first.providerAt.getTime(),now-2);
  assert.equal(first.receivedAt.getTime(),now);

  const secondPending=read();
  publish(3,"100000.33");
  const second=await secondPending;
  assert.equal(second.price,100000.33);
  assert.ok(second.providerAt>first.providerAt);

  // The authentic delivered tick can expire without becoming fabricated.
  // A mutated or disconnected tick must never enter the no-send expiry lane.
  assert.equal(decisionBrtiStatus(second.brti!),"current");
  now=second.brti!.sourceTimestampMs+3001;
  assert.equal(decisionBrtiStatus(second.brti!),"expired");
  assert.equal(isCurrentDecisionBrti(second.brti!),false);
  assert.equal(decisionBrtiStatus({...second.brti!,seq:second.brti!.seq+100}),"invalid");
  const blocked=read();
  socket.close();
  assert.equal(decisionBrtiStatus(second.brti!),"invalid");
  await assert.rejects(blocked,/brti_decision_continuity_lost/);
  await assert.rejects(read(),/brti_decision_unavailable/);
 } finally {
  if(prior===undefined)delete process.env.RAILWAY_GIT_COMMIT_SHA;
  else process.env.RAILWAY_GIT_COMMIT_SHA=prior;
 }
});

test("runtime wiring preserves existing live exits and protects every BRTI entry receipt",()=>{
 const root=process.cwd().endsWith("api-server")?process.cwd():resolve(process.cwd(),"artifacts/api-server");
 const source=readFileSync(resolve(root,"src/lib/v13-production/directEntrySource.ts"),"utf8");
 const worker=readFileSync(resolve(root,"src/lib/v13-production/worker.ts"),"utf8");
 assert.match(source,/btc:useBrti\?createDecisionBrtiReader\(\):feeds\.btc/);
 assert.match(source,/this\.#usesBrti&&\(!s\.brti\|\|!isCurrentDecisionBrti\(s\.brti\)\)/);
 assert.match(source,/this\.#observeBrti\(btc\.brti\)/);
 assert.match(source,/evaluateV13Strategy\(input\)/);
 assert.doesNotMatch(source,/liveEmergencyPolicyBlockReason/);
 assert.doesNotMatch(worker,/liveEmergencyPolicyBlockReason/);
 assert.match(worker,/captureIndependentExit\(pos\.id\)/);
 assert.match(worker,/dispatchProtectiveExit\(/);
});
