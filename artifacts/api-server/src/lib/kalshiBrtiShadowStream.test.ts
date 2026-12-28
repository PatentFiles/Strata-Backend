import assert from "node:assert/strict";
import test from "node:test";
import {
  kalshiBrtiShadowConfigured,
  readKalshiBrtiShadowStatus,
  startKalshiBrtiShadowFeed,
  brtiStreamTimedOut,
} from "./kalshiBrtiShadowStream";

test("BRTI shadow feed is off by default and has no trading authority",()=>{
  const env={NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production"};
  assert.equal(kalshiBrtiShadowConfigured(env),false);
  startKalshiBrtiShadowFeed(env);
  const status=readKalshiBrtiShadowStatus();
  assert.equal(status.state,"DISABLED");
  assert.equal(status.tradingAuthority,false);
  assert.equal(status.sourceFresh,false);
  assert.equal(status.instantSourceFresh,false);
  assert.equal(status.lastIndex,null);
  assert.equal(status.lastFrame,null);
  assert.equal(status.fastState,"DISABLED");
  assert.equal(status.fastIndex,null);
  assert.equal(status.fastSourceFresh,false);
  assert.equal(status.fastMessageGaps,0);
});

test("a nonproduction environment cannot enable the production BRTI observer",()=>{
  for(const environment of ["development","test","staging"]){
    const env={NODE_ENV:environment,KALSHI_API_ENVIRONMENT:"production",
      STRATA_CF_BRTI_SHADOW_ENABLED:"true"};
    assert.equal(kalshiBrtiShadowConfigured(env),false);
  }
  assert.equal(kalshiBrtiShadowConfigured({
    NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"demo",
    STRATA_CF_BRTI_SHADOW_ENABLED:"true",
  }),false);
  assert.equal(kalshiBrtiShadowConfigured({
    NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production",
    STRATA_CF_BRTI_SHADOW_ENABLED:"TRUE",
  }),false);
});

test("optional 5Hz does not start when parent settlement observer is disabled",()=>{
 const env={NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production",
  STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"true"};
 assert.equal(kalshiBrtiShadowConfigured(env),false);
 startKalshiBrtiShadowFeed(env);
 assert.equal(readKalshiBrtiShadowStatus().fastState,"DISABLED");
});
test("shadow config is exact-match and never confers orders or owner authorization",()=>{
  assert.equal(kalshiBrtiShadowConfigured({
    NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production",
    STRATA_CF_BRTI_SHADOW_ENABLED:"true",
  }),true);
  const record=readKalshiBrtiShadowStatus();
  assert.equal("ordersSubmitted" in record,false);
  assert.equal("ownerAuthorized" in record,false);
  assert.equal("signedMutations" in record,false);
});

test("BRTI observer watchdog requires current verified index ticks, not merely an open socket",()=>{
 const t=Date.parse("2026-10-22T16:45:00.000Z");
 assert.equal(brtiStreamTimedOut(null,t,t+14_999),false);
 assert.equal(brtiStreamTimedOut(null,t,t+15_000),false);
 assert.equal(brtiStreamTimedOut(null,t,t+15_001),true);
 assert.equal(brtiStreamTimedOut(t+9000,t,t+22_000),false);
 assert.equal(brtiStreamTimedOut(t+9000,t,t+24_001),true);
 assert.equal(brtiStreamTimedOut(t+9000,t,t+8000),true);
});

import crypto from "node:crypto";
import {syncBuiltinESMExports} from "node:module";
import {decisionBrtiStatus,waitForDecisionBrti} from "./brtiDecisionPublisher";

test("corrupt transport reauthenticates and 5Hz silence or denial cannot evict healthy 1Hz",async t=>{
  t.mock.timers.enable({apis:["Date","setInterval","setTimeout"],now:Math.ceil(performance.timeOrigin)+10_000});
  const sockets:OfflineSocket[]=[];
  class OfflineSocket extends EventTarget{
    closed=false;
    deferClose=false;
    requests:number[]=[];
    constructor(){super();sockets.push(this);}
    open(){this.dispatchEvent(new Event("open"));}
    send(data:string){this.requests.push(JSON.parse(data).id);}
    receive(data:unknown){
      this.dispatchEvent(new MessageEvent("message",{data:typeof data==="string"?data:JSON.stringify(data)}));
    }
    close(){if(!this.closed){this.closed=true;if(!this.deferClose)this.dispatchEvent(new Event("close"));}}
  }
  const original=globalThis.WebSocket;
  globalThis.WebSocket=OfflineSocket as unknown as typeof WebSocket;
  t.after(()=>{globalThis.WebSocket=original;t.mock.restoreAll();syncBuiltinESMExports();});
  t.mock.method(crypto,"createPrivateKey",()=>({asymmetricKeyType:"rsa"}));
  t.mock.method(crypto,"createSign",()=>({update(){},end(){},sign(){return "offline";}}));
  syncBuiltinESMExports();
  const start=startKalshiBrtiShadowFeed({NODE_ENV:"production",KALSHI_API_ENVIRONMENT:"production",
    STRATA_CF_BRTI_SHADOW_ENABLED:"true",STRATA_CF_BRTI_5HZ_SHADOW_ENABLED:"true",
    KALSHI_INDEX2_API_KEY_ID:"unit-test",KALSHI_INDEX2_PRIVATE_KEY:"offline"});
  const grant=(ws:OfflineSocket,fast=true)=>{
    ws.open();
    ws.receive({type:"subscribed",id:1,msg:{channel:"cfbenchmarks_value",sid:8}});
    ws.receive({type:"cfbenchmarks_value_indexlist",id:2,sid:8,msg:{index_ids:["BRTI"]}});
    if(!fast)return;
    ws.receive({type:"subscribed",id:3,msg:{channel:"cfbenchmarks_value_5hz",sid:9}});
    ws.receive({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,msg:{index_ids:["BRTI"]}});
  };
  const payload=()=>JSON.stringify({type:"value",id:"BRTI",time:Date.now()-2,value:"99999.22"});
  const tick=(ws:OfflineSocket,seq:number)=>{
    t.mock.timers.tick(200);
    ws.receive({type:"cfbenchmarks_value_5hz",sid:9,seq,msg:{index_id:"BRTI",
      source_ts_ms:Date.now()-2,received_at:Date.now()-1,value_usd:"99999.22",data:payload()}});
  };
  const slowOnly=(ws:OfflineSocket)=>{
    for(let i=0;i<20;i++){
      t.mock.timers.tick(1000);
      ws.receive({type:"cfbenchmarks_value",sid:8,msg:{index_id:"BRTI",data:payload()}});
    }
    assert.equal(readKalshiBrtiShadowStatus().instantSourceFresh,true);
    assert.equal(ws.closed,false);
  };
  try{
    const first=sockets[0]!;
    grant(first);
    tick(first,1);
    const good=waitForDecisionBrti(Date.now());
    tick(first,2);
    const previous=await good;
    assert.equal(decisionBrtiStatus(previous),"current");
    const pending=waitForDecisionBrti(Date.now());
    first.receive("{");
    await assert.rejects(pending,/brti_decision_continuity_lost/);
    assert.equal(decisionBrtiStatus(previous),"invalid");
    assert.equal(first.closed,true);
    assert.equal(readKalshiBrtiShadowStatus().fastSourceFresh,false);
    t.mock.timers.tick(29_999);
    assert.equal(sockets.length,1);
    t.mock.timers.tick(1);
    assert.equal(sockets.length,2);
    const second=sockets[1]!;
    await assert.rejects(waitForDecisionBrti(Date.now()),/brti_decision_unavailable/);
    grant(second);
    const next=waitForDecisionBrti(Date.now());
    tick(first,3);
    tick(second,1);
    tick(second,2);
    const current=await next;
    assert.equal(current.seq,2);
    assert.notEqual(current.generation,previous.generation);
    slowOnly(second);
    assert.equal(readKalshiBrtiShadowStatus().fastState,"DEGRADED");
    assert.equal(readKalshiBrtiShadowStatus().fastSourceFresh,false);
    tick(second,3);
    const restored=waitForDecisionBrti(Date.now());
    tick(second,4);
    assert.equal((await restored).seq,4);
    assert.equal(readKalshiBrtiShadowStatus().fastState,"CONFIRMED");
    // Duplicate subscription evidence closes the strict publisher. Queued
    // advisory frames cannot continue to advertise a healthy decision feed.
    second.receive({type:"cfbenchmarks_value_5hz_indexlist",id:4,sid:9,msg:{index_ids:["BRTI"]}});
    tick(second,5);
    assert.equal(readKalshiBrtiShadowStatus().fastState,"UNAVAILABLE");
    assert.equal(readKalshiBrtiShadowStatus().fastSourceFresh,false);
    await assert.rejects(waitForDecisionBrti(Date.now()),/brti_decision_unavailable/);
    slowOnly(second);
    second.receive({type:"error",id:3});
    slowOnly(second);
    assert.equal(readKalshiBrtiShadowStatus().fastState,"UNAVAILABLE");
    await assert.rejects(waitForDecisionBrti(Date.now()),/brti_decision_unavailable/);
    second.close();
    t.mock.timers.tick(30_000);
    const third=sockets[2]!;
    grant(third,false);
    assert.deepEqual(third.requests,[1,2]);
    third.receive("{");
    slowOnly(third);
    assert.equal(readKalshiBrtiShadowStatus().fastState,"UNAVAILABLE");
    // A terminal denial may race an already queued positive index list.
    // Wait for the asynchronous close before checking the full retry delay.
    third.deferClose=true;
    third.receive({type:"error",id:1});
    assert.equal(third.closed,true);
    third.receive({type:"cfbenchmarks_value_indexlist",id:2,sid:8,msg:{index_ids:["BRTI"]}});
    third.receive({type:"cfbenchmarks_value",sid:8,msg:{index_id:"BRTI",data:payload()}});
    third.dispatchEvent(new Event("close"));
    t.mock.timers.tick(60_000);
    assert.equal(sockets.length,3);
    assert.equal(readKalshiBrtiShadowStatus().state,"NO_ENTITLEMENT");
    assert.equal(readKalshiBrtiShadowStatus().instantSourceFresh,false);
  }finally{start.stop();}
});
