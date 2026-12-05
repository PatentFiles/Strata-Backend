import assert from "node:assert/strict";
import test from "node:test";
import {parseKalshiFastBrtiTick} from "./cfBenchmarksFastReference";

test("post-boot decision evidence requires entitlement, continuity and freshness; no worker or order", async t=>{
  const sha="f".repeat(40);
  t.mock.method(Date,"now",()=>now);
  let now=Math.ceil(performance.timeOrigin)+5000;
  process.env.RAILWAY_GIT_COMMIT_SHA=sha;
  try {
    const {openDecisionBrtiConnection,readDecisionBrtiPublisherProof} = await import("./brtiDecisionPublisher");
    let socket=openDecisionBrtiConnection();
    const ack=()=>socket.observe({type:"subscribed",id:3,msg:{sid:9,channel:"cfbenchmarks_value_5hz"}},now);
    const index=(index_ids:string[])=>socket.observe({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,msg:{index_ids}},now);
    const frame=(seq:number,bad=false)=>{
      now+=200;
      const row={type:"cfbenchmarks_value_5hz",sid:9,seq,msg:{index_id:"BRTI",source_ts_ms:now-2,received_at:now-1,
        value_usd:"99",data:JSON.stringify({type:"value",id:"BRTI",time:now-2,value:bad?"98":"99"})}};
      socket.observe(row,now,parseKalshiFastBrtiTick(row,now));
    };
    ack();index(["OTHER"]);frame(1);frame(2);
    assert.equal(readDecisionBrtiPublisherProof(),null);
    socket=openDecisionBrtiConnection(); ack(); index(["BRTI"]);frame(1);
    assert.equal(readDecisionBrtiPublisherProof(),null,"priming frame is not decision-eligible");
    frame(2);
    const pass=readDecisionBrtiPublisherProof();
    assert.equal(pass?.releaseSha,sha);
    assert.equal(pass?.seq,2);
    assert.equal(pass?.channel,"cfbenchmarks_value_5hz");
    assert.ok(pass && pass.bootedAtMs<pass.providerAtMs && pass.providerAtMs<pass.upstreamAtMs &&
       pass.upstreamAtMs<pass.receivedAtMs && pass.receivedAtMs<=pass.observedAtMs);
    assert.equal(pass.accountWorkerConsumptionProven,false);
    assert.equal(pass.tradingAuthority,false);
    assert.equal("valueUsd" in pass,false);
    frame(4);assert.equal(readDecisionBrtiPublisherProof(),null);
    frame(5);assert.equal(readDecisionBrtiPublisherProof(),null);
    frame(6);
    assert.equal(readDecisionBrtiPublisherProof()?.continuity,1);
    frame(7,true);assert.equal(readDecisionBrtiPublisherProof(),null);
    frame(8);frame(9);
    now+=3000;assert.equal(readDecisionBrtiPublisherProof(),null);
    frame(10);frame(11);
    const restored=readDecisionBrtiPublisherProof();
    assert.equal(restored?.bootId,pass.bootId);
    socket.close();assert.equal(readDecisionBrtiPublisherProof(),null);
    socket=openDecisionBrtiConnection();ack();index(["BRTI"]);frame(1);frame(2);
    assert.notEqual(readDecisionBrtiPublisherProof()?.generation,pass.generation);
    socket.close();
  } finally {
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
  }
});
